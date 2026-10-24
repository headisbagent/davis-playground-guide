import { HttpError, readJson, validateDecision, validatePlaygroundId, validateReview } from './validation.js';
import { HOURLY_LIMIT, MAX_PENDING, PENDING_COUNT_SQL } from './policy.js';

function publicReview(row) {
  return {
    id: row.id, playgroundId: row.playground_id, displayName: row.display_name,
    visitedAt: row.visited_at, overall: row.overall, fun: row.fun, condition: row.condition, shade: row.shade,
    crowding: row.crowding, childAges: JSON.parse(row.child_ages_json), comment: row.comment,
    createdAt: row.created_at, publishedAt: row.published_at,
  };
}

export async function publicReviews(url, env) {
  const playgroundId = validatePlaygroundId(url.searchParams.get('playgroundId'));
  const pageText = url.searchParams.get('page') || '1';
  const page = Number(pageText);
  if (!/^[1-9]\d*$/u.test(pageText) || !Number.isSafeInteger(page) || page > 10000) {
    throw new HttpError(400, 'Choose a review page from 1 to 10000.');
  }
  const playground = await env.DB.prepare('SELECT status FROM playgrounds WHERE id = ?').bind(playgroundId).first();
  if (!playground || playground.status !== 'active') throw new HttpError(404, 'This playground is no longer available.');
  const [list, aggregate] = await env.DB.batch([
    env.DB.prepare(`SELECT r.* FROM community_reviews r JOIN playgrounds p ON p.id = r.playground_id
      WHERE r.playground_id = ? AND r.status = 'approved' AND p.status = 'active'
      ORDER BY r.published_at DESC, r.id DESC LIMIT 21 OFFSET ?`).bind(playgroundId, (page - 1) * 20),
    env.DB.prepare(`SELECT COUNT(*) AS review_count, COUNT(r.overall) AS rating_count, AVG(r.overall) AS average_rating
      FROM community_reviews r JOIN playgrounds p ON p.id = r.playground_id
      WHERE r.playground_id = ? AND r.status = 'approved' AND p.status = 'active'`).bind(playgroundId),
  ]);
  const summary = aggregate.results[0];
  return {
    reviews: list.results.slice(0, 20).map(publicReview),
    summary: { reviewCount: summary.review_count, ratingCount: summary.rating_count, averageRating: summary.average_rating },
    page, hasMore: list.results.length > 20,
  };
}

export async function submitReview(request, env, { consumeRateLimit, verifyTurnstile, submissionsConfigured, turnstileFetch }) {
  const hostname = new URL(request.url).hostname;
  if (!submissionsConfigured(env, hostname)) throw new HttpError(503, 'Community reviews are not available yet. Please try again later.');
  const value = validateReview(await readJson(request));
  const playground = await env.DB.prepare('SELECT status FROM playgrounds WHERE id = ?').bind(value.playgroundId).first();
  if (!playground || playground.status !== 'active') throw new HttpError(404, 'This playground is no longer available.');
  const bucketId = await consumeRateLimit(request, env);
  await verifyTurnstile(value.token, env, hostname, turnstileFetch, 'playground-review');
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const result = await env.DB.prepare(`INSERT INTO community_reviews
    (id, playground_id, display_name, visited_at, overall, fun, condition, shade, crowding, child_ages_json,
      comment, status, created_at, consented_at)
    SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?
    WHERE (${PENDING_COUNT_SQL}) < ?
      AND EXISTS (SELECT 1 FROM rate_limits WHERE bucket_id = ? AND hits <= ?)
      AND EXISTS (SELECT 1 FROM playgrounds WHERE id = ? AND status = 'active')`)
    .bind(id, value.playgroundId, value.displayName, value.visitedAt, value.overall, value.fun, value.condition, value.shade,
      value.crowding, JSON.stringify(value.childAges), value.comment, now, now, MAX_PENDING, bucketId, HOURLY_LIMIT, value.playgroundId).run();
  if (!result.meta.changes) {
    const current = await env.DB.prepare('SELECT status FROM playgrounds WHERE id = ?').bind(value.playgroundId).first();
    if (!current || current.status !== 'active') throw new HttpError(404, 'This playground is no longer available.');
    throw new HttpError(429, 'The review queue is full. Please try again later.');
  }
  return { id, status: 'pending' };
}

