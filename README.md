# Davis Playground Guide

A map and field guide to playgrounds around Davis, California, with equipment counts, photos, shade, age fit, amenities, and accessibility observations.

![Davis Playground Guide map and directory](docs/app-preview.png)

## Two ways to use the guide

The **local notebook** keeps the original private workflow: add/edit/remove locations, upload up to 12 photos per playground, choose a cover photo, keep visit ratings and private notes, and export/import backups. Changes stay in this browser's IndexedDB. `config.js` selects this mode by default.

The **public build** displays the shared catalog and photos. Visitors can suggest locations, profile corrections, or removals, and submit playground ratings and comments without creating accounts. Turnstile and server validation protect submissions. Profile changes and visitor reviews have separate private queues; nothing is published until a moderator approves it. Only approved visitor reviews contribute to public rating averages. The moderator signs in through Cloudflare Access at `/admin/`, can add photos and choose a cover while approving a location/edit, and can hide a previously published review. Optional free email alerts link to new contributions. Public photo uploads, favorites, notebook imports, and private notes are not enabled.

Accessibility filters offer seven specific checkboxes. Results must match **all** selected observations marked Yes; an explicit toggle also includes Partial observations. Unknown observations never count as confirmed accessibility. These are visitor observations, not an ADA certification.

The launch export contains **46 active playground profiles and 267 photos**. Its recursive public-field whitelist excludes private notes, original notebook visit entries and ratings, favorites, removal notes, and the hidden location. Public reviews are new, explicitly submitted contributions; original private notebook reviews are not republished. The raw notebook backup must remain private and must never be committed or deployed.

Blank counts mean not checked; a recorded `0` means checked and absent. Accessibility observations are not claims of ADA compliance.

## Run the local notebook

From this directory:

```powershell
python -m http.server 8765 --bind 127.0.0.1
```

Open <http://127.0.0.1:8765>. Use **Manage data → Export a backup** regularly. Uploaded photos are resized/re-encoded locally and included in these private JSON backups. JPEG, PNG, WebP, HEIC, and HEIF are supported; HEIC conversion may load a pinned converter from a CDN, but photo bytes are not uploaded to it. Use trusted photos and review the converter before enabling any future public uploads.

The original starter catalog is `data/playgrounds.js`; browser edits do not change that file. Existing combined Walnut Park observations remain with North; South has its own profile.

## Build and publish

Install Node.js 22+ and project dependencies:

```powershell
npm ci
npm test
npm run build
```

The publishing build creates `.generated/site` from an explicit list of website files and `public-data/`. It generates public-mode configuration without changing the local notebook's `config.js`. Deploy the Worker and this generated folder together; publishing the repository root as a static site does not provide the moderation service.

Cloudflare Workers serves the website, D1 stores the shared catalog and suggestions, Turnstile checks submissions, and Access protects moderator sign-in. The custom domains are configured as `davisplaygrounds.org` and `www.davisplaygrounds.org`. Account configuration, credentials, migrations, seeding, deployment, maintenance, and free-plan limits are covered in [the deployment guide](docs/public-deployment.md). Configuration in the repository does not by itself confirm a live deployment or completed Access setup.

## Project layout

| Location | Purpose |
| --- | --- |
| `index.html`, `styles.css`, `app.js`, `config.js` | Local notebook and public UI |
| `data/playgrounds.js` | Original starter catalog |
| `public-data/` | Sanitized launch catalog and public photos |
| `worker/`, `migrations/` | Shared API, moderation, authentication, D1 schema |
| `admin/` | Protected moderator queue |
| `scripts/` | Public export, build, seed, and setup helpers |
| `.generated/`, `.wrangler/`, `.dev.vars` | Ignored output, local state, and secrets; never publish |

The basemap uses Leaflet, MapLibre GL JS, and OpenFreeMap with OpenStreetMap data. Google Maps links open separately; the app does not scrape or rehost Google user photos. Publish only photos you own or have permission to use, with appropriate attribution.
