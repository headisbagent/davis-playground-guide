import { accessConfiguration, authenticateModerator } from './auth.js';
import { HttpError, mergeChanges, newPlayground, publicRecord, readJson, validateApproval, validateChanges, validateDecision, validateSubmission } from './validation.js';
import { HOURLY_LIMIT, MAX_PENDING, PENDING_COUNT_SQL } from './policy.js';
import { decideReview, listAdminReviews, publicReviews, submitReview } from './reviews.js';
import { approvalPhotos, deleteDraftPhoto, discardDraftStatement, DRAFT_PATH, listDraftPhotos, MEDIA_PATH, mediaResponse, PREVIEW_PATH, publishPhotoStatements, selectedPhotoGuard, uploadDraftPhoto } from './media.js';
import { notificationStatus, scheduledNotifications, scheduleNotifications, testNotification } from './notifications.js';

const MAX_RATE_BUCKETS = 10000;
const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'X-Frame-Options': 'DENY',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Content-Security-Policy': "default-src 'self'; script-src 'self' https://unpkg.com https://cdn.jsdelivr.net https://challenges.cloudflare.com; style-src 'self' 'unsafe-inline' https://unpkg.com; img-src 'self' data: blob: https:; font-src 'self' data: https:; connect-src 'self' https://tiles.openfreemap.org https://*.openfreemap.org https://challenges.cloudflare.com; worker-src 'self' blob:; frame-src https://challenges.cloudflare.com; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
};

