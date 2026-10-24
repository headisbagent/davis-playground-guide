import test from 'node:test';
import assert from 'node:assert/strict';
import { createWorker } from '../index.js';
import { HttpError, newPlayground, validateReview } from '../validation.js';
import { sqliteD1 } from './sqlite-d1.mjs';

const origin = 'https://davisplaygrounds.org';
const reviewBody = (changes = {}) => ({ playgroundId: 'park-one', overall: 4, publishConsent: true, turnstileToken: 'review-token-not-for-storage', website: '', ...changes });
const suggestionBody = () => ({ kind: 'add', changes: { name: 'Another playground', coordinates: { lat: 38.55, lng: -121.74 } }, turnstileToken: 'suggestion-token-not-for-storage' });

function fixture(t, overrides = {}) {
  const DB = sqliteD1();
  t.after(() => DB.close());
  const record = newPlayground('park-one', { name: 'Test Playground', coordinates: { lat: 38.55, lng: -121.74 } });
  record.privateNotes = 'A private notebook note';
  record.reviews = [{ overall: 1, comment: 'A private notebook visit' }];
  DB.raw.prepare('INSERT INTO playgrounds (id,record_json,version,status,updated_at) VALUES (?,?,1,?,?)')
    .run(record.id, JSON.stringify(record), 'active', '2026-10-24T00:00:00.000Z');
  const env = {
    DB, TURNSTILE_SITE_KEY: 'public-key', TURNSTILE_SECRET_KEY: 'private-secret',
    TURNSTILE_HOSTNAMES: 'davisplaygrounds.org,www.davisplaygrounds.org',
    RATE_LIMIT_SALT: 'random-test-only-salt-with-at-least-32-characters',
    CF_ACCESS_TEAM_DOMAIN: 'test-team.cloudflareaccess.com', CF_ACCESS_AUD: 'expected-audience', MODERATOR_EMAILS: 'owner@example.org',
    ...overrides.env,
  };
  const turnstileFetch = overrides.turnstileFetch || (async (_url, options) => {
    const token = JSON.parse(options.body).response;
    return Response.json({ success: true, hostname: 'davisplaygrounds.org', action: token.startsWith('review-') ? 'playground-review' : 'playground-suggestion' });
  });
  const worker = createWorker({ authenticate: async () => ({ email: 'owner@example.org' }), turnstileFetch });
  async function call(path, { method = 'GET', body, requestOrigin = origin, ip = '198.51.100.23', headers = {} } = {}) {
    return worker.fetch(new Request(`${origin}${path}`, {
      method, headers: { ...(requestOrigin ? { Origin: requestOrigin } : {}), 'CF-Connecting-IP': ip,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers },
      ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }),
    }), env);
  }
  return { DB, env, worker, call };
}

function seedReview(DB, { id = crypto.randomUUID(), playgroundId = 'park-one', status = 'approved', overall = null,
  comment = 'A visitor observation.', displayName = 'A visitor', publishedAt = '2026-10-24T01:00:00.000Z', createdAt = '2026-10-24T00:30:00.000Z' } = {}) {
  DB.raw.prepare(`INSERT INTO community_reviews
    (id,playground_id,display_name,overall,comment,status,created_at,consented_at,published_at)
    VALUES (?,?,?,?,?,?,?,?,?)`).run(id, playgroundId, displayName, overall, comment, status, createdAt, createdAt, status === 'approved' ? publishedAt : null);
  return id;
}
async function submit(call, body = reviewBody(), options = {}) {
  const response = await call('/api/reviews', { method: 'POST', body, ...options });
  assert.equal(response.status, 201, await response.clone().text());
  return response.json();
}
const decision = (call, id, action, note = '') => call(`/api/admin/reviews/${id}/${action}`, { method: 'POST', body: { note } });
const publicList = async (call, page = 1) => (await call(`/api/reviews?playgroundId=park-one&page=${page}`)).json();

test('review validation accepts comment-only and rating-only entries, with optional anonymous identity', () => {
  const commentOnly = validateReview(reviewBody({ overall: null, comment: ' Helpful observation. ' }));
  assert.equal(commentOnly.overall, null);
  assert.equal(commentOnly.comment, 'Helpful observation.');
  assert.equal(commentOnly.displayName, 'Anonymous visitor');
  assert.equal(commentOnly.visitedAt, '');
  assert.equal(commentOnly.fun, null);
  assert.deepEqual(commentOnly.childAges, []);
  assert.equal(validateReview(reviewBody({ displayName: '   ' })).displayName, 'Anonymous visitor');
  assert.equal(validateReview(reviewBody({ overall: 5 })).comment, '');
  assert.equal(validateReview(reviewBody({ visitedAt: '2024-02-29', childAges: ['0–2', '2–5'], crowding: 'comfortable' })).visitedAt, '2024-02-29');
});

