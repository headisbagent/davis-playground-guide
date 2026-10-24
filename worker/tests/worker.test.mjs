import test from 'node:test';
import assert from 'node:assert/strict';
import { createWorker, rateBucket, verifyTurnstile } from '../index.js';
import { newPlayground } from '../validation.js';
import { sqliteD1 } from './sqlite-d1.mjs';

const origin = 'https://davisplaygrounds.org';
const botResult = { success: true, hostname: 'davisplaygrounds.org', action: 'playground-suggestion' };
const goodBot = async () => Response.json(botResult);

function fixture(t, options = {}) {
  const DB = sqliteD1();
  t.after(() => DB.close());
  const original = newPlayground('park-one', {
    name: 'Example Playground', coordinates: { lat: 38.55, lng: -121.74 },
    equipment: { slides: 2, swings: { flat: 3, bucket: 1 } },
  });
  original.photos = [{ id: 'photo-one', url: '/photos/photo-one.jpg', alt: 'Original slide', attribution: 'Owner photo' }];
  original.privateNotes = 'Must never be published';
  DB.raw.prepare('INSERT INTO playgrounds (id, record_json, version, status, updated_at) VALUES (?, ?, 1, ?, ?)')
    .run(original.id, JSON.stringify(original), 'active', '2026-10-24T00:00:00.000Z');
  const env = {
    DB, ASSETS: { fetch: async () => new Response('asset', { headers: { 'Content-Type': 'text/html' } }) },
    TURNSTILE_SITE_KEY: 'public-site-key', TURNSTILE_SECRET_KEY: 'private-secret',
    TURNSTILE_HOSTNAMES: 'davisplaygrounds.org,www.davisplaygrounds.org', RATE_LIMIT_SALT: 'a-long-random-test-only-salt-with-32-characters',
    CF_ACCESS_TEAM_DOMAIN: 'playground-team.cloudflareaccess.com', CF_ACCESS_AUD: 'expected-audience', MODERATOR_EMAILS: 'owner@example.org',
    ...options.env,
  };
  const worker = createWorker({ authenticate: async () => ({ email: 'owner@example.org' }), turnstileFetch: options.turnstileFetch || goodBot });
  async function call(path, { method = 'GET', body, headers = {}, requestOrigin = origin, ip = '198.51.100.11' } = {}) {
    const request = new Request(`${origin}${path}`, {
      method,
      headers: { ...(requestOrigin ? { Origin: requestOrigin } : {}), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), 'CF-Connecting-IP': ip, ...headers },
      ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }),
    });
    return worker.fetch(request, env);
  }
  return { DB, env, worker, original, call };
}

const add = () => ({ kind: 'add', changes: { name: 'New playground', coordinates: { lat: 38.56, lng: -121.75 } }, notes: 'Please check the posted name.', turnstileToken: 'sensitive-token', website: '' });
const edit = () => ({ kind: 'edit', targetId: 'park-one', baseVersion: 1, changes: { equipment: { swings: { bucket: 2 } } }, turnstileToken: 'sensitive-token', website: '' });
async function submit(call, body = edit(), options = {}) {
  const response = await call('/api/submissions', { method: 'POST', body, ...options });
  assert.equal(response.status, 201, await response.clone().text());
  return response.json();
}

test('public catalog hides notebook data and archived locations; config exposes no secrets', async (t) => {
  const { call, DB } = fixture(t);
  DB.raw.prepare('INSERT INTO playgrounds (id,record_json,version,status,updated_at) VALUES (?,?,1,?,?)').run('closed', JSON.stringify({ id: 'closed' }), 'archived', '2026-10-24T01:00:00.000Z');
  const response = await call('/api/catalog');
  assert.equal(response.status, 200);
  const value = await response.json();
  assert.equal(value.playgrounds.length, 1);
  assert.equal(value.playgrounds[0].version, 1);
  assert.equal(Object.hasOwn(value.playgrounds[0], 'privateNotes'), false);
  assert.equal(value.updatedAt, '2026-10-24T01:00:00.000Z');
  const config = await (await call('/api/config')).json();
  assert.deepEqual(config, { mode: 'public', turnstileSiteKey: 'public-site-key', submissionsEnabled: true });
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  assert.equal((await call('/api/submissions')).status, 404);
  assert.equal((await call('/api/submissions?status=pending')).status, 404);
});

