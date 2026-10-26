import test from 'node:test';
import assert from 'node:assert/strict';
import { sqliteD1 } from './sqlite-d1.mjs';
import { createWorker } from '../index.js';
import { drainNotifications, notificationStatus, scheduleNotifications, scheduledNotifications, testNotification } from '../notifications.js';

const now = Date.parse('2026-10-26T18:00:00.000Z');
const createdAt = new Date(now).toISOString();
function fixture(t) {
  const DB = sqliteD1();
  t.after(() => DB.close());
  const messages = [];
  const env = { DB, MODERATOR_EMAILS: 'owner@example.org', NOTIFICATION_TO: 'owner@example.org',
    NOTIFICATION_FROM: 'notifications@davisplaygrounds.org', NOTIFICATIONS_ENABLED: 'true',
    NOTIFICATIONS_START_AT: '2026-10-26T17:00:00.000Z', NOTIFICATION_EMAIL: { async send(message) { messages.push(message); return { messageId: 'mock-only' }; } } };
  function submission({ id = crypto.randomUUID(), status = 'pending', at = createdAt } = {}) {
    DB.raw.prepare(`INSERT INTO submissions(id,kind,changes_json,status,created_at) VALUES (?,'add',?,?,?)`)
      .run(id, JSON.stringify({ name: 'PRIVATE proposed location', notes: 'UNAPPROVED private words' }), status, at);
    return id;
  }
  function review({ id = crypto.randomUUID(), status = 'pending', at = createdAt } = {}) {
    DB.raw.prepare(`INSERT OR IGNORE INTO playgrounds(id,record_json,version,status,updated_at) VALUES ('park','{}',1,'active',?)`).run(at);
    DB.raw.prepare(`INSERT INTO community_reviews(id,playground_id,comment,status,created_at,consented_at,published_at) VALUES (?,'park',?,?,?,?,?)`)
      .run(id, 'PRIVATE visitor words', status, at, at, status === 'approved' ? at : null);
    return id;
  }
  return { DB, env, messages, submission, review };
}

test('outbox triggers atomically enqueue pending suggestions/reviews only, with no visitor content', (t) => {
  const { DB, submission, review } = fixture(t);
  const sid = submission(); const rid = review();
  submission({ status: 'rejected' }); review({ status: 'approved' });
  const rows = DB.raw.prepare('SELECT * FROM notification_outbox ORDER BY event_type').all();
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map((row) => row.event_id), [rid, sid]);
  assert(!JSON.stringify(rows).includes('PRIVATE'));
  DB.raw.exec('BEGIN'); submission(); DB.raw.exec('ROLLBACK');
  assert.equal(DB.raw.prepare('SELECT COUNT(*) AS n FROM notification_outbox').get().n, 2);
});

test('alerts send fixed secure queue links, never unpublished content; sent events do not repeat', async (t) => {
  const { env, messages, submission, review } = fixture(t);
  const sid = submission(); const rid = review();
  assert.equal((await drainNotifications(env, { now })).sent, 2);
  assert.equal((await drainNotifications(env, { now })).sent, 0);
  assert.equal(messages.length, 2);
  for (const message of messages) {
    assert.equal(message.to, 'owner@example.org');
    assert.equal(message.from, 'notifications@davisplaygrounds.org');
    assert(!JSON.stringify(message).includes('PRIVATE'));
    assert(!message.html && !message.attachments && !message.cc && !message.bcc);
  }
  assert(messages.some((m) => m.text.includes(`queue=submissions&item=${sid}`)));
  assert(messages.some((m) => m.text.includes(`queue=reviews&item=${rid}`)));
  const status = await notificationStatus(env);
  assert.equal(status.pendingCount, 0); assert.equal(status.lastSentAt, createdAt);
});

test('disabled/missing/misrouted config cannot send; old and already-moderated events are skipped', async (t) => {
  const { DB, env, messages, submission } = fixture(t);
  submission({ at: '2026-10-25T00:00:00.000Z' });
  const handled = submission(); DB.raw.prepare("UPDATE submissions SET status='rejected' WHERE id=?").run(handled);
  const fresh = submission();
  for (const change of [{ NOTIFICATIONS_ENABLED: 'false' }, { NOTIFICATION_TO: 'attacker@example.org' },
    { NOTIFICATION_EMAIL: undefined }, { NOTIFICATION_FROM: 'x@attacker.org' }, { NOTIFICATIONS_START_AT: '' }]) {
    await drainNotifications({ ...env, ...change }, { now }); assert.equal(messages.length, 0);
  }
  assert.equal((await drainNotifications(env, { now })).sent, 1);
  assert(messages[0].text.includes(fresh));
  assert.equal(DB.raw.prepare("SELECT COUNT(*) AS n FROM notification_outbox WHERE status='skipped'").get().n, 2);
});

test('provider failures are private, retry with backoff, and stop after five attempts', async (t) => {
  const { DB, env, submission } = fixture(t);
  submission(); let attempts = 0;
  env.NOTIFICATION_EMAIL.send = async () => { attempts++; throw Object.assign(new Error('PRIVATE credential details'), { code: 'unknown PRIVATE code' }); };
  await drainNotifications(env, { now });
  assert.equal(attempts, 1);
  await drainNotifications(env, { now: now + 59000 }); assert.equal(attempts, 1);
  for (const offset of [60000, 180000, 420000, 900000]) await drainNotifications(env, { now: now + offset });
  assert.equal(attempts, 5);
  await drainNotifications(env, { now: now + 86400000 }); assert.equal(attempts, 5);
  const row = DB.raw.prepare('SELECT * FROM notification_outbox').get();
  assert.equal(row.status, 'failed'); assert.equal(row.attempts, 5); assert.equal(row.last_error_code, 'DELIVERY_ERROR');
  assert(!JSON.stringify(await notificationStatus(env)).includes('PRIVATE'));
});