test('review validation rejects private fields, prototype keys, missing consent and malformed scores', () => {
  const invalid = (value) => assert.throws(() => validateReview(value), (error) => error instanceof HttpError && error.status === 400);
  for (const key of ['email', 'privateNotes', 'photos', 'status', 'decidedBy', 'publishedAt', 'id', 'reviews', 'favorites']) invalid(reviewBody({ [key]: 'injected' }));
  invalid(JSON.parse('{"__proto__":{"polluted":true}}'));
  invalid(reviewBody({ publishConsent: false }));
  const noConsent = reviewBody(); delete noConsent.publishConsent; invalid(noConsent);
  invalid(reviewBody({ publishConsent: 'true' }));
  invalid(reviewBody({ overall: null, comment: '  ', fun: 5 }));
  for (const overall of [0, 6, 1.5, '4', true, {}, []]) invalid(reviewBody({ overall }));
  for (const key of ['fun', 'condition', 'shade']) invalid(reviewBody({ [key]: 0 }));
  invalid(reviewBody({ displayName: 'x'.repeat(61) }));
  invalid(reviewBody({ comment: 'x'.repeat(1501) }));
  invalid(reviewBody({ comment: 'bad\u0000text' }));
  invalid(reviewBody({ visitedAt: '2026-02-30' }));
  invalid(reviewBody({ childAges: ['2–5', '2–5'] }));
  invalid(reviewBody({ childAges: ['10–15'] }));
  invalid(reviewBody({ crowding: 'unlimited' }));
  invalid(reviewBody({ playgroundId: '../admin' }));
  invalid(reviewBody({ turnstileToken: '' }));
  invalid(reviewBody({ website: 'https://spam.invalid' }));
});

test('pending community reviews are private and separate from pre-existing private notebook visits', async (t) => {
  const { call, DB } = fixture(t);
  assert.deepEqual(await publicList(call), { reviews: [], summary: { reviewCount: 0, ratingCount: 0, averageRating: null }, page: 1, hasMore: false });
  const result = await submit(call, reviewBody({ overall: null, comment: 'Worth visiting.', displayName: 'Davis parent', fun: 5, childAges: ['2–5'] }));
  assert.equal(result.status, 'pending');
  const stored = DB.raw.prepare('SELECT * FROM community_reviews WHERE id=?').get(result.id);
  assert.equal(stored.status, 'pending');
  assert.ok(stored.consented_at);
  assert.equal(stored.published_at, null);
  assert.equal(JSON.stringify(stored).includes('review-token-not-for-storage'), false);
  assert.equal(JSON.stringify(stored).includes('198.51.100.23'), false);
  assert.equal((await publicList(call)).reviews.length, 0);
  assert.equal((await (await call('/api/reviews?playgroundId=park-one&status=pending')).json()).reviews.length, 0);
  const queue = await (await call('/api/admin/reviews')).json();
  assert.equal(queue.reviews[0].displayName, 'Davis parent');
  assert.equal(queue.reviews[0].playgroundName, 'Test Playground');
  assert.equal(queue.reviews[0].playgroundStatus, 'active');
  assert.deepEqual(queue.reviews[0].decisions, []);
  assert.equal(DB.raw.prepare('SELECT COUNT(*) AS n FROM submissions').get().n, 0);
});

test('approval publishes only allowlisted review fields and never edits the playground profile', async (t) => {
  const { call, DB } = fixture(t);
  const before = DB.raw.prepare('SELECT * FROM playgrounds WHERE id=?').get('park-one');
  const { id } = await submit(call, reviewBody({ displayName: '<script>not markup</script>', comment: 'Great shade.', visitedAt: '2026-10-20', condition: 3, shade: 5 }));
  assert.equal((await decision(call, id, 'approve', 'Checked for private details.')).status, 200);
  const published = await publicList(call);
  assert.equal(published.reviews.length, 1);
  assert.equal(published.reviews[0].displayName, '<script>not markup</script>');
  assert.ok(published.reviews[0].publishedAt);
  assert.deepEqual(published.summary, { reviewCount: 1, ratingCount: 1, averageRating: 4 });
  for (const privateField of ['status', 'decidedAt', 'decidedBy', 'decisionNote', 'decisions', 'consentedAt', 'decisionToken']) assert.equal(Object.hasOwn(published.reviews[0], privateField), false);
  assert.equal(JSON.stringify(published).includes('owner@example.org'), false);
  assert.equal(JSON.stringify(published).includes('Checked for private details.'), false);
  assert.deepEqual(DB.raw.prepare('SELECT * FROM playgrounds WHERE id=?').get('park-one'), before);
  const audit = DB.raw.prepare('SELECT * FROM community_review_decisions WHERE review_id=?').get(id);
  assert.equal(audit.action, 'approve');
  assert.equal(audit.old_status, 'pending');
  assert.equal(audit.new_status, 'approved');
  assert.equal(audit.decided_by, 'owner@example.org');
});

