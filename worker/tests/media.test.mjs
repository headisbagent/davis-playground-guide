import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createWorker } from '../index.js';
import { inspectJpeg, MAX_MEDIA_BYTES } from '../media.js';
import { newPlayground, validateApproval } from '../validation.js';
import { sqliteD1 } from './sqlite-d1.mjs';

const origin = 'https://davisplaygrounds.org';
const catalog = JSON.parse(readFileSync(new URL('../../public-data/catalog.json', import.meta.url), 'utf8'));
const jpeg = new Uint8Array(readFileSync(new URL(`../../public-data${catalog.playgrounds[0].photos[0].url}`, import.meta.url)));

function fixture(t, photoCount = 1) {
  const DB = sqliteD1(); t.after(() => DB.close());
  const record = newPlayground('park-one', { name: 'Example Playground', coordinates: { lat: 38.55, lng: -121.74 } });
  record.photos = Array.from({ length: photoCount }, (_, index) => ({ id: `existing-${index}`, url: `/photos/original-${index}.jpg`, alt: 'Existing playground photo', attribution: 'Owner photo' }));
  DB.raw.prepare('INSERT INTO playgrounds (id,record_json,version,status,updated_at) VALUES (?,?,1,?,?)').run(record.id, JSON.stringify(record), 'active', '2026-10-26T00:00:00Z');
  const env = { DB, CF_ACCESS_TEAM_DOMAIN: 'test-team.cloudflareaccess.com', CF_ACCESS_AUD: 'test-audience', MODERATOR_EMAILS: 'owner@example.org' };
  const worker = createWorker({ authenticate: async () => ({ email: 'owner@example.org' }) });
  async function call(path, { method = 'GET', body, requestOrigin = origin, headers = {} } = {}) {
    const binary = body instanceof Uint8Array || body instanceof ReadableStream;
    const request = new Request(`${origin}${path}`, { method,
      headers: { ...(requestOrigin ? { Origin: requestOrigin } : {}), ...(body === undefined ? {} : { 'Content-Type': binary ? 'image/jpeg' : 'application/json' }), ...headers },
      ...(body === undefined ? {} : { body: binary ? body : JSON.stringify(body) }),
      ...(body instanceof ReadableStream ? { duplex: 'half' } : {}),
    });
    return worker.fetch(request, env);
  }
  function suggestion(kind = 'edit') {
    const id = crypto.randomUUID();
    DB.raw.prepare('INSERT INTO submissions (id,kind,target_id,base_version,changes_json,reason,status,created_at) VALUES (?,?,?,?,?,?,?,?)')
      .run(id, kind, kind === 'add' ? null : 'park-one', kind === 'add' ? null : 1,
        JSON.stringify(kind === 'add' ? { name: 'New Playground', coordinates: { lat: 38.56, lng: -121.75 } } : kind === 'remove' ? {} : { summary: 'A corrected profile.' }),
        kind === 'remove' ? 'closed' : '', 'pending', '2026-10-26T00:00:00Z');
    return id;
  }
  return { DB, env, worker, call, suggestion, record };
}
async function upload(call, id, options = {}) {
  const response = await call(`/api/admin/submissions/${id}/photos?alt=${encodeURIComponent(options.alt || 'A slide and climbing structure')}`, { method: 'POST', body: jpeg, ...options });
  assert.equal(response.status, 201, await response.clone().text());
  return (await response.json()).photo;
}
const approve = (call, id, body = {}) => call(`/api/admin/submissions/${id}/approve`, { method: 'POST', body });
const reject = (call, id) => call(`/api/admin/submissions/${id}/reject`, { method: 'POST', body: {} });
const list = async (call, id) => (await call(`/api/admin/submissions/${id}/photos`)).json();

test('JPEG validation accepts actual canvas output and rejects metadata, malformed markers, oversized dimensions and non-JPEG input', () => {
  const dimensions = inspectJpeg(jpeg);
  assert.ok(dimensions.width <= 2048 && dimensions.height <= 2048);
  assert.equal(dimensions.iccRanges.length, 1);
  const exif = new Uint8Array(jpeg.length + 10);
  exif.set(jpeg.subarray(0, 2)); exif.set([255, 225, 0, 8, 69, 120, 105, 102, 0, 0], 2); exif.set(jpeg.subarray(2), 12);
  assert.throws(() => inspectJpeg(exif), /metadata/u);
  assert.throws(() => inspectJpeg(new TextEncoder().encode('<svg onload="alert(1)"></svg>')), { status: 400 });
  assert.throws(() => inspectJpeg(jpeg.slice(0, -1)), { status: 400 });
  assert.throws(() => inspectJpeg(new Uint8Array([...jpeg, 0])), { status: 400 });
  const broken = jpeg.slice(); broken[4] = 255; broken[5] = 255;
  assert.throws(() => inspectJpeg(broken), { status: 400 });
  const tooWide = jpeg.slice();
  let frame = -1;
  for (let index = 2; index < tooWide.length - 8; index++) if (tooWide[index] === 255 && tooWide[index + 1] === 192) { frame = index; break; }
  assert.ok(frame > 0); tooWide[frame + 7] = 8; tooWide[frame + 8] = 1;
  assert.throws(() => inspectJpeg(tooWide), { status: 400 });
});

