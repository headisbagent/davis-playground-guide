# Shared-data model

The static MVP keeps data in the browser. When the guide moves to a shared backend, PostgreSQL with PostGIS (for example, Supabase) is a good fit.

## Design principles

- Keep objective playground facts separate from subjective visit reviews.
- Keep private notes in a separate table that public read policies can never expose.
- Preserve `unknown` separately from zero or “no.”
- Record who observed a fact and when it was last verified.
- Model a park separately from its individual play areas. Several Davis parks have more than one physical playground.
- Describe observed accessibility features; do not claim ADA compliance from informal field notes.

## Suggested tables

| Table | Purpose and key fields |
| --- | --- |
| `parks` | Canonical park/facility name, address, geometry, source, lifecycle status |
| `play_areas` | Park FK, name/label, point geometry, summary, directions/place IDs, visibility |
| `playground_profiles` | Versioned equipment, comfort, surface, age, and accessibility observations; observer and observation date |
| `photos` | Storage key, caption, alt text, order, source URL, creator, license, rights confirmation, moderation state |
| `visit_reviews` | Author, visit date, age context, 1–5 ratings, crowding, comment, visibility, moderation state |
| `private_notes` | Owner, play-area FK, body, timestamps; always excluded from public APIs |
| `favorites` | User and play-area pair |
| `profile_revisions` | Snapshot/diff, editor, timestamp, and reason |
| `location_submissions` | Proposed addition, edit, removal, or restoration; target play-area FK (optional for additions), proposed fields, reason, evidence, submitter, status, moderator, and decision timestamp |
| `reports` | Reported entity, reason, status, and moderator action |
| `audit_log` | Actor, action, entity, and timestamp |

## Controlled values

### Equipment

- Counts: structures, slides, climbers, flat swings, bucket swings, adaptive swings
- Height: `short | average | tall | mixed | unknown`
- Platforms: `sparse | average | abundant | unknown`
- Features: monkey bars, climbing wall, rope/net, spinner, seesaw, zip line, balance play, sensory panels, sand play, water play, imaginative play

### Age and challenge

- Posted age bands: `2–5 | 5–12 | not_posted`
- Challenge: `gentle | moderate | adventurous | mixed | unknown`

### Comfort and amenities

- Surface: wood fiber, rubber, turf, sand, grass
- Fencing: `none | partial | full | unknown`
- Shade: `none | some | mostly | full | unknown`
- Restroom: `on_site | nearby | none | unknown`
- Parking: `lot | street | both | none | unknown`
- Tri-state observations: gate, drinking fountain, bike rack

### Accessibility features observed

Use `yes | partial | no | unknown` for step-free route, accessible surfacing, ramped structure, transfer platform, adaptive swing, ground-level sensory play, and accessible seating/table.

## Permissions for a public version

- Owner/editor: manage the private catalog and publish approved records.
- Contributor: submit profile edits, photos, and reviews as pending.
- Moderator: approve, reject, or hide submissions.
- Public: read only approved content attached to public play areas.
- Members: edit or delete their own pending submissions.

Location additions, profile edits, removals, and restorations should all use the same approval flow. A contributor submits a proposal in `pending` status; a moderator approves or rejects it with an audit entry. Pending edits and removals do not change the published location. Approval of an addition creates a published play area; approval of a removal archives it and preserves its profiles, photos, and reviews. Only approved restorations return archived places to the public map. Enforce these transitions and roles on the server, including for direct API calls.

The current browser-only app has a single owner and applies changes immediately. Its `catalogStatus: active | hidden`, removal reason, notes, and timestamp support reversible local removal and backup restoration; they do not implement public moderation or access control.

Use row-level policies rather than UI-only checks. Strip photo EXIF metadata, require upload-rights confirmation, retain attribution, and provide reporting and takedown workflows before accepting public photos.