test('public pagination and aggregates include all approved reviews but exclude unrated overall scores', async (t) => {
  const { call, DB } = fixture(t);
  let sum = 0;
  for (let index = 0; index < 25; index++) {
    const overall = index % 5 === 0 ? null : (index % 5) + 1;
    sum += overall || 0;
    seedReview(DB, { overall, publishedAt: new Date(Date.UTC(2026, 9, 24, 1, index)).toISOString() });
  }
  seedReview(DB, { status: 'pending', overall: 1 });
  seedReview(DB, { status: 'rejected', overall: 1 });
  const first = await publicList(call);
  const second = await publicList(call, 2);
  const third = await publicList(call, 3);
  assert.equal(first.reviews.length, 20);
  assert.equal(first.hasMore, true);
  assert.equal(second.reviews.length, 5);
  assert.equal(second.hasMore, false);
  assert.equal(third.reviews.length, 0);
  assert.equal(third.hasMore, false);
  assert.deepEqual(first.summary, { reviewCount: 25, ratingCount: 20, averageRating: sum / 20 });
  assert.deepEqual(second.summary, first.summary);
  assert.deepEqual(third.summary, first.summary);
  assert.equal(new Set([...first.reviews, ...second.reviews].map((row) => row.id)).size, 25);
  assert.ok(first.reviews[0].publishedAt > second.reviews[0].publishedAt);
  for (const page of ['0', '-1', '1.5', '1e2', '10001', 'not-a-page']) assert.equal((await call(`/api/reviews?playgroundId=park-one&page=${page}`)).status, 400);
  assert.equal((await call('/api/reviews')).status, 400);
});

test('comment-only reviews count as reviews without inventing an average rating', async (t) => {
  const { call, DB } = fixture(t);
  seedReview(DB, { overall: null, comment: 'Lots of room to play.' });
  assert.deepEqual((await publicList(call)).summary, { reviewCount: 1, ratingCount: 0, averageRating: null });
});

test('hiding an approved review updates public aggregates while retaining append-only private decision history', async (t) => {
  const { call, DB } = fixture(t);
  const { id } = await submit(call);
  assert.equal((await decision(call, id, 'approve', 'Safe to publish')).status, 200);
  const originalPublishedAt = (await publicList(call)).reviews[0].publishedAt;
  assert.equal((await decision(call, id, 'hide', 'Removed after a moderator report')).status, 200);
  assert.deepEqual((await publicList(call)).summary, { reviewCount: 0, ratingCount: 0, averageRating: null });
  const row = DB.raw.prepare('SELECT * FROM community_reviews WHERE id=?').get(id);
  assert.equal(row.status, 'rejected');
  assert.equal(row.published_at, originalPublishedAt);
  assert.equal(row.overall, 4);
  const rejected = await (await call('/api/admin/reviews?status=rejected')).json();
  assert.deepEqual(rejected.reviews[0].decisions.map((entry) => [entry.action, entry.fromStatus, entry.toStatus]), [['approve', 'pending', 'approved'], ['hide', 'approved', 'rejected']]);
  assert.equal(rejected.reviews[0].decisions[0].note, 'Safe to publish');
  assert.equal(rejected.reviews[0].decisions[1].note, 'Removed after a moderator report');
  assert.throws(() => DB.raw.prepare('UPDATE community_review_decisions SET note=? WHERE review_id=?').run('erase history', id), /append-only/u);
  assert.throws(() => DB.raw.prepare('DELETE FROM community_review_decisions WHERE review_id=?').run(id), /append-only/u);
  assert.equal((await decision(call, id, 'hide')).status, 409);
  assert.equal((await decision(call, id, 'approve')).status, 409);
  assert.equal(DB.raw.prepare('SELECT COUNT(*) AS n FROM community_review_decisions WHERE review_id=?').get(id).n, 2);
});

