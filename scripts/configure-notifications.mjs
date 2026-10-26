// Prepare private Worker configuration without printing an email or secret.
// This does not send email, change DNS, or upgrade the Cloudflare account.
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
const file = new URL('../.generated/cloudflare-secrets.json', import.meta.url);
assert(process.argv[2] === '--enable' || process.argv[2] === '--disable', 'Use --enable or --disable.');
const secrets = JSON.parse(await readFile(file, 'utf8'));
if (process.argv[2] === '--disable') secrets.NOTIFICATIONS_ENABLED = 'false';
else {
  const emails = String(secrets.MODERATOR_EMAILS || '').split(',').map((email) => email.trim().toLowerCase()).filter(Boolean);
  assert(emails.length === 1, 'Set NOTIFICATION_TO privately when there is more than one moderator.');
  assert(/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(emails[0]), 'Configure the moderator first.');
  secrets.NOTIFICATION_TO = emails[0];
  secrets.NOTIFICATION_FROM = 'notifications@davisplaygrounds.org';
  // Re-enabling deliberately skips the disabled period; repeat enabled runs
  // preserve their cutoff so ordinary deployments do not discard queued mail.
  if (secrets.NOTIFICATIONS_ENABLED !== 'true' || !secrets.NOTIFICATIONS_START_AT) secrets.NOTIFICATIONS_START_AT = new Date().toISOString();
  secrets.NOTIFICATIONS_ENABLED = 'true';
}
await writeFile(file, `${JSON.stringify(secrets, null, 2)}\n`, { mode: 0o600 });
console.log('Notification settings prepared in the ignored secret file; upload with wrangler secret bulk. No email sent.');
