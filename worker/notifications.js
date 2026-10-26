import { HttpError } from './validation.js';

const MAX_ATTEMPTS = 5;
const DELIVERY_CODES = new Set(['E_SENDER_NOT_VERIFIED', 'E_RECIPIENT_NOT_ALLOWED', 'E_SENDER_DOMAIN_NOT_AVAILABLE',
  'E_RATE_LIMIT_EXCEEDED', 'E_DAILY_LIMIT_EXCEEDED', 'E_HEADER_NOT_ALLOWED', 'E_INTERNAL_SERVER_ERROR',
  'E_VALIDATION_ERROR', 'E_RECIPIENT_SUPPRESSED', 'E_ACCOUNT_SUSPENDED', 'E_DELIVERY_FAILED']);
const pendingEvent = `(event_type = 'test'
  OR (event_type = 'submission' AND EXISTS (SELECT 1 FROM submissions s WHERE s.id = event_id AND s.status = 'pending'))
  OR (event_type = 'review' AND EXISTS (SELECT 1 FROM community_reviews r WHERE r.id = event_id AND r.status = 'pending')))`;

function configuration(env) {
  const enabled = env.NOTIFICATIONS_ENABLED === 'true';
  const to = String(env.NOTIFICATION_TO || '').trim().toLowerCase();
  const from = String(env.NOTIFICATION_FROM || '').trim().toLowerCase();
  const allowed = String(env.MODERATOR_EMAILS || '').split(',').map((email) => email.trim().toLowerCase());
  const start = String(env.NOTIFICATIONS_START_AT || '');
  const validStart = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/u.test(start) && Number.isFinite(Date.parse(start));
  const configured = Boolean(env.DB?.prepare && env.NOTIFICATION_EMAIL?.send && validStart
    && /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9.-]+\.[a-z]{2,}$/u.test(to) && allowed.includes(to)
    && /^[a-z0-9._+-]+@davisplaygrounds\.org$/u.test(from));
  return { enabled, configured, to, from, start };
}

function emailFor(row, config) {
  const review = row.event_type === 'review';
  const test = row.event_type === 'test';
  const queue = review ? 'reviews' : 'submissions';
  const link = test ? 'https://davisplaygrounds.org/admin/'
    : `https://davisplaygrounds.org/admin/?queue=${queue}&item=${encodeURIComponent(row.event_id)}`;
  const subject = test ? 'Davis Playgrounds: notification test'
    : `Davis Playgrounds: new ${review ? 'rating or comment' : 'playground suggestion'}`;
  // Never put unapproved visitor text, names, or location details in email.
  const text = test ? `Email notifications are working.\n\nOpen the moderator dashboard:\n${link}\n`
    : `A new ${review ? 'rating or comment' : 'playground suggestion'} is waiting for moderator approval.\n\nSubmitted: ${row.created_at}\nReview securely:\n${link}\n\nNothing is published until you approve it.\n`;
  return { to: config.to, from: config.from, subject, text, headers: { 'X-Davis-Notification-Id': row.id } };
}

export async function drainNotifications(env, { limit = 3, now = Date.now(), onlyId } = {}) {
  const config = configuration(env);
  if (!config.enabled || !config.configured) return { sent: 0, failed: 0, enabled: config.enabled, configured: config.configured };
  const seconds = Math.floor(now / 1000);
  // Avoid stale/backlog alerts, including suggestions already moderated. A
  // delivery interrupted after attempt five is terminal once its lease expires.
  await env.DB.prepare(`UPDATE notification_outbox SET status = CASE WHEN attempts >= ? THEN 'failed' ELSE 'skipped' END,
    lease_token = NULL, lease_until = NULL
    WHERE (status = 'pending' OR (status = 'sending' AND lease_until <= ?))
      AND (attempts >= ? OR (event_type != 'test' AND created_at < ?) OR NOT ${pendingEvent})`)
    .bind(MAX_ATTEMPTS, seconds, MAX_ATTEMPTS, config.start).run();
  let sent = 0;
  let failed = 0;
  for (let count = 0; count < Math.min(Math.max(limit, 0), 10); count++) {
    const lease = crypto.randomUUID();
    const row = await env.DB.prepare(`UPDATE notification_outbox SET status = 'sending', attempts = attempts + 1,
      lease_token = ?, lease_until = ? WHERE id = (
        SELECT id FROM notification_outbox WHERE
          (status = 'pending' OR (status = 'sending' AND lease_until <= ?))
          AND attempts < ? AND next_attempt_at <= ? AND (event_type = 'test' OR created_at >= ?)
          AND ${pendingEvent}${onlyId ? ' AND id = ?' : ''}
        ORDER BY created_at, id LIMIT 1) RETURNING *`)
      .bind(lease, seconds + 120, seconds, MAX_ATTEMPTS, seconds, config.start, ...(onlyId ? [onlyId] : [])).first();
    if (!row) break;
    try {
      await env.NOTIFICATION_EMAIL.send(emailFor(row, config));
    } catch (error) {
      const code = DELIVERY_CODES.has(error?.code) ? error.code : 'DELIVERY_ERROR';
      const retry = seconds + Math.min(3600, 60 * 2 ** (row.attempts - 1));
      await env.DB.prepare(`UPDATE notification_outbox SET status = ?, next_attempt_at = ?,
        lease_token = NULL, lease_until = NULL, last_error_code = ? WHERE id = ? AND lease_token = ? AND status = 'sending'`)
        .bind(row.attempts >= MAX_ATTEMPTS ? 'failed' : 'pending', retry, code, row.id, lease).run();
      failed++;
      continue;
    }
    // At-least-once delivery: if the provider accepts mail but this write fails,
    // the lease/retry may send a duplicate, never silently lose the event.
    await env.DB.prepare(`UPDATE notification_outbox SET status = 'sent', sent_at = ?,
      lease_token = NULL, lease_until = NULL, last_error_code = NULL WHERE id = ? AND lease_token = ? AND status = 'sending'`)
      .bind(new Date(now).toISOString(), row.id, lease).run();
    sent++;
  }
  return { sent, failed, enabled: true, configured: true };
}