test('approval payload uses an explicit photo allowlist, unique server UUIDs and bounded cover IDs', () => {
  assert.deepEqual(validateApproval({ note: 'Checked' }), { note: 'Checked', photoIds: [], coverPhotoId: null });
  const id = crypto.randomUUID();
  assert.equal(validateApproval({ photoIds: [id], coverPhotoId: id }).photoIds[0], id);
  for (const value of [{ photos: [] }, { photoIds: [id, id] }, { photoIds: ['https://evil.invalid/a.jpg'] }, { photoIds: 'not-a-list' }, { coverPhotoId: '' }, { photoIds: Array.from({ length: 13 }, () => crypto.randomUUID()) }]) {
    assert.throws(() => validateApproval(value), { status: 400 });
  }
  assert.throws(() => validateApproval(JSON.parse('{"__proto__":{"x":1}}')), { status: 400 });
});

test('draft upload strips ICC metadata, stores server hash/IDs and remains inaccessible on public media paths', async (t) => {
  const { call, DB, env, suggestion } = fixture(t);
  const id = suggestion();
  const photo = await upload(call, id, { alt: '<b>Plain alt text</b>' });
  assert.match(photo.id, /^[a-f0-9-]{36}$/u);
  assert.equal(photo.url, `/api/admin/media/${photo.id}.jpg`);
  assert.equal(photo.alt, '<b>Plain alt text</b>');
  const row = DB.raw.prepare('SELECT * FROM moderator_media WHERE id=?').get(photo.id);
  assert.equal(row.status, 'draft'); assert.equal(row.created_by, 'owner@example.org');
  assert.equal(row.byte_length, row.jpeg.length); assert.ok(row.byte_length < jpeg.length);
  assert.equal(inspectJpeg(new Uint8Array(row.jpeg)).iccRanges.length, 0);
  assert.equal(row.sha256, createHash('sha256').update(row.jpeg).digest('hex'));
  const preview = await call(photo.url);
  assert.equal(preview.status, 200); assert.equal(preview.headers.get('Content-Type'), 'image/jpeg');
  assert.equal(preview.headers.get('Cache-Control'), 'no-store');
  assert.deepEqual(new Uint8Array(await preview.arrayBuffer()), new Uint8Array(row.jpeg));
  assert.equal((await call(`/media/${photo.id}.jpg`)).status, 404);
  assert.equal((await call(`/media/${photo.id}.jpg`, { method: 'HEAD', headers: { 'If-None-Match': '*' } })).status, 404);
  const unauthenticated = createWorker();
  assert.equal((await unauthenticated.fetch(new Request(`${origin}${photo.url}`), env)).status, 401);
  assert.equal((await unauthenticated.fetch(new Request(`${origin}/api/admin/submissions/${id}/photos`), env)).status, 401);
  const drafts = await list(call, id);
  assert.equal(drafts.photos.length, 1); assert.equal(drafts.maxPhotos, 12); assert.equal(drafts.remainingSlots, 10);
  assert.equal((await (await call('/api/catalog')).json()).playgrounds[0].photos.length, 1);
});

