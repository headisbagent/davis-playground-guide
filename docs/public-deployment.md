# Public deployment and maintenance

The repository supports a public Cloudflare Workers website backed by D1, anonymous suggestions and visitor reviews checked by Turnstile, and Access-protected moderator queues. These instructions describe setup and operation; they do not confirm that a deployment or Access configuration has been completed.

## Data boundaries

`config.js` keeps the root application in local-notebook mode. Its IndexedDB data, private notes, ratings, favorites, and JSON backups stay separate from the public database. Public builds generate their own configuration.

Public visitor reviews are separate new contributions, not an export of the owner's private visit journal. Visitors can submit an optional display name, ratings, visit date, children's age groups, crowding observations, and a comment. Pending and rejected reviews, moderator email addresses, decision notes, and moderation audit history are private. Only approved reviews for active playgrounds appear publicly and contribute to rating averages. Do not include private information about children or other visitors in public comments.

The initial public export has **46 active profiles and 267 existing photos** (66.09 MiB of image data). One hidden location is excluded. Only explicitly allowed public fields are exported, including equipment observations, amenities, accessibility observations, image captions/attribution, and observation dates. Unknown counts remain different from zero. The exporter validates image signatures and uses content hashes for filenames.

Keep the original backup outside the repository. Never upload it to D1, add it to Git, or publish a folder containing it. `.generated/cloudflare-secrets.json`, `.dev.vars`, Wrangler credentials, and database backups are private too. A public build copies only allowlisted assets, not the repository recursively.

## Cloudflare configuration

Run commands from the project directory with Node.js 22+ and `npm ci` completed. Authenticate with `npx wrangler login`; never paste OAuth tokens, API tokens, passwords, or email login codes into chat or source files.

1. **D1:** use the existing database bound as `DB` in `wrangler.jsonc`. For a fresh installation only, create a database with `npx wrangler d1 create davis-playgrounds` and update its binding ID. Apply migrations and seed only the sanitized catalog:

   ```powershell
   npm run db:migrate:remote
   npm run seed:generate
   npx wrangler d1 execute davis-playgrounds --remote --file=.generated/seed.sql
   ```

   Seeding uses `ON CONFLICT DO NOTHING`: repeating it adds missing initial IDs but preserves existing moderated records. It is not a way to overwrite the live catalog with a later notebook export.

2. **Turnstile:** create a managed widget for `davisplaygrounds.org` and `www.davisplaygrounds.org`. The helper `node scripts/cloudflare-setup.mjs turnstile` can create/reuse the project widget and save its credentials to ignored `.generated/cloudflare-secrets.json` when the authenticated account has the required permission. Configure these Worker variables/secrets:

   | Name | Value |
   | --- | --- |
   | `TURNSTILE_SITE_KEY` | Widget's public site key |
   | `TURNSTILE_SECRET_KEY` | Widget's private secret |
   | `TURNSTILE_HOSTNAMES` | Comma-separated allowed hostnames, already set in Wrangler configuration |
   | `RATE_LIMIT_SALT` | A cryptographically random secret of at least 32 characters |

   Use `npx wrangler secret put NAME` for private values, or the dashboard's Worker secrets settings. The site key is intentionally returned to browsers; the secret key and rate-limit salt are not. The server verifies the token, hostname, and the action for the specific form (`playground-suggestion` or `playground-review`). Suggestions and reviews stay disabled when configuration is incomplete.