function json(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

function secure(response, privateResponse = false) {
  const result = new Response(response.body, response);
  for (const [key, value] of Object.entries(SECURITY_HEADERS)) result.headers.set(key, value);
  if (privateResponse) {
    result.headers.set('Cache-Control', 'no-store');
    // The trusted moderator's HEIC decoder runs WebAssembly. Keep that permission
    // off the public site and do not allow arbitrary JavaScript eval.
    result.headers.set('Content-Security-Policy', SECURITY_HEADERS['Content-Security-Policy'].replace("script-src 'self'", "script-src 'self' 'wasm-unsafe-eval'"));
  }
  if (/^text\/html\b/iu.test(result.headers.get('Content-Type') || '')) {
    // Prevent proxy transformations, including automatic analytics injection.
    const cache = result.headers.get('Cache-Control') || 'public, max-age=0, must-revalidate';
    if (!/(?:^|,)\s*no-transform\s*(?:,|$)/iu.test(cache)) result.headers.set('Cache-Control', `${cache}, no-transform`);
  }
  result.headers.delete('Access-Control-Allow-Origin');
  return result;
}

function sameOrigin(request) {
  if (request.headers.get('Origin') !== new URL(request.url).origin) throw new HttpError(403, 'Submit changes from this website.');
}

function requireDatabase(env) {
  if (!env.DB?.prepare || !env.DB?.batch) throw new HttpError(503, 'The shared catalog is not configured.');
}

function allowedHostnames(env) {
  return String(env.TURNSTILE_HOSTNAMES || '').split(',').map((host) => host.trim().toLowerCase()).filter(Boolean);
}

export function submissionsConfigured(env, hostname) {
  if (!(env.DB && env.TURNSTILE_SITE_KEY && env.TURNSTILE_SECRET_KEY
    && String(env.RATE_LIMIT_SALT || '').length >= 32 && allowedHostnames(env).includes(hostname.toLowerCase()))) return false;
  // Never open an anonymous queue before its moderator sign-in is configured.
  try { accessConfiguration(env); return true; } catch { return false; }
}

export async function verifyTurnstile(token, env, hostname, fetcher = fetch, action = 'playground-suggestion') {
  let result;
  try {
    const response = await fetcher('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ secret: env.TURNSTILE_SECRET_KEY, response: token, idempotency_key: crypto.randomUUID() }),
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) throw new Error('Verification unavailable');
    result = await response.json();
  } catch {
    throw new HttpError(503, 'The bot check is temporarily unavailable. Please try again.');
  }
  if (result.success !== true || typeof result.hostname !== 'string'
    || result.hostname.toLowerCase() !== hostname.toLowerCase()
    || !allowedHostnames(env).includes(result.hostname.toLowerCase())
    || result.action !== action) {
    throw new HttpError(400, 'The bot check expired or failed. Please complete it again.');
  }
}

export async function rateBucket(ip, salt, nowSeconds) {
  const window = Math.floor(nowSeconds / 3600);
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(salt), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${window}:${ip}`));
  return { id: [...new Uint8Array(signature)].map((byte) => byte.toString(16).padStart(2, '0')).join(''), expiresAt: (window + 1) * 3600 };
}

async function consumeRateLimit(request, env) {
  const now = Math.floor(Date.now() / 1000);
  const bucket = await rateBucket(request.headers.get('CF-Connecting-IP') || 'unknown', env.RATE_LIMIT_SALT, now);
  const [, result] = await env.DB.batch([
    env.DB.prepare('DELETE FROM rate_limits WHERE expires_at <= ?').bind(now),
    env.DB.prepare(`INSERT INTO rate_limits (bucket_id, hits, expires_at)
      SELECT ?, 1, ? WHERE EXISTS (SELECT 1 FROM rate_limits WHERE bucket_id = ?)
        OR (SELECT COUNT(*) FROM rate_limits) < ?
      ON CONFLICT(bucket_id) DO UPDATE SET hits = MIN(rate_limits.hits + 1, ?)
      RETURNING hits`).bind(bucket.id, bucket.expiresAt, bucket.id, MAX_RATE_BUCKETS, HOURLY_LIMIT + 1),
  ]);
  if (!result.results?.length || result.results[0].hits > HOURLY_LIMIT) {
    throw new HttpError(429, 'Too many contributions. Please try again in an hour.');
  }
  return bucket.id;
}

async function catalog(env) {
  requireDatabase(env);
  const { results } = await env.DB.prepare('SELECT id, record_json, version, updated_at FROM playgrounds WHERE status = ? ORDER BY id').bind('active').all();
  const playgrounds = results.map((row) => publicRecord(JSON.parse(row.record_json), row.version));
  // Include archived updates so removal decisions also change the catalog timestamp.
  const latest = await env.DB.prepare('SELECT MAX(updated_at) AS updated_at FROM playgrounds').first();
  return json({ playgrounds, updatedAt: latest?.updated_at || null });
}

async function submit(request, env, fetcher) {
  sameOrigin(request);
  const hostname = new URL(request.url).hostname;
  if (!submissionsConfigured(env, hostname)) throw new HttpError(503, 'Suggestions are not available yet. Please try again later.');
  requireDatabase(env);
  const value = validateSubmission(await readJson(request));
  if (value.kind !== 'add') {
    const target = await env.DB.prepare('SELECT version FROM playgrounds WHERE id = ? AND status = ?').bind(value.targetId, 'active').first();
    if (!target) throw new HttpError(404, 'This playground is no longer available.');
    if (target.version !== value.baseVersion) throw new HttpError(409, 'This profile has changed. Reload it before suggesting an edit.');
  }
  const bucketId = await consumeRateLimit(request, env);
  await verifyTurnstile(value.token, env, hostname, fetcher);
  const id = crypto.randomUUID();
  const result = await env.DB.prepare(`INSERT INTO submissions
    (id, kind, target_id, base_version, changes_json, reason, notes, status, created_at)
    SELECT ?, ?, ?, ?, ?, ?, ?, 'pending', ?
    WHERE (${PENDING_COUNT_SQL}) < ?
      AND EXISTS (SELECT 1 FROM rate_limits WHERE bucket_id = ? AND hits <= ?)`)
    .bind(id, value.kind, value.targetId, value.baseVersion, JSON.stringify(value.changes), value.reason, value.notes,
      new Date().toISOString(), MAX_PENDING, bucketId, HOURLY_LIMIT).run();
  if (!result.meta.changes) throw new HttpError(429, 'The review queue is full. Please try again later.');
  return json({ id, status: 'pending' }, 201);
}

async function listSubmissions(url, env) {
  const status = url.searchParams.get('status') || 'pending';
  if (!['pending', 'approved', 'rejected'].includes(status)) throw new HttpError(400, 'Unsupported submission status.');
  const { results } = await env.DB.prepare(`SELECT s.*, p.record_json AS current_json, p.version AS current_version, p.status AS current_status
    FROM submissions s LEFT JOIN playgrounds p ON p.id = s.target_id
    WHERE s.status = ? ORDER BY s.created_at DESC LIMIT 500`).bind(status).all();
  return json({ submissions: results.map((row) => ({
    id: row.id, kind: row.kind, targetId: row.target_id, baseVersion: row.base_version,
    changes: JSON.parse(row.changes_json), reason: row.reason, notes: row.notes,
    status: row.status, createdAt: row.created_at,
    decidedAt: row.decided_at, decidedBy: row.decided_by, decisionNote: row.decision_note,
    before: row.before_json ? JSON.parse(row.before_json) : null,
    after: row.after_json ? JSON.parse(row.after_json) : null,
    current: row.current_json ? { ...publicRecord(JSON.parse(row.current_json), row.current_version), catalogStatus: row.current_status === 'active' ? 'active' : 'hidden' } : null,
  })) });
}

async function approve(id, request, env, moderator) {
  sameOrigin(request);
  const options = validateApproval(await readJson(request));
  const { note, photoIds } = options;
  const submission = await env.DB.prepare('SELECT * FROM submissions WHERE id = ?').bind(id).first();
  if (!submission) throw new HttpError(404, 'Suggestion not found.');
  if (submission.status !== 'pending') throw new HttpError(409, 'This suggestion has already been reviewed.');
  const now = new Date().toISOString();
  const token = crypto.randomUUID();
  const playgroundId = submission.kind === 'add' ? `community-${crypto.randomUUID()}` : submission.target_id;
  let before = null;
  let after;
  let current;
  if (submission.kind === 'add') {
    after = newPlayground(playgroundId, validateChanges(JSON.parse(submission.changes_json), 'add'));
  } else {
    current = await env.DB.prepare('SELECT * FROM playgrounds WHERE id = ?').bind(playgroundId).first();
    if (!current || current.status !== 'active' || current.version !== submission.base_version) {
      throw new HttpError(409, 'This profile changed after the suggestion. The suggestion is still pending; reject it and submit a fresh correction.');
    }
    before = publicRecord(JSON.parse(current.record_json), current.version);
    after = submission.kind === 'remove' ? { ...before, catalogStatus: 'hidden', version: current.version + 1 }
      : { ...mergeChanges(before, validateChanges(JSON.parse(submission.changes_json))), version: current.version + 1 };
  }
  after.photos = await approvalPhotos(submission, after.photos, options, env);
  // Claim the pending suggestion and apply its catalog update in one transaction.
  // Each dependent statement checks a unique claim token and the expected version.
  // A second reviewer cannot replay the decision or overwrite a newer record.
  let guard = submission.kind === 'add' ? ''
    : " AND EXISTS (SELECT 1 FROM playgrounds WHERE id = ? AND version = ? AND status = 'active')";
  const claimArgs = [now, moderator.email, note, token, before ? JSON.stringify(before) : null, JSON.stringify(after), id];
  if (submission.kind !== 'add') claimArgs.push(playgroundId, submission.base_version);
  const photoGuard = selectedPhotoGuard(id, photoIds);
  guard += photoGuard.sql;
  claimArgs.push(...photoGuard.args);
  const statements = [env.DB.prepare(`UPDATE submissions SET status = 'approved', decided_at = ?, decided_by = ?,
    decision_note = ?, decision_token = ?, before_json = ?, after_json = ? WHERE id = ? AND status = 'pending'${guard}`).bind(...claimArgs)];
  if (submission.kind === 'add') {
    statements.push(env.DB.prepare(`INSERT INTO playgrounds (id, record_json, version, status, updated_at)
      SELECT ?, ?, 1, 'active', ? WHERE EXISTS (SELECT 1 FROM submissions WHERE id = ? AND decision_token = ? AND status = 'approved')`)
      .bind(playgroundId, JSON.stringify(after), now, id, token));
  } else {
    statements.push(env.DB.prepare(`UPDATE playgrounds SET record_json = ?, version = version + 1, status = ?, updated_at = ?
      WHERE id = ? AND version = ? AND status = 'active'
        AND EXISTS (SELECT 1 FROM submissions WHERE id = ? AND decision_token = ? AND status = 'approved')`)
      .bind(JSON.stringify(after), submission.kind === 'remove' ? 'archived' : 'active', now, playgroundId, submission.base_version, id, token));
  }
  statements.push(...publishPhotoStatements(env, id, playgroundId, photoIds, token, now));
  const result = await env.DB.batch(statements);
  if (!result[0].meta.changes) throw new HttpError(409, 'The suggestion or profile changed during review. Reload the queue; no changes were applied.');
  return json({ status: 'approved', playgroundId });
}

async function reject(id, request, env, moderator) {
  sameOrigin(request);
  const { note = '' } = validateDecision(await readJson(request));
  const token = crypto.randomUUID();
  const [result] = await env.DB.batch([
    env.DB.prepare(`UPDATE submissions SET status = 'rejected', decided_at = ?, decided_by = ?, decision_note = ?, decision_token = ?
      WHERE id = ? AND status = 'pending'`).bind(new Date().toISOString(), moderator.email, note, token, id),
    discardDraftStatement(env, id, token, 'rejected'),
  ]);
  if (!result.meta.changes) throw new HttpError(409, 'This suggestion was not found or has already been reviewed.');
  return json({ status: 'rejected' });
}

function routePath(url) {
  let path;
  try { path = decodeURIComponent(url.pathname); } catch { throw new HttpError(400, 'Invalid path.'); }
  // Do not permit encoded separators/dot segments to reach an asset server with
  // different URL normalization rules and bypass moderator route protection.
  if (/%(?:2f|5c|2e)/iu.test(url.pathname) || /[\\%\u0000-\u001f\u007f]/u.test(path) || /\/{2,}/u.test(path)) throw new HttpError(400, 'Invalid path.');
  return path;
}

export function createWorker({ authenticate = authenticateModerator, turnstileFetch = fetch } = {}) {
  return {
    async fetch(request, env, ctx) {
      let protectedRoute = false;
      try {
        const url = new URL(request.url);
        const path = routePath(url);
        protectedRoute = path === '/admin' || path.startsWith('/admin/') || path === '/api/admin' || path.startsWith('/api/admin/');
        const moderator = protectedRoute ? await authenticate(request, env) : null;
        let response;
        if (path.startsWith('/media/')) {
          if (!['GET', 'HEAD'].includes(request.method)) throw new HttpError(405, 'Method not allowed.');
          const media = MEDIA_PATH.exec(path);
          if (!media) throw new HttpError(404, 'Photo not found.');
          requireDatabase(env);
          response = await mediaResponse(media[1], request, env);
        } else if (path.startsWith('/api/')) {
          if (path === '/api/config' && request.method === 'GET') {
            response = json({ mode: 'public', turnstileSiteKey: String(env.TURNSTILE_SITE_KEY || ''), submissionsEnabled: submissionsConfigured(env, url.hostname) });
          } else if (path === '/api/catalog' && request.method === 'GET') {
            response = await catalog(env);
          } else if (path === '/api/submissions' && request.method === 'POST') {
            response = await submit(request, env, turnstileFetch);
          } else if (path === '/api/reviews' && request.method === 'GET') {
            requireDatabase(env);
            response = json(await publicReviews(url, env));
          } else if (path === '/api/reviews' && request.method === 'POST') {
            sameOrigin(request);
            requireDatabase(env);
            response = json(await submitReview(request, env, { consumeRateLimit, verifyTurnstile, submissionsConfigured, turnstileFetch }), 201);
          } else if (path.startsWith('/api/admin/')) {
            requireDatabase(env);
            if (path === '/api/admin/session' && request.method === 'GET') response = json({ email: moderator.email });
            else if (path === '/api/admin/notifications' && request.method === 'GET') response = json(await notificationStatus(env));
            else if (path === '/api/admin/notifications/test' && request.method === 'POST') {
              sameOrigin(request);
              response = json(await testNotification(env, await readJson(request)));
            }
            else if (path === '/api/admin/submissions' && request.method === 'GET') response = await listSubmissions(url, env);
            else if (path === '/api/admin/reviews' && request.method === 'GET') response = json(await listAdminReviews(url, env));
            else {
              const draft = DRAFT_PATH.exec(path);
              const preview = PREVIEW_PATH.exec(path);
              const match = /^\/api\/admin\/submissions\/([a-f0-9-]{36})\/(approve|reject)$/u.exec(path);
              const reviewMatch = /^\/api\/admin\/reviews\/([a-f0-9-]{36})\/(approve|reject|hide)$/u.exec(path);
              if (draft && !draft[2] && request.method === 'GET') response = json(await listDraftPhotos(draft[1], env));
              else if (draft && !draft[2] && request.method === 'POST') {
                sameOrigin(request);
                response = json(await uploadDraftPhoto(draft[1], request, env, moderator), 201);
              } else if (draft && draft[2] && request.method === 'DELETE') {
                sameOrigin(request);
                response = json(await deleteDraftPhoto(draft[1], draft[2], env));
              } else if (preview && ['GET', 'HEAD'].includes(request.method)) response = await mediaResponse(preview[1], request, env, true);
              else if (match && request.method === 'POST') response = match[2] === 'approve'
                ? await approve(match[1], request, env, moderator) : await reject(match[1], request, env, moderator);
              else if (reviewMatch && request.method === 'POST') {
                sameOrigin(request);
                response = json(await decideReview(reviewMatch[1], reviewMatch[2], request, env, moderator));
              }
              else throw new HttpError(404, 'Endpoint not found.');
            }
          } else throw new HttpError(404, 'Endpoint not found.');
        } else {
          if (!['GET', 'HEAD'].includes(request.method)) throw new HttpError(405, 'Method not allowed.');
          if (!env.ASSETS?.fetch) throw new HttpError(503, 'Website assets are not configured.');
          if (path === '/admin') response = new Response(null, { status: 302, headers: { Location: '/admin/' } });
          else response = await env.ASSETS.fetch(request);
        }
        if (response.status === 201 && request.method === 'POST' && ['/api/submissions', '/api/reviews'].includes(path)) {
          scheduleNotifications(env, ctx);
        }
        return secure(response, protectedRoute);
      } catch (error) {
        const status = error instanceof HttpError ? error.status : 500;
        if (status === 500) console.error('Playground request failed:', error instanceof Error ? error.name : 'UnknownError');
        const response = json({ error: status === 500 ? 'The request could not be completed. Please try again.' : error.message }, status);
        if (status === 429) response.headers.set('Retry-After', '3600');
        return secure(response, protectedRoute);
      }
    },
    async scheduled(_event, env, ctx) {
      const delivery = scheduledNotifications(env).catch(() => console.error('Playground notification delivery deferred.'));
      if (ctx?.waitUntil) ctx.waitUntil(delivery);
      else await delivery;
    },
  };
}

export default createWorker();