test('uploads require same-origin authenticated pending add/edit requests, valid MIME and bounded binary streams', async (t) => {
  const { call, env, suggestion, DB } = fixture(t);
  const id = suggestion();
  for (const requestOrigin of [null, 'https://evil.invalid']) {
    assert.equal((await call(`/api/admin/submissions/${id}/photos`, { method: 'POST', body: jpeg, requestOrigin })).status, 403);
  }
  const unauthenticated = createWorker();
  assert.equal((await unauthenticated.fetch(new Request(`${origin}/api/admin/submissions/${id}/photos`, { method: 'POST', body: jpeg, headers: { 'Content-Type': 'image/jpeg', Origin: origin } }), env)).status, 401);
  assert.equal((await call(`/api/admin/submissions/${id}/photos`, { method: 'POST', body: jpeg, headers: { 'Content-Type': 'image/png' } })).status, 415);
  assert.equal((await call(`/api/admin/submissions/${id}/photos`, { method: 'POST', body: jpeg, headers: { 'Content-Length': String(MAX_MEDIA_BYTES + 1) } })).status, 413);
  let cancelled = false;
  const stream = new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array(200000)); controller.enqueue(new Uint8Array(200000)); }, cancel() { cancelled = true; } });
  assert.equal((await call(`/api/admin/submissions/${id}/photos`, { method: 'POST', body: stream })).status, 413);
  assert.equal(cancelled, true);
  assert.equal((await call(`/api/admin/submissions/${id}/photos?alt=${'x'.repeat(241)}`, { method: 'POST', body: jpeg })).status, 400);
  const removal = suggestion('remove');
  assert.equal((await call(`/api/admin/submissions/${removal}/photos`, { method: 'POST', body: jpeg })).status, 409);
  assert.equal((await call(`/api/admin/submissions/${removal}/photos`)).status, 409);
  assert.equal((await call(`/api/submissions/${id}/photos`, { method: 'POST', body: jpeg })).status, 404);
  assert.equal(DB.raw.prepare('SELECT COUNT(*) AS n FROM moderator_media').get().n, 0);
});

test('approval atomically publishes selected photos, appends gallery and makes selected cover first', async (t) => {
  const { call, DB, suggestion, record } = fixture(t);
  const id = suggestion();
  const selected = await upload(call, id);
  const discarded = await upload(call, id);
  const response = await approve(call, id, { photoIds: [selected.id], coverPhotoId: selected.id, note: 'Photo checked' });
  assert.equal(response.status, 200, await response.clone().text());
  const pg = (await (await call('/api/catalog')).json()).playgrounds[0];
  assert.equal(pg.photos.length, 2); assert.equal(pg.photos[0].id, selected.id);
  assert.equal(pg.photos[0].url, `/media/${selected.id}.jpg`);
  assert.deepEqual(pg.photos[1], record.photos[0]); assert.equal(pg.version, 2);
  assert.deepEqual(Object.keys(pg.photos[0]).sort(), ['alt', 'attribution', 'id', 'url']);
  const audit = DB.raw.prepare('SELECT before_json,after_json FROM submissions WHERE id=?').get(id);
  assert.equal(JSON.parse(audit.before_json).photos.length, 1);
  assert.equal(JSON.parse(audit.after_json).photos[0].id, selected.id);
  const stored = DB.raw.prepare('SELECT status,playground_id,published_at FROM moderator_media WHERE id=?').get(selected.id);
  assert.equal(stored.status, 'published'); assert.equal(stored.playground_id, 'park-one'); assert.ok(stored.published_at);
  assert.equal(DB.raw.prepare('SELECT COUNT(*) AS n FROM moderator_media WHERE id=?').get(discarded.id).n, 0);
  const media = await call(`/media/${selected.id}.jpg`);
  assert.equal(media.status, 200); assert.match(media.headers.get('Cache-Control'), /immutable/u);
  assert.equal(media.headers.get('X-Content-Type-Options'), 'nosniff');
  const etag = media.headers.get('ETag'); assert.ok(etag);
  assert.equal((await call(`/media/${selected.id}.jpg`, { headers: { 'If-None-Match': etag } })).status, 304);
  const head = await call(`/media/${selected.id}.jpg`, { method: 'HEAD' });
  assert.equal((await head.arrayBuffer()).byteLength, 0); assert.ok(Number(head.headers.get('Content-Length')) > 0);
  assert.equal((await call(`/media/${discarded.id}.jpg`)).status, 404);
  assert.equal((await call(`/api/admin/submissions/${id}/photos`)).status, 409);
  assert.equal((await call(`/api/admin/submissions/${id}/photos/${selected.id}`, { method: 'DELETE' })).status, 409);
});

test('new playground approval publishes its photo and legacy text-only approval preserves existing gallery', async (t) => {
  const { call, DB, suggestion, record } = fixture(t);
  const added = suggestion('add'); const photo = await upload(call, added);
  const result = await approve(call, added, { photoIds: [photo.id], coverPhotoId: photo.id });
  assert.equal(result.status, 200, await result.clone().text());
  const { playgroundId } = await result.json();
  assert.equal(DB.raw.prepare('SELECT playground_id FROM moderator_media WHERE id=?').get(photo.id).playground_id, playgroundId);
  assert.equal((await (await call('/api/catalog')).json()).playgrounds.find((p) => p.id === playgroundId).photos[0].id, photo.id);
  const edited = suggestion(); const unused = await upload(call, edited);
  assert.equal((await approve(call, edited)).status, 200);
  assert.deepEqual((await (await call('/api/catalog')).json()).playgrounds.find((p) => p.id === 'park-one').photos, record.photos);
  assert.equal(DB.raw.prepare('SELECT COUNT(*) AS n FROM moderator_media WHERE id=?').get(unused.id).n, 0);
});