export async function listAdminReviews(url, env) {
  const status = url.searchParams.get('status') || 'pending';
  if (!['pending', 'approved', 'rejected'].includes(status)) throw new HttpError(400, 'Unsupported review status.');
  const [list, audit] = await env.DB.batch([
    env.DB.prepare(`SELECT r.*, json_extract(p.record_json, '$.name') AS playground_name, p.status AS playground_status
      FROM community_reviews r LEFT JOIN playgrounds p ON p.id = r.playground_id
      WHERE r.status = ? ORDER BY r.created_at DESC, r.id DESC LIMIT 500`).bind(status),
    env.DB.prepare(`SELECT * FROM community_review_decisions WHERE review_id IN
      (SELECT id FROM community_reviews WHERE status = ? ORDER BY created_at DESC, id DESC LIMIT 500)
      ORDER BY sequence`).bind(status),
  ]);
  const decisions = new Map();
  for (const row of audit.results) {
    if (!decisions.has(row.review_id)) decisions.set(row.review_id, []);
    decisions.get(row.review_id).push({ action: row.action, fromStatus: row.old_status, toStatus: row.new_status,
      decidedAt: row.decided_at, decidedBy: row.decided_by, note: row.note });
  }
  return { reviews: list.results.map((row) => ({
    ...publicReview(row), status: row.status,
    decidedAt: row.decided_at, decidedBy: row.decided_by, decisionNote: row.decision_note,
    playgroundName: row.playground_name || 'Unknown playground', playgroundStatus: row.playground_status || 'missing',
    decisions: decisions.get(row.id) || [],
  })) };
}

export async function decideReview(id, action, request, env, moderator) {
  const { note = '' } = validateDecision(await readJson(request));
  const oldStatus = action === 'hide' ? 'approved' : 'pending';
  const newStatus = action === 'approve' ? 'approved' : 'rejected';
  const review = await env.DB.prepare('SELECT status FROM community_reviews WHERE id = ?').bind(id).first();
  if (!review) throw new HttpError(404, 'Review not found.');
  if (review.status !== oldStatus) throw new HttpError(409, 'This review has already changed. Refresh the review queue.');
  const now = new Date().toISOString();
  const token = crypto.randomUUID();
  const activeGuard = action === 'approve'
    ? " AND EXISTS (SELECT 1 FROM playgrounds WHERE id = community_reviews.playground_id AND status = 'active')" : '';
  const result = await env.DB.batch([
    env.DB.prepare(`UPDATE community_reviews SET status = ?, decided_at = ?, decided_by = ?, decision_note = ?, decision_token = ?,
      published_at = CASE WHEN ? = 'approve' THEN ? ELSE published_at END
      WHERE id = ? AND status = ?${activeGuard}`)
      .bind(newStatus, now, moderator.email, note, token, action, now, id, oldStatus),
    env.DB.prepare(`INSERT INTO community_review_decisions (id, review_id, action, old_status, new_status, decided_at, decided_by, note)
      SELECT ?, ?, ?, ?, ?, ?, ?, ?
      WHERE EXISTS (SELECT 1 FROM community_reviews WHERE id = ? AND status = ? AND decision_token = ?)`)
      .bind(crypto.randomUUID(), id, action, oldStatus, newStatus, now, moderator.email, note, id, newStatus, token),
  ]);
  if (!result[0].meta.changes) throw new HttpError(409, 'This review changed or its playground is no longer active. Refresh the review queue.');
  return { status: newStatus };
}