3. **Access:** create a Zero Trust organization on the Free plan and explicitly add **One-time PIN** under identity providers if using email-code login. Create one self-hosted Access application covering `/admin` and `/api/admin`, including all child paths, on both custom hostnames. Keep them in the same application so the UI and API share its audience. Add an **Allow** policy for only the authorized moderator email. Keep the public map outside this application. Follow Cloudflare's [application setup](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/self-hosted-public-app/) and [One-time PIN instructions](https://developers.cloudflare.com/cloudflare-one/integrations/identity-providers/one-time-pin/).

   Configure `CF_ACCESS_TEAM_DOMAIN` (for example, `your-team.cloudflareaccess.com`), `CF_ACCESS_AUD` (the application's audience tag), and `MODERATOR_EMAILS` (authorized email addresses, comma-separated) as Worker secrets. The helper below adds one moderator to the ignored secret file, ready for a single bulk upload:

   ```powershell
   node scripts/configure-moderator.mjs --team your-team.cloudflareaccess.com --aud YOUR_64_CHARACTER_AUD --email moderator@example.org
   npx wrangler secret bulk .generated/cloudflare-secrets.json
   ```

   Do not add the moderator email to frontend configuration. The Worker independently verifies the signed Access JWT, issuer, audience, expiry, and email. Without this configuration or a valid token, moderator routes remain unavailable; suggestions also stay disabled until the moderator configuration is valid. Alternate `workers.dev` and preview URLs are disabled in production, and the Worker still requires its JWT checks on every moderator request.

4. **Domains:** `wrangler.jsonc` declares both custom domains. Cloudflare manages their DNS/certificates when the Worker is deployed and the zone is active. Check existing DNS conflicts before changing a hostname. See [Workers custom domains](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/).

5. **Optional email alerts (Free):** onboard `davisplaygrounds.org` for **Email Routing** and verify the moderator's destination address in Cloudflare Email Service. Review existing MX records before accepting mail DNS changes. No inbound forwarding rule, catch-all, paid Email Sending, or Workers upgrade is needed to send to a verified destination. The `NOTIFICATION_EMAIL` binding is deliberately unrestricted only at Cloudflare's **verified-destination** level; the application further restricts delivery to its private `NOTIFICATION_TO`, which must be in `MODERATOR_EMAILS`. [Email pricing](https://developers.cloudflare.com/email-service/platform/pricing/), [send bindings](https://developers.cloudflare.com/email-service/configuration/send-bindings/).

   After the domain is active and the destination is verified, prepare and upload private settings:

   ```powershell
   node scripts/configure-notifications.mjs --enable
   npx wrangler secret bulk .generated/cloudflare-secrets.json
   ```

   The helper uses the existing single moderator from the ignored secret file, sets `NOTIFICATION_FROM=notifications@davisplaygrounds.org`, and records `NOTIFICATIONS_START_AT` to avoid a backlog of old alerts. It prints no addresses or secrets. If configuring manually, set those values plus `NOTIFICATIONS_ENABLED=true` and an ISO UTC activation timestamp. Do not accept a recipient or message body from visitors. To disable delivery, use the helper's `--disable` and upload again. Sign in at `/admin/` and click **Send test email**; provider acceptance is not the same as inbox delivery, so check Spam too.

   A content-free D1 outbox is inserted atomically with each accepted playground suggestion or rating/comment. Delivery runs after acceptance and retries every five minutes with a maximum of five attempts. Email outages never undo accepted contributions. Old/already-moderated events are skipped; successful, skipped and failed delivery records expire after 30 days without deleting contributions. Emails include only the contribution type, timestamp and authenticated moderation link, not visitor text/names or private notes. Delivery is at-least-once: a crash after provider acceptance but before the sent marker may produce a duplicate. The dashboard shows pending/failed counts and sanitized error codes; failed events after the last attempt require investigation in Cloudflare, not repeated automatic sending.

   Cloudflare requires an account-level `workers.dev` subdomain before it accepts Cron schedules. If deployment reports code `10063`, open **Workers & Pages** in the account dashboard and complete the free subdomain setup, then redeploy. This does not enable this project's public `workers.dev` or preview URLs: both remain explicitly disabled in `wrangler.jsonc`. Check that deployment confirms the `*/5 * * * *` schedule as well as both custom domains; a partially successful deployment can publish the website while leaving retries unscheduled.

## Verify and deploy

```powershell
npm test
npm run db:migrate:remote
npm run build
npm run deploy
npm run verify:public
```

Apply pending migrations before deploying a Worker that uses new tables. `0005_moderator_media.sql` and `0006_notification_outbox.sql` are additive tables/triggers; they preserve existing catalog records, photos, reviews and profile suggestions. Use D1 Time Travel or an explicitly authorized private backup before production database maintenance; backups contain private moderation data.

Additional browser regressions: `npm run test:admin:browser`, `npm run test:accessibility:browser`, and `npm run test:reviews:browser`. On Windows with Edge, `npm run test:heic:browser` checks the actual integrity-pinned HEIC decoder under the Worker's moderator CSP against a hash-checked public libheif fixture; it needs network access to the fixture/CDN but makes no production writes or emails. `node scripts/cloudflare-setup.mjs worker-status` performs read-only account/schedule checks after Wrangler login; confirm `*/5 * * * *` is present and both alternate/preview URL flags are false.

The build publishes only `.generated/site` assets with the Worker. The read-only verification script checks the live catalog, protected routes, private-file exclusions, and content hashes of every referenced hosted photo; supply a different origin with `npm run verify:public -- https://www.davisplaygrounds.org`. Check photo galleries and the real map in a browser too. Test a genuine browser suggestion through Turnstile, confirm it stays absent from the public catalog while pending, sign in at `/admin/`, and approve/reject it. Signed-out requests to moderator pages and endpoints must not reveal the queue. Approval immediately changes D1; refreshing the public guide loads that catalog. The initial static catalog is a fallback if the live API is unavailable, and suggestions are disabled in that situation. HTML responses include `no-transform` to prevent automatic analytics-script injection while preserving the site's security policy.

## Routine updates

Visitors and the owner use the public site's suggestion forms for additions, edits, and removals. The queue supports pending, approved, and rejected history. Approving a removal archives the record. A suggestion based on an older profile version cannot overwrite a newer approved change; reject the outdated suggestion and submit a fresh one. There is currently no moderator restore button or public photo-upload workflow.

For a pending **add or edit**, the authenticated moderator can upload JPEG, PNG, WebP, HEIC or HEIF images in the approval panel, then choose the cover photo. The browser converts them to JPEG (up to 1,600 pixels, targeting 280 KiB and capped at 350 KiB) and strips EXIF metadata; the Worker independently checks JPEG structure, dimensions (at most 2,048 pixels), size and metadata. Source uploads are limited to 15 MiB each and galleries to 12 photos total, including existing images. Only moderator uploads reach this endpoint. Draft images are private, can be removed, and are not published until the same atomic approval transaction updates the profile. Rejection discards unpublished drafts, never existing photos. Closing/reopening the dashboard preserves uploaded drafts; failed/unuploaded browser files must be retried before approval. If a response is interrupted, refresh the draft list before retrying to avoid an accidental duplicate.

New moderator images are BLOBs in the existing D1 database, served at `/media/UUID.jpg`; the initial 267 photos remain static `/photos/HASH.jpg` assets. The media table enforces a global 1,000-photo and 250 MiB budget atomically, with a 350 KiB per-image cap. This avoids requiring a paid R2 subscription. Do not delete static photos during deployment. Published moderator images are publicly cacheable and should never contain private information; archiving a location is not a private image-erasure mechanism. HEIC conversion uses pinned `heic-to` 1.5.2, with its CSP-safe ES module build and integrity checking in the moderator dashboard. WebAssembly permission is enabled only on authenticated moderator responses, not the public site; general JavaScript `unsafe-eval` remains prohibited.

For ratings and comments, choose **Ratings & reviews** in the moderator page's **Queue** menu. This is separate from **Playground changes**. Review submissions do not change equipment observations or increment a playground profile's version. Approve and publish a pending review, or reject it without publication. Approval is disabled for archived playgrounds. Only approved ratings count toward averages, and missing category ratings do not count as zero. Comment-only reviews are supported. In the Approved filter, **Hide published review** removes a review and its ratings from the public guide after confirmation. The Rejected filter retains hidden/rejected reviews and their private moderation history; a hidden review cannot be republished by replaying its old approval request.

Public reviews require no visitor account or email. They use the same server-side bot verification and abuse limits as profile suggestions. Anonymous submissions can still attract spam or misleading content, so moderate claims, identifying details, inappropriate comments, and duplicates before publishing. Display names are unverified pseudonyms. Moderator notes are private and should explain decisions without collecting unnecessary personal information.

The owner can still maintain a separate private local notebook with photos and notes. Those changes do not sync to the website automatically. To prepare a new sanitized snapshot, run `npm run export:public -- --backup PATH --dry-run`, review the aggregate validation result, then repeat without `--dry-run`. `npm run build` includes only referenced public image files. Exporting/building alone does not update existing D1 records; coordinate any future owner photo/catalog import with the live database rather than overwriting approved contributions.

Use D1 Time Travel for provider-managed recovery. If separately authorized to create a private local backup, `npx wrangler d1 export davis-playgrounds --remote --output=.generated/d1-backup.sql` includes private submission notes, moderator audit information and new moderator photo bytes; keep it out of Git and public hosting. Retain the original static image files alongside backups too. Monitor both pending queues and the Cloudflare usage dashboard. Profile suggestions and visitor reviews share a combined limit of five submissions per hourly IP-derived bucket and 500 pending items; raw IP addresses are not stored in D1.

## Cost and free-plan limits

Verified against Cloudflare documentation on October 26, 2026. Domain registration renews annually; check the registrar's renewal price. Hosting is intended to stay on free plans, subject to their limits.

- Workers Free includes **100,000 requests per day** and **10 ms CPU per invocation**. This project uses `run_worker_first: true` so the Worker validates paths and adds security headers before serving assets. Consequently, photo, HTML, CSS, and JavaScript requests also consume that request allowance. Free-plan exhaustion can prevent asset delivery; do not describe this implementation as unlimited static hosting. [Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/), [asset billing](https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/).
- D1 Free includes **5 million rows read/day**, **100,000 rows written/day**, **5 GB total account storage** and a **500 MB per-database** limit. Initial photos are deployed assets; new moderator photos use D1 within the smaller application budget above. The scheduled alert queue adds bounded database work every five minutes, even without traffic. [D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/), [D1 limits](https://developers.cloudflare.com/d1/platform/limits/).
- Email to verified destination addresses is free with Email Routing. Arbitrary recipients need a paid Workers plan; do not enable them. The application sends only to the allowlisted moderator. [Email pricing](https://developers.cloudflare.com/email-service/platform/pricing/).
- Turnstile Free supports this widget and unlimited challenges; it does not replace server validation or moderation. [Turnstile plans](https://developers.cloudflare.com/turnstile/plans/).

Do not enable paid add-ons or upgrade plans automatically. Review actual usage and the current provider pricing before changing plans.