test('approval rejects cross-submission, duplicate, arbitrary and already-published photo IDs', async (t) => {
  const { call, suggestion } = fixture(t);
  const first = suggestion(); const second = suggestion('add'); const photo = await upload(call, second);
  assert.equal((await approve(call, first, { photoIds: [photo.id] })).status, 409);
  assert.equal((await approve(call, second, { photoIds: [photo.id, photo.id] })).status, 400);
  assert.equal((await approve(call, second, { photoIds: ['https://evil.invalid/p.jpg'] })).status, 400);
  assert.equal((await approve(call, second, { photoIds: [photo.id], coverPhotoId: 'https://evil.invalid/p.jpg' })).status, 400);
  assert.equal((await approve(call, second, { photoIds: [photo.id] })).status, 200);
  assert.equal((await approve(call, first, { photoIds: [photo.id] })).status, 409);
  assert.equal((await approve(call, first, { coverPhotoId: photo.id })).status, 400);
});

test('existing cover selection preserves all photos and galleries cannot grow beyond twelve during concurrent uploads', async (t) => {
  const { call, DB, suggestion } = fixture(t, 11);
  const id = suggestion();
  const responses = await Promise.all([call(`/api/admin/submissions/${id}/photos`, { method: 'POST', body: jpeg }), call(`/api/admin/submissions/${id}/photos`, { method: 'POST', body: jpeg })]);
  assert.deepEqual(responses.map((r) => r.status).sort(), [201, 409]);
  assert.equal((await list(call, id)).remainingSlots, 0);
  const photo = (await list(call, id)).photos[0];
  assert.equal((await call(`/api/admin/submissions/${id}/photos/${photo.id}`, { method: 'DELETE', requestOrigin: 'https://evil.invalid' })).status, 403);
  assert.equal((await call(`/api/admin/submissions/${id}/photos/${photo.id}`, { method: 'DELETE' })).status, 200);
  assert.equal((await list(call, id)).remainingSlots, 1);
  const replacement = await upload(call, id);
  assert.equal((await approve(call, id, { photoIds: [replacement.id], coverPhotoId: 'existing-10' })).status, 200);
  const gallery = JSON.parse(DB.raw.prepare('SELECT record_json FROM playgrounds WHERE id=?').get('park-one').record_json).photos;
  assert.equal(gallery.length, 12); assert.equal(gallery[0].id, 'existing-10'); assert.equal(gallery.at(-1).id, replacement.id);
});

test('rejecting a suggestion discards only its drafts and cannot delete published photos', async (t) => {
  const { call, DB, suggestion } = fixture(t);
  const added = suggestion('add'); const published = await upload(call, added);
  assert.equal((await approve(call, added, { photoIds: [published.id] })).status, 200);
  const id = suggestion(); const draft = await upload(call, id);
  assert.equal((await reject(call, id)).status, 200);
  assert.equal(DB.raw.prepare('SELECT COUNT(*) AS n FROM moderator_media WHERE id=?').get(draft.id).n, 0);
  assert.equal((await call(`/media/${published.id}.jpg`)).status, 200);
  assert.equal((await call(`/api/admin/media/${draft.id}.jpg`)).status, 404);
});

test('deleting a selected draft during approval leaves the suggestion and catalog untouched', async (t) => {
  const { call, DB, suggestion } = fixture(t);
  const id = suggestion(); const photo = await upload(call, id);
  const before = DB.raw.prepare('SELECT * FROM playgrounds WHERE id=?').get('park-one');
  const batch = DB.batch.bind(DB); let once = true;
  DB.batch = async (statements) => { if (once) { once = false; DB.raw.prepare('DELETE FROM moderator_media WHERE id=?').run(photo.id); } return batch(statements); };
  assert.equal((await approve(call, id, { photoIds: [photo.id] })).status, 409);
  assert.equal(DB.raw.prepare('SELECT status FROM submissions WHERE id=?').get(id).status, 'pending');
  assert.deepEqual(DB.raw.prepare('SELECT * FROM playgrounds WHERE id=?').get('park-one'), before);
  assert.equal((await call(`/media/${photo.id}.jpg`)).status, 404);
});