test('moderator review endpoints require authentication and same-origin writes', async (t) => {
  const { call, env, DB } = fixture(t);
  const { id } = await submit(call);
  const protectedWorker = createWorker();
  for (const endpoint of ['/api/admin/reviews', `/api/admin/reviews/${id}/approve`, `/api/admin/reviews/${id}/reject`, `/api/admin/reviews/${id}/hide`]) {
    const method = endpoint.endsWith('/reviews') ? 'GET' : 'POST';
    const response = await protectedWorker.fetch(new Request(`${origin}${endpoint}`, { method, headers: { 'Cf-Access-Authenticated-User-Email': 'owner@example.org' } }), env);
    assert.equal(response.status, 401);
  }
  for (const requestOrigin of [null, 'https://evil.invalid']) {
    assert.equal((await call('/api/reviews', { method: 'POST', body: reviewBody(), requestOrigin })).status, 403);
    for (const action of ['approve', 'reject', 'hide']) assert.equal((await call(`/api/admin/reviews/${id}/${action}`, { method: 'POST', body: {}, requestOrigin })).status, 403);
  }
  assert.equal(DB.raw.prepare('SELECT status FROM community_reviews WHERE id=?').get(id).status, 'pending');
  assert.equal((await call('/api/reviews', { method: 'POST', body: reviewBody(), headers: { 'Content-Type': 'text/plain' } })).status, 415);
  assert.equal((await call('/api/reviews', { method: 'POST', body: 'x'.repeat(33000) })).status, 413);
  assert.equal((await call('/api/reviews', { method: 'POST', body: '{' })).status, 400);
});

test('reviews require the review-specific Turnstile action and complete moderation configuration', async (t) => {
  const { call, DB } = fixture(t);
  assert.equal((await call('/api/reviews', { method: 'POST', body: reviewBody({ turnstileToken: 'suggestion-token' }) })).status, 400);
  assert.equal((await call('/api/submissions', { method: 'POST', body: { ...suggestionBody(), turnstileToken: 'review-token' } })).status, 400);
  assert.equal(DB.raw.prepare('SELECT COUNT(*) AS n FROM community_reviews').get().n, 0);
  const missing = fixture(t, { env: { CF_ACCESS_AUD: '' } });
  assert.equal((await missing.call('/api/reviews', { method: 'POST', body: reviewBody() })).status, 503);
});

test('archived or missing playgrounds cannot accept, publish or expose community reviews', async (t) => {
  const { call, DB } = fixture(t);
  seedReview(DB, { overall: 5 });
  const { id } = await submit(call);
  DB.raw.prepare('UPDATE playgrounds SET status=? WHERE id=?').run('archived', 'park-one');
  assert.equal((await call('/api/reviews?playgroundId=park-one')).status, 404);
  assert.equal((await call('/api/reviews?playgroundId=missing')).status, 404);
  assert.equal((await call('/api/reviews', { method: 'POST', body: reviewBody() })).status, 404);
  assert.equal((await call('/api/reviews', { method: 'POST', body: reviewBody({ playgroundId: 'missing' }) })).status, 404);
  assert.equal((await decision(call, id, 'approve')).status, 409);
  assert.equal(DB.raw.prepare('SELECT status FROM community_reviews WHERE id=?').get(id).status, 'pending');
  assert.equal(DB.raw.prepare('SELECT COUNT(*) AS n FROM community_review_decisions WHERE review_id=?').get(id).n, 0);
  assert.equal((await (await call('/api/admin/reviews')).json()).reviews[0].playgroundStatus, 'archived');
  assert.equal((await decision(call, id, 'reject', 'Playground was removed')).status, 200);
});

test('racing approve/reject decisions produce one status change and one audit record', async (t) => {
  const { call, DB } = fixture(t);
  const { id } = await submit(call);
  const results = await Promise.all([decision(call, id, 'approve'), decision(call, id, 'reject')]);
  assert.deepEqual(results.map((response) => response.status).sort(), [200, 409]);
  assert.equal(DB.raw.prepare('SELECT COUNT(*) AS n FROM community_review_decisions WHERE review_id=?').get(id).n, 1);
  const second = await submit(call);
  const replay = await Promise.all([decision(call, second.id, 'approve'), decision(call, second.id, 'approve')]);
  assert.deepEqual(replay.map((response) => response.status).sort(), [200, 409]);
  assert.equal(DB.raw.prepare('SELECT COUNT(*) AS n FROM community_review_decisions WHERE review_id=?').get(second.id).n, 1);
  const hideReplay = await Promise.all([decision(call, second.id, 'hide'), decision(call, second.id, 'hide')]);
  assert.deepEqual(hideReplay.map((response) => response.status).sort(), [200, 409]);
  assert.equal(DB.raw.prepare('SELECT COUNT(*) AS n FROM community_review_decisions WHERE review_id=?').get(second.id).n, 2);
});