export function scheduleNotifications(env, ctx) {
  if (!ctx?.waitUntil || !configuration(env).enabled) return;
  ctx.waitUntil(drainNotifications(env).catch(() => {
    // No request contents, addresses, provider errors or credentials in logs.
    console.error('Playground notification delivery deferred.');
  }));
}

export async function notificationStatus(env) {
  const config = configuration(env);
  const row = await env.DB.prepare(`SELECT
    SUM(CASE WHEN status IN ('pending', 'sending') THEN 1 ELSE 0 END) AS pendingCount,
    SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failedCount,
    MAX(sent_at) AS lastSentAt FROM notification_outbox`).first();
  const error = await env.DB.prepare(`SELECT last_error_code FROM notification_outbox
    WHERE last_error_code IS NOT NULL AND status IN ('pending', 'failed') ORDER BY created_at DESC LIMIT 1`).first();
  return { enabled: config.enabled, configured: config.configured, pendingCount: row?.pendingCount || 0,
    failedCount: row?.failedCount || 0, lastSentAt: row?.lastSentAt || null, lastErrorCode: error?.last_error_code || null,
    ...(config.configured ? { recipient: config.to } : {}) };
}

export async function testNotification(env, body, now = Date.now()) {
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length) {
    throw new HttpError(400, 'The notification test does not accept custom recipients or content.');
  }
  const config = configuration(env);
  if (!config.enabled || !config.configured) throw new HttpError(503, 'Email alerts are not enabled and configured yet.');
  const id = `test:${crypto.randomUUID()}`;
  const result = await env.DB.prepare(`INSERT INTO notification_outbox (id, event_type, event_id, created_at)
    SELECT ?, 'test', ?, ? WHERE NOT EXISTS (SELECT 1 FROM notification_outbox
      WHERE event_type = 'test' AND created_at > ?)`)
    .bind(id, id, new Date(now).toISOString(), new Date(now - 60000).toISOString()).run();
  if (!result.meta.changes) throw new HttpError(429, 'Please wait one minute before sending another test email.');
  const delivery = await drainNotifications(env, { limit: 1, now, onlyId: id });
  if (!delivery.sent) {
    const state = await env.DB.prepare('SELECT status FROM notification_outbox WHERE id = ?').bind(id).first();
    if (state?.status === 'sent') return { sent: true }; // A concurrent cron completed it.
    if (state?.status === 'sending') throw new HttpError(503, 'The test email is being delivered. Check your inbox shortly; you do not need to send another test.');
    throw new HttpError(503, 'The test email could not be sent yet. Check Cloudflare domain and destination verification; it will be retried automatically.');
  }
  return { sent: true };
}

export async function scheduledNotifications(env) {
  await drainNotifications(env, { limit: 10 });
  // Keep skinny delivery history for 30 days. Do not delete contribution data.
  await env.DB.prepare(`DELETE FROM notification_outbox WHERE status IN ('sent', 'skipped', 'failed') AND created_at < ?`)
    .bind(new Date(Date.now() - 30 * 86400000).toISOString()).run();
}