test('publishing or cleanup failure rolls back the catalog, decision audit and media visibility', async (t) => {
  const { call, DB, suggestion } = fixture(t);
  const id = suggestion(); const photo = await upload(call, id);
  const before = DB.raw.prepare('SELECT * FROM playgrounds WHERE id=?').get('park-one');
  DB.raw.exec("CREATE TRIGGER fail_publish BEFORE UPDATE ON moderator_media WHEN NEW.status='published' BEGIN SELECT RAISE(ABORT,'test publication failure'); END;");
  assert.equal((await approve(call, id, { photoIds: [photo.id] })).status, 500);
  const pending = DB.raw.prepare('SELECT status,before_json,after_json FROM submissions WHERE id=?').get(id);
  assert.equal(pending.status, 'pending'); assert.equal(pending.before_json, null); assert.equal(pending.after_json, null);
  assert.deepEqual(DB.raw.prepare('SELECT * FROM playgrounds WHERE id=?').get('park-one'), before);
  assert.equal(DB.raw.prepare('SELECT status FROM moderator_media WHERE id=?').get(photo.id).status, 'draft');
  assert.equal((await call(`/media/${photo.id}.jpg`)).status, 404);
  DB.raw.exec("CREATE TRIGGER fail_cleanup BEFORE DELETE ON moderator_media BEGIN SELECT RAISE(ABORT,'test cleanup failure'); END;");
  assert.equal((await reject(call, id)).status, 500);
  assert.equal(DB.raw.prepare('SELECT status FROM submissions WHERE id=?').get(id).status, 'pending');
});

test('photo storage row and byte budgets are enforced atomically under concurrent uploads', async (t) => {
  for (const budget of ['rows', 'bytes']) {
    const { call, DB, suggestion } = fixture(t);
    const id = suggestion('add');
    if (budget === 'rows') {
      DB.raw.prepare(`WITH RECURSIVE numbers(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM numbers WHERE n<999)
        INSERT INTO moderator_media (id,submission_id,status,playground_id,jpeg,byte_length,sha256,width,height,alt,created_at,created_by,published_at)
        SELECT 'existing-'||n,?,'published','park-one',x'00',1,?,1,1,'','before','owner@example.org','before' FROM numbers`).run(id, '0'.repeat(64));
    } else {
      // Test-only aggregate fixture avoids allocating 250 MiB. Production BLOB
      // length checks are verified below; the actual upload SQL still runs here.
      DB.raw.exec('PRAGMA ignore_check_constraints = ON');
      const strippedSize = jpeg.length - inspectJpeg(jpeg).iccRanges.reduce((sum, [start, end]) => sum + end - start, 0);
      DB.raw.prepare(`INSERT INTO moderator_media (id,submission_id,status,playground_id,jpeg,byte_length,sha256,width,height,alt,created_at,created_by,published_at)
        VALUES ('budget-fixture',?,'published','park-one',x'00',?,?,1,1,'','before','owner@example.org','before')`).run(id, 250 * 1024 * 1024 - strippedSize, '0'.repeat(64));
      DB.raw.exec('PRAGMA ignore_check_constraints = OFF');
    }
    const results = await Promise.all([call(`/api/admin/submissions/${id}/photos`, { method: 'POST', body: jpeg }), call(`/api/admin/submissions/${id}/photos`, { method: 'POST', body: jpeg })]);
    assert.deepEqual(results.map((r) => r.status).sort(), [201, 409]);
    assert.ok(DB.raw.prepare('SELECT COUNT(*) AS n FROM moderator_media').get().n <= 1000);
    assert.ok(DB.raw.prepare('SELECT SUM(byte_length) AS n FROM moderator_media').get().n <= 250 * 1024 * 1024);
  }
});

test('database BLOB constraints reject inconsistent byte lengths and upload racing a decision cannot store a draft', async (t) => {
  const { call, DB, suggestion } = fixture(t);
  const id = suggestion();
  assert.throws(() => DB.raw.prepare(`INSERT INTO moderator_media (id,submission_id,status,jpeg,byte_length,sha256,width,height,alt,created_at,created_by)
    VALUES (? ,?,'draft',x'00',2,?,1,1,'','now','owner@example.org')`).run(crypto.randomUUID(), id, '0'.repeat(64)), /CHECK constraint/u);
  const prepare = DB.prepare.bind(DB); let once = true;
  DB.prepare = (sql) => {
    if (once && sql.startsWith('INSERT INTO moderator_media')) { once = false; DB.raw.prepare("UPDATE submissions SET status='approved' WHERE id=?").run(id); }
    return prepare(sql);
  };
  assert.equal((await call(`/api/admin/submissions/${id}/photos`, { method: 'POST', body: jpeg })).status, 409);
  assert.equal(DB.raw.prepare('SELECT COUNT(*) AS n FROM moderator_media').get().n, 0);
});