test('archiving during bot verification or approval cannot create or publish a review', async (t) => {
  let database;
  const data = fixture(t, { turnstileFetch: async () => {
    database.raw.prepare('UPDATE playgrounds SET status=? WHERE id=?').run('archived', 'park-one');
    return Response.json({ success: true, hostname: 'davisplaygrounds.org', action: 'playground-review' });
  } });
  database = data.DB;
  assert.equal((await data.call('/api/reviews', { method: 'POST', body: reviewBody() })).status, 404);
  assert.equal(database.raw.prepare('SELECT COUNT(*) AS n FROM community_reviews').get().n, 0);

  const { call, DB } = fixture(t);
  const { id } = await submit(call);
  const originalBatch = DB.batch.bind(DB);
  let archiveNextBatch = true;
  DB.batch = async (statements) => {
    if (archiveNextBatch) {
      archiveNextBatch = false;
      DB.raw.prepare('UPDATE playgrounds SET status=? WHERE id=?').run('archived', 'park-one');
    }
    return originalBatch(statements);
  };
  assert.equal((await decision(call, id, 'approve')).status, 409);
  assert.equal(DB.raw.prepare('SELECT status FROM community_reviews WHERE id=?').get(id).status, 'pending');
  assert.equal(DB.raw.prepare('SELECT COUNT(*) AS n FROM community_review_decisions').get().n, 0);
});

test('a failed audit insert rolls the publication back to pending', async (t) => {
  const { call, DB } = fixture(t);
  const { id } = await submit(call);
  DB.raw.exec("CREATE TRIGGER fail_review_audit BEFORE INSERT ON community_review_decisions BEGIN SELECT RAISE(ABORT, 'simulated failure'); END;");
  assert.equal((await decision(call, id, 'approve')).status, 500);
  const stored = DB.raw.prepare('SELECT * FROM community_reviews WHERE id=?').get(id);
  assert.equal(stored.status, 'pending');
  assert.equal(stored.published_at, null);
  assert.equal(stored.decided_by, null);
  assert.equal(DB.raw.prepare('SELECT COUNT(*) AS n FROM community_review_decisions').get().n, 0);
  assert.equal((await publicList(call)).reviews.length, 0);
});

test('reviews and profile suggestions share the same hourly rate allowance', async (t) => {
  const { call, DB } = fixture(t);
  for (let index = 0; index < 5; index++) {
    const path = index % 2 ? '/api/submissions' : '/api/reviews';
    const response = await call(path, { method: 'POST', body: index % 2 ? suggestionBody() : reviewBody() });
    assert.equal(response.status, 201, await response.clone().text());
  }
  assert.equal((await call('/api/reviews', { method: 'POST', body: reviewBody() })).status, 429);
  assert.equal((await call('/api/submissions', { method: 'POST', body: suggestionBody() })).status, 429);
  assert.equal(DB.raw.prepare('SELECT COUNT(*) AS n FROM rate_limits').get().n, 1);
  assert.equal(DB.raw.prepare('SELECT COUNT(*) AS n FROM community_reviews').get().n, 3);
  assert.equal(DB.raw.prepare('SELECT COUNT(*) AS n FROM submissions').get().n, 2);
});

test('simultaneous reviews and suggestions share an atomic combined pending cap', async (t) => {
  for (const initialKind of ['reviews', 'suggestions']) {
    const { call, DB } = fixture(t);
    if (initialKind === 'reviews') {
      DB.raw.exec(`WITH RECURSIVE numbers(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM numbers WHERE n<499)
        INSERT INTO community_reviews (id,playground_id,overall,status,created_at,consented_at)
        SELECT 'seed-'||n,'park-one',4,'pending','2026-10-24T00:00:00Z','2026-10-24T00:00:00Z' FROM numbers`);
    } else {
      DB.raw.exec(`WITH RECURSIVE numbers(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM numbers WHERE n<499)
        INSERT INTO submissions (id,kind,changes_json,status,created_at) SELECT 'seed-'||n,'add','{}','pending','2026-10-24T00:00:00Z' FROM numbers`);
    }
    const results = await Promise.all([
      call('/api/reviews', { method: 'POST', body: reviewBody(), ip: '198.51.100.24' }),
      call('/api/submissions', { method: 'POST', body: suggestionBody(), ip: '198.51.100.25' }),
    ]);
    assert.deepEqual(results.map((response) => response.status).sort(), [201, 429]);
    const total = DB.raw.prepare("SELECT (SELECT COUNT(*) FROM community_reviews WHERE status='pending')+(SELECT COUNT(*) FROM submissions WHERE status='pending') AS n").get();
    assert.equal(total.n, 500);
  }
});