test('concurrent drains cannot send the same event while its lease is active; interrupted leases recover', async (t) => {
  const { DB, env, submission, messages } = fixture(t);
  const sid = submission();
  await Promise.all([drainNotifications(env, { now }), drainNotifications(env, { now })]);
  assert.equal(messages.length, 1);
  DB.raw.prepare("UPDATE notification_outbox SET status='sending',attempts=1,lease_token='abandoned',lease_until=? WHERE event_id=?")
    .run(Math.floor(now / 1000) - 1, sid);
  assert.equal((await drainNotifications(env, { now })).sent, 1);
  assert.equal(messages.length, 2);
});

test('test emails reject custom fields, are fixed-recipient, and rate limited; history prunes without deleting suggestions', async (t) => {
  const { DB, env, messages, submission } = fixture(t);
  for (const body of [null, [], { to: 'attacker@example.org' }, { text: 'spam' }]) {
    await assert.rejects(testNotification(env, body, now), (error) => error.status === 400);
  }
  assert.deepEqual(await testNotification(env, {}, now), { sent: true });
  assert.equal(messages.length, 1);
  assert.match(messages[0].subject, /notification test/u);
  await assert.rejects(testNotification(env, {}, now + 1000), (error) => error.status === 429);
  const sid = submission({ at: '2025-01-01T00:00:00.000Z' });
  DB.raw.prepare("UPDATE notification_outbox SET status='sent' WHERE event_id=?").run(sid);
  await scheduledNotifications(env);
  assert(DB.raw.prepare('SELECT id FROM submissions WHERE id=?').get(sid));
  assert(!DB.raw.prepare('SELECT id FROM notification_outbox WHERE event_id=?').get(sid));
});

test('notification routes require auth and same-origin, private status; public submission success is independent', async (t) => {
  const { env, messages } = fixture(t);
  const origin = 'https://davisplaygrounds.org';
  const worker = createWorker({ authenticate: async () => ({ email: 'owner@example.org' }) });
  const request = (path, options = {}) => worker.fetch(new Request(origin + path, options), env);
  let response = await request('/api/admin/notifications');
  assert.equal(response.status, 200); assert.equal(response.headers.get('Cache-Control'), 'no-store');
  response = await request('/api/admin/notifications/test', { method: 'POST', headers: { Origin: 'https://evil.invalid', 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(response.status, 403); assert.equal(messages.length, 0);
  const protectedWorker = createWorker();
  env.CF_ACCESS_TEAM_DOMAIN = 'test.cloudflareaccess.com'; env.CF_ACCESS_AUD = 'test';
  response = await protectedWorker.fetch(new Request(origin + '/api/admin/notifications'), env);
  assert.equal(response.status, 401);
  assert(!response.headers.get('Content-Security-Policy').includes("'unsafe-eval'"));
  const pending = [];
  env.NOTIFICATION_EMAIL.send = async () => { throw new Error('offline'); };
  scheduleNotifications(env, { waitUntil(value) { pending.push(value); } });
  await Promise.all(pending);
});

test('an accepted public suggestion or review is saved even when email delivery is unavailable', async (t) => {
  const { env, DB } = fixture(t);
  Object.assign(env, { TURNSTILE_SITE_KEY: 'public', TURNSTILE_SECRET_KEY: 'test-private', TURNSTILE_HOSTNAMES: 'davisplaygrounds.org',
    RATE_LIMIT_SALT: 'test-salt-at-least-thirty-two-characters', CF_ACCESS_TEAM_DOMAIN: 'test.cloudflareaccess.com', CF_ACCESS_AUD: 'test' });
  DB.raw.prepare("INSERT INTO playgrounds (id,record_json,version,status,updated_at) VALUES ('park','{}',1,'active',?)").run(createdAt);
  const worker = createWorker({ turnstileFetch: async (_url, init) => Response.json({ success: true, hostname: 'davisplaygrounds.org',
    action: JSON.parse(init.body).response === 'review-token' ? 'playground-review' : 'playground-suggestion' }) });
  let attempts = 0;
  env.NOTIFICATION_EMAIL.send = async () => { attempts++; throw new Error('service temporarily unavailable'); };
  const pending = [];
  for (const [path, body] of [
    ['/api/submissions', { kind: 'add', changes: { name: 'Test playground', coordinates: { lat: 38.55, lng: -121.74 } }, turnstileToken: 'suggestion-token' }],
    ['/api/reviews', { playgroundId: 'park', overall: 5, publishConsent: true, turnstileToken: 'review-token' }],
  ]) {
    const response = await worker.fetch(new Request('https://davisplaygrounds.org' + path, { method: 'POST',
      headers: { Origin: 'https://davisplaygrounds.org', 'Content-Type': 'application/json' }, body: JSON.stringify(body) }), env,
    { waitUntil(value) { pending.push(value); } });
    assert.equal(response.status, 201, await response.clone().text());
    await Promise.all(pending);
  }
  assert.equal(attempts, 2);
  assert.equal(DB.raw.prepare('SELECT COUNT(*) AS n FROM submissions').get().n, 1);
  assert.equal(DB.raw.prepare('SELECT COUNT(*) AS n FROM community_reviews').get().n, 1);
  assert.equal(DB.raw.prepare("SELECT COUNT(*) AS n FROM notification_outbox WHERE status='pending' AND last_error_code='DELIVERY_ERROR'").get().n, 2);
});
