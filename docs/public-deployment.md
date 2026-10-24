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

## Verify and deploy

```powershell
npm test
npm run db:migrate:remote
npm run build
npm run deploy
npm run verify:public
```

Apply pending migrations before deploying a Worker that uses new tables. The community-review feature adds `0002_community_reviews.sql`; it preserves existing catalog records and profile suggestions. Take a private D1 backup before production database maintenance.

The build publishes only `.generated/site` assets with the Worker. The read-only verification script checks the live catalog, protected routes, private-file exclusions, and content hashes of every referenced hosted photo; supply a different origin with `npm run verify:public -- https://www.davisplaygrounds.org`. Check photo galleries and the real map in a browser too. Test a genuine browser suggestion through Turnstile, confirm it stays absent from the public catalog while pending, sign in at `/admin/`, and approve/reject it. Signed-out requests to moderator pages and endpoints must not reveal the queue. Approval immediately changes D1; refreshing the public guide loads that catalog. The initial static catalog is a fallback if the live API is unavailable, and suggestions are disabled in that situation. HTML responses include `no-transform` to prevent automatic analytics-script injection while preserving the site's security policy.

## Routine updates

Visitors and the owner use the public site's suggestion forms for additions, edits, and removals. The queue supports pending, approved, and rejected history. Approving a removal archives the record. A suggestion based on an older profile version cannot overwrite a newer approved change; reject the outdated suggestion and submit a fresh one. There is currently no moderator restore button or public photo-upload workflow.

For ratings and comments, choose **Ratings & reviews** in the moderator page's **Queue** menu. This is separate from **Playground changes**. Review submissions do not change equipment observations or increment a playground profile's version. Approve and publish a pending review, or reject it without publication. Approval is disabled for archived playgrounds. Only approved ratings count toward averages, and missing category ratings do not count as zero. Comment-only reviews are supported. In the Approved filter, **Hide published review** removes a review and its ratings from the public guide after confirmation. The Rejected filter retains hidden/rejected reviews and their private moderation history; a hidden review cannot be republished by replaying its old approval request.

Public reviews require no visitor account or email. They use the same server-side bot verification and abuse limits as profile suggestions. Anonymous submissions can still attract spam or misleading content, so moderate claims, identifying details, inappropriate comments, and duplicates before publishing. Display names are unverified pseudonyms. Moderator notes are private and should explain decisions without collecting unnecessary personal information.

The owner can still maintain a separate private local notebook with photos and notes. Those changes do not sync to the website automatically. To prepare a new sanitized snapshot, run `npm run export:public -- --backup PATH --dry-run`, review the aggregate validation result, then repeat without `--dry-run`. `npm run build` includes only referenced public image files. Exporting/building alone does not update existing D1 records; coordinate any future owner photo/catalog import with the live database rather than overwriting approved contributions.

Before database maintenance, export a private backup with `npx wrangler d1 export davis-playgrounds --remote --output=.generated/d1-backup.sql`. Retain public image files alongside database backups: D1 stores image references, not image bytes. Backups may include private submission notes and moderator audit information; keep them out of Git and public hosting. Monitor both pending queues and the Cloudflare usage dashboard. Profile suggestions and visitor reviews share a combined limit of five submissions per hourly IP-derived bucket and 500 pending items; raw IP addresses are not stored in D1.

## Cost and free-plan limits

Verified against Cloudflare documentation on October 24, 2026. Domain registration renews annually; check the registrar's renewal price. Hosting is intended to stay on free plans, subject to their limits.

- Workers Free includes **100,000 requests per day** and **10 ms CPU per invocation**. This project uses `run_worker_first: true` so the Worker validates paths and adds security headers before serving assets. Consequently, photo, HTML, CSS, and JavaScript requests also consume that request allowance. Free-plan exhaustion can prevent asset delivery; do not describe this implementation as unlimited static hosting. [Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/), [asset billing](https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/).
- D1 Free includes **5 million rows read/day**, **100,000 rows written/day**, and **5 GB total storage**, with additional per-database/platform limits. Photos are deployed assets and do not use D1 storage. [D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/).
- Turnstile Free supports this widget and unlimited challenges; it does not replace server validation or moderation. [Turnstile plans](https://developers.cloudflare.com/turnstile/plans/).

Do not enable paid add-ons or upgrade plans automatically. Review actual usage and the current provider pricing before changing plans.
