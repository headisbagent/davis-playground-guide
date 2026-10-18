# Davis Playground Guide

A private-first field guide for comparing playgrounds around Davis, California. It combines an interactive map with a structured equipment inventory, accessibility observations, personal visit ratings, notes, and data backup tools.

![Davis Playground Guide map and directory](docs/app-preview.png)

## What works now

- 43 locally reviewed playground destinations and 43 map pins, including separate Walnut Park North and South profiles
- Search and filters for age bands, swings, shade, fencing, restrooms, accessibility observations, profile status, and favorites
- Structured profiles for structures, slides, climbers, platform density, height, swing types, challenge level, surfaces, shade, fencing, amenities, and accessibility observations
- Private visit journal with an overall rating, optional sub-ratings, crowding, child age context, and comments
- Add and edit playgrounds directly in the app; remove closed, duplicate, or incorrect locations from the map and restore them in Manage data
- Upload owned/licensed JPEG, PNG, WebP, HEIC, or HEIF photos, choose a cover image, and view saved photos larger without cropping; each location also links to Google Maps for directions and Google-hosted photos
- Browser-local persistence plus JSON export/import, including compressed uploaded photos
- Responsive map/list/detail UI with no build step

## Run it locally

The app is static. From this directory, start any local web server:

```powershell
python -m http.server 8765 --bind 127.0.0.1
```

Then open <http://127.0.0.1:8765>.

Opening `index.html` directly also works, including the map. A local server remains the most consistent way to preview browser behavior before publishing.

Validate catalog IDs, coordinates, removed names, and marker counts with:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\check-data.ps1
```

## Data and privacy

The seed catalog lives in [`data/playgrounds.js`](data/playgrounds.js). Changes made through the UI are intentionally saved only to the current browser’s private IndexedDB storage; they do not modify the seed file or sync to another device. Existing data from older versions is migrated automatically from `localStorage`. Uploaded photos are resized and re-encoded in the browser, which strips embedded metadata and keeps backups manageable. A playground can hold up to eight photos, subject to the browser’s storage quota. Use **Manage data → Export a backup** regularly; uploaded photos are embedded in that JSON backup.

HEIC/HEIF files are decoded natively when the browser supports them. Otherwise, the app loads a version-pinned [heic-to](https://github.com/hoppergee/heic-to) converter ([LGPL-3.0](https://github.com/hoppergee/heic-to/blob/main/LICENSE)) when needed and converts the photo to JPEG locally; the original is not sent to the converter's CDN. This fallback may require internet access if the converter is not cached. The pinned converter bundles libheif 1.22.2, which predates [later upstream security fixes](https://github.com/strukturag/libheif/releases), so use it only with photos you trust and review/update it before enabling public photo submissions.

Blank values mean “not checked.” A recorded `0` means the feature was checked and none were present. Accessibility fields are observations only and are not claims of ADA compliance.

Use **Add playground** to enter a missing location's name and coordinates; equipment details and photos are optional. Open any location's profile and choose **Remove location** to record why it should leave the map. Removals preserve the profile, uploaded photos, favorites, and visit notes. **Manage data → Removed locations → Restore** brings it back. Both additions and removals are included in JSON backups and apply only to the current browser.

Walnut Park now has separate North and South profiles. Any photos, equipment observations, favorites, and visit notes previously saved on the combined Walnut Park profile remain with North, which was the original profile's main pin. Review those entries and add any South-specific observations to the new South profile.

The map uses [Leaflet](https://leafletjs.com/) and [MapLibre GL JS](https://maplibre.org/maplibre-gl-js/docs/) to display an [OpenFreeMap](https://openfreemap.org/) vector basemap built from [OpenStreetMap](https://www.openstreetmap.org/copyright) data. The app links to Google Maps but does not scrape or rehost Google user photos. In-app photos should be owned, commissioned, or individually licensed with the required attribution.

## Project layout

```text
.
├── index.html              # App shell and forms
├── styles.css              # Responsive visual design
├── app.js                  # Map, filters, editor, ratings, and persistence
├── data/
│   └── playgrounds.js      # Versioned starter catalog
└── docs/
    ├── app-preview.png
    └── data-model.md
```

## Private-first roadmap

The current local-only version is deliberately safe to test before inviting contributors. A public version should add:

1. Supabase/PostgreSQL authentication and storage, with owner/editor/contributor/moderator roles.
2. Row-level security separating playground facts, public reviews, pending submissions, and permanently private notes.
3. Hosted photo storage with editable attribution, rights confirmation, moderation, and a takedown path.
4. Revision history and a moderation queue for proposed locations, profile edits, removal requests, reviews, and photos. Public submissions stay pending until a moderator approves them; removals archive the approved location while preserving its history.
5. A normalized `parks → play areas` relationship as more of Davis’s small or unnamed play areas are field-verified.

See [`docs/data-model.md`](docs/data-model.md) for the proposed shared-data schema.

## Publishing later

This repository is ready for any static host. If GitHub Pages is enabled later, publish from the repository root. Do not make the site public until local notes have been reviewed or removed; browser-local notes are not committed, but exported backups may contain private content.