test('all moderator APIs and assets require signed authentication even on workers.dev', async (t) => {
  const { env } = fixture(t);
  const worker = createWorker();
  for (const host of ['davisplaygrounds.org', 'playgrounds.any-user.workers.dev']) {
    for (const path of ['/admin', '/admin/', '/admin/index.html', '/admin/admin.js', '/%61dmin/index.html', '/api/admin', '/api/admin/session', '/api/admin/submissions', '/%61pi/admin/submissions']) {
      const response = await worker.fetch(new Request(`https://${host}${path}`, { headers: { 'Cf-Access-Authenticated-User-Email': 'owner@example.org' } }), env);
      assert.equal(response.status, 401, `${host}${path}`);
      assert.equal(response.headers.get('Cache-Control'), 'no-store');
    }
  }
  for (const path of ['/admin%2fadmin.js', '/admin%5cadmin.js', '/%2e%2e%2fadmin/index.html', '//admin/index.html', '/%2561dmin/index.html']) {
    assert.equal((await worker.fetch(new Request(`${origin}${path}`), env)).status, 400);
  }
});

test('pending suggestions are private, token-free, and do not immediately change the catalog', async (t) => {
  const { call, DB } = fixture(t);
  const result = await submit(call);
  assert.equal(result.status, 'pending');
  const row = DB.raw.prepare('SELECT * FROM submissions WHERE id = ?').get(result.id);
  assert.equal(row.status, 'pending');
  assert.equal(JSON.stringify(row).includes('sensitive-token'), false);
  assert.equal((await (await call('/api/catalog')).json()).playgrounds[0].equipment.swings.bucket, 1);
  const queue = await (await call('/api/admin/submissions')).json();
  assert.equal(queue.submissions.length, 1);
  assert.equal(queue.submissions[0].targetId, 'park-one');
  assert.equal(queue.submissions[0].baseVersion, 1);
  assert.deepEqual(queue.submissions[0].changes, { equipment: { swings: { bucket: 2 } } });
  assert.equal(queue.submissions[0].current.photos[0].url, '/photos/photo-one.jpg');
});

test('approval applies a sparse nested edit, preserves photos and keeps before/after audit snapshots', async (t) => {
  const { call, DB, original } = fixture(t);
  const { id } = await submit(call);
  const response = await call(`/api/admin/submissions/${id}/approve`, { method: 'POST', body: { note: 'Checked on site.' } });
  assert.equal(response.status, 200, await response.clone().text());
  assert.deepEqual(await response.json(), { status: 'approved', playgroundId: 'park-one' });
  const catalog = await (await call('/api/catalog')).json();
  const record = catalog.playgrounds[0];
  assert.equal(record.version, 2);
  assert.equal(record.equipment.swings.bucket, 2);
  assert.equal(record.equipment.swings.flat, 3);
  assert.equal(record.equipment.slides, 2);
  assert.deepEqual(record.photos, original.photos);
  const audit = DB.raw.prepare('SELECT * FROM submissions WHERE id = ?').get(id);
  assert.equal(audit.decided_by, 'owner@example.org');
  assert.equal(audit.decision_note, 'Checked on site.');
  assert.ok(audit.decided_at);
  assert.equal(JSON.parse(audit.before_json).equipment.swings.bucket, 1);
  assert.equal(JSON.parse(audit.after_json).equipment.swings.bucket, 2);
  assert.equal(JSON.stringify(audit).includes('Must never be published'), false);
});

test('competing approvals cannot replay one suggestion or overwrite a newer profile', async (t) => {
  const { call, DB } = fixture(t);
  const first = await submit(call);
  const second = await submit(call, { ...edit(), changes: { name: 'Another suggested name' } });
  const approvals = await Promise.all([
    call(`/api/admin/submissions/${first.id}/approve`, { method: 'POST', body: {} }),
    call(`/api/admin/submissions/${first.id}/approve`, { method: 'POST', body: {} }),
  ]);
  assert.deepEqual(approvals.map((response) => response.status).sort(), [200, 409]);
  const stale = await call(`/api/admin/submissions/${second.id}/approve`, { method: 'POST', body: {} });
  assert.equal(stale.status, 409);
  assert.equal(DB.raw.prepare('SELECT status FROM submissions WHERE id = ?').get(second.id).status, 'pending');
  assert.equal(DB.raw.prepare('SELECT version FROM playgrounds WHERE id = ?').get('park-one').version, 2);
  assert.equal((await (await call('/api/catalog')).json()).playgrounds[0].name, 'Example Playground');
  const reject = await call(`/api/admin/submissions/${second.id}/reject`, { method: 'POST', body: { note: 'Replaced by a newer field observation.' } });
  assert.equal(reject.status, 200);
  assert.equal(DB.raw.prepare('SELECT status FROM submissions WHERE id = ?').get(second.id).status, 'rejected');
});

test('new location approvals allocate server IDs; removals archive and retain all images', async (t) => {
  const { call, DB, original } = fixture(t);
  const added = await submit(call, add());
  const approval = await call(`/api/admin/submissions/${added.id}/approve`, { method: 'POST', body: {} });
  assert.equal(approval.status, 200, await approval.clone().text());
  const { playgroundId } = await approval.json();
  assert.match(playgroundId, /^community-[a-f0-9-]{36}$/u);
  assert.equal((await (await call('/api/catalog')).json()).playgrounds.length, 2);
  const removed = await submit(call, { kind: 'remove', targetId: 'park-one', baseVersion: 1, reason: 'Permanently closed', notes: 'Equipment was removed.', turnstileToken: 'token' });
  assert.equal((await call(`/api/admin/submissions/${removed.id}/approve`, { method: 'POST', body: {} })).status, 200);
  const stored = DB.raw.prepare('SELECT * FROM playgrounds WHERE id = ?').get('park-one');
  assert.equal(stored.status, 'archived');
  assert.deepEqual(JSON.parse(stored.record_json).photos, original.photos);
  const catalog = await (await call('/api/catalog')).json();
  assert.equal(catalog.playgrounds.length, 1);
  assert.equal(catalog.playgrounds[0].id, playgroundId);
  const history = await (await call('/api/admin/submissions?status=approved')).json();
  const removedHistory = history.submissions.find((entry) => entry.id === removed.id);
  assert.equal(removedHistory.after.catalogStatus, 'hidden');
  assert.equal(removedHistory.current.catalogStatus, 'hidden');
});

test('cross-origin, no-Origin, invalid JSON, oversized and stale requests fail before changes', async (t) => {
  const { call, DB } = fixture(t);
  assert.equal((await call('/api/submissions', { method: 'POST', body: edit(), requestOrigin: 'https://evil.invalid' })).status, 403);
  assert.equal((await call('/api/submissions', { method: 'POST', body: edit(), requestOrigin: null })).status, 403);
  assert.equal((await call('/api/submissions', { method: 'POST', body: edit(), headers: { 'Content-Type': 'text/plain' } })).status, 415);
  assert.equal((await call('/api/submissions', { method: 'POST', body: '{' })).status, 400);
  assert.equal((await call('/api/submissions', { method: 'POST', body: 'x'.repeat(33000) })).status, 413);
  assert.equal((await call('/api/submissions', { method: 'POST', body: { ...edit(), baseVersion: 2 } })).status, 409);
  assert.equal(DB.raw.prepare('SELECT COUNT(*) AS n FROM submissions').get().n, 0);
  const pending = await submit(call);
  assert.equal((await call(`/api/admin/submissions/${pending.id}/approve`, { method: 'POST', body: {}, requestOrigin: 'https://evil.invalid' })).status, 403);
  assert.equal((await call(`/api/admin/submissions/${pending.id}/reject`, { method: 'POST', body: {}, requestOrigin: null })).status, 403);
  assert.equal(DB.raw.prepare('SELECT status FROM submissions WHERE id = ?').get(pending.id).status, 'pending');
  const cors = await call('/api/catalog', { requestOrigin: 'https://evil.invalid' });
  assert.equal(cors.headers.get('Access-Control-Allow-Origin'), null);
});

test('unconfigured or rejected bot verification fails closed', async (t) => {
  for (const missing of ['TURNSTILE_SITE_KEY', 'TURNSTILE_SECRET_KEY', 'RATE_LIMIT_SALT', 'TURNSTILE_HOSTNAMES', 'CF_ACCESS_TEAM_DOMAIN', 'CF_ACCESS_AUD', 'MODERATOR_EMAILS']) {
    const { call } = fixture(t, { env: { [missing]: '' } });
    assert.equal((await (await call('/api/config')).json()).submissionsEnabled, false);
    assert.equal((await call('/api/submissions', { method: 'POST', body: add() })).status, 503);
  }
  for (const bad of [{ ...botResult, success: false }, { ...botResult, hostname: 'attacker.invalid' }, { ...botResult, action: 'different-action' }]) {
    const { call, DB } = fixture(t, { turnstileFetch: async () => Response.json(bad) });
    assert.equal((await call('/api/submissions', { method: 'POST', body: add() })).status, 400);
    assert.equal(DB.raw.prepare('SELECT COUNT(*) AS n FROM submissions').get().n, 0);
  }
  const { env } = fixture(t);
  await assert.rejects(verifyTurnstile('token', env, 'davisplaygrounds.org', async () => { throw new Error('offline'); }), { status: 503 });
});

test('hourly anti-abuse buckets are salted, bounded, pruned and never store raw IP addresses', async (t) => {
  const { call, DB } = fixture(t);
  DB.raw.prepare('INSERT INTO rate_limits (bucket_id,hits,expires_at) VALUES (?,1,0)').run('expired');
  for (let index = 0; index < 5; index++) await submit(call, add());
  const denied = await call('/api/submissions', { method: 'POST', body: add() });
  assert.equal(denied.status, 429);
  assert.equal(denied.headers.get('Retry-After'), '3600');
  const buckets = DB.raw.prepare('SELECT * FROM rate_limits').all();
  assert.equal(buckets.length, 1);
  assert.match(buckets[0].bucket_id, /^[a-f0-9]{64}$/u);
  assert.equal(JSON.stringify(buckets).includes('198.51.100.11'), false);
  assert.equal(buckets[0].hits, 6);
  const now = Math.floor(Date.now() / 1000);
  assert.notEqual((await rateBucket('198.51.100.11', 'salt-one', now)).id, (await rateBucket('198.51.100.11', 'salt-two', now)).id);
  assert.notEqual((await rateBucket('198.51.100.11', 'salt-one', now)).id, (await rateBucket('198.51.100.11', 'salt-one', now + 3600)).id);
});

test('the pending-queue cap is enforced atomically without deleting existing suggestions', async (t) => {
  const { call, DB } = fixture(t);
  DB.raw.exec(`WITH RECURSIVE numbers(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM numbers WHERE n<499)
    INSERT INTO submissions (id,kind,changes_json,status,created_at) SELECT 'seed-'||n,'add','{}','pending','2026-10-24T00:00:00.000Z' FROM numbers`);
  const results = await Promise.all([
    call('/api/submissions', { method: 'POST', body: add(), ip: '198.51.100.12' }),
    call('/api/submissions', { method: 'POST', body: add(), ip: '198.51.100.13' }),
  ]);
  assert.deepEqual(results.map((response) => response.status).sort(), [201, 429]);
  assert.equal(DB.raw.prepare("SELECT COUNT(*) AS n FROM submissions WHERE status='pending'").get().n, 500);
});

test('rate bucket count remains bounded even under many distinct IPs', async (t) => {
  const { call, DB } = fixture(t);
  const expiry = Math.floor(Date.now() / 1000) + 7200;
  DB.raw.prepare(`WITH RECURSIVE numbers(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM numbers WHERE n<10000)
    INSERT INTO rate_limits (bucket_id,hits,expires_at) SELECT 'existing-'||n,1,? FROM numbers`).run(expiry);
  assert.equal((await call('/api/submissions', { method: 'POST', body: add() })).status, 429);
  assert.equal(DB.raw.prepare('SELECT COUNT(*) AS n FROM rate_limits').get().n, 10000);
  assert.equal(DB.raw.prepare('SELECT COUNT(*) AS n FROM submissions').get().n, 0);
});

test('a failed catalog write rolls back its approval claim and audit fields', async (t) => {
  const { call, DB } = fixture(t);
  const pending = await submit(call);
  DB.raw.exec("CREATE TRIGGER reject_test_update BEFORE UPDATE ON playgrounds BEGIN SELECT RAISE(ABORT, 'test failure'); END;");
  const response = await call(`/api/admin/submissions/${pending.id}/approve`, { method: 'POST', body: {} });
  assert.equal(response.status, 500);
  const row = DB.raw.prepare('SELECT * FROM submissions WHERE id=?').get(pending.id);
  assert.equal(row.status, 'pending');
  assert.equal(row.decided_by, null);
  assert.equal(row.before_json, null);
  assert.equal(DB.raw.prepare('SELECT version FROM playgrounds WHERE id=?').get('park-one').version, 1);
});

test('moderator and public responses carry security headers; protected assets cannot be cached', async (t) => {
  const { call } = fixture(t);
  const admin = await call('/admin/');
  assert.equal(admin.status, 200);
  assert.equal(admin.headers.get('Cache-Control'), 'no-store, no-transform');
  assert.equal(admin.headers.get('X-Content-Type-Options'), 'nosniff');
  assert.match(admin.headers.get('Content-Security-Policy'), /challenges\.cloudflare\.com/u);
  assert.equal((await call('/admin')).headers.get('Location'), '/admin/');
  assert.deepEqual(await (await call('/api/admin/session')).json(), { email: 'owner@example.org' });
  assert.equal((await call('/')).headers.get('Cache-Control'), 'public, max-age=0, must-revalidate, no-transform');
});

test('HTML transformation prevention preserves existing asset cache directives', async (t) => {
  const { call } = fixture(t, { env: { ASSETS: { fetch: async () => new Response('<!doctype html>', {
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'public, max-age=3600' },
  }) } } });
  assert.equal((await call('/')).headers.get('Cache-Control'), 'public, max-age=3600, no-transform');
  assert.equal((await call('/admin/')).headers.get('Cache-Control'), 'no-store, no-transform');
});
