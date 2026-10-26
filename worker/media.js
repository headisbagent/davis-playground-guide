import { HttpError, validatePhotoAlt } from './validation.js';

export const MAX_MEDIA_BYTES = 350 * 1024;
export const MAX_PHOTOS = 12;
const MAX_MEDIA_ROWS = 1000;
const MAX_TOTAL_BYTES = 250 * 1024 * 1024;
const UUID = '[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}';
export const MEDIA_PATH = new RegExp(`^/media/(${UUID})\\.jpg$`, 'u');
export const PREVIEW_PATH = new RegExp(`^/api/admin/media/(${UUID})\\.jpg$`, 'u');
export const DRAFT_PATH = new RegExp(`^/api/admin/submissions/(${UUID})/photos(?:/(${UUID}))?$`, 'u');

const badJpeg = () => { throw new HttpError(400, 'Upload a valid JPEG converted through the photo editor.'); };

// Check the JPEG container, scan boundaries, tables, and frame dimensions without
// trusting filename/MIME hints. Client canvas conversion removes camera metadata.
export function inspectJpeg(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 20 || bytes[0] !== 0xff || bytes[1] !== 0xd8) badJpeg();
  const u16 = (at) => (bytes[at] << 8) | bytes[at + 1];
  let at = 2;
  let frame = null;
  let sawScan = false;
  let entropy = 0;
  const quantization = new Set();
  const huffman = new Set();
  const iccRanges = [];
  const scannedComponents = new Set();
  let jfifSeen = false;
  while (at < bytes.length) {
    const markerStart = at;
    if (bytes[at++] !== 0xff) badJpeg();
    while (bytes[at] === 0xff) at++;
    const marker = bytes[at++];
    if (marker === 0xd9) {
      if (at !== bytes.length || !frame || !sawScan || !entropy || scannedComponents.size !== frame.components.size) badJpeg();
      return { width: frame.width, height: frame.height, iccRanges };
    }
    if (marker === 0 || marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7) || at + 2 > bytes.length) badJpeg();
    const length = u16(at);
    const start = at + 2;
    const end = at + length;
    if (length < 2 || end > bytes.length) badJpeg();
    if (marker >= 0xe1 && marker <= 0xef && marker !== 0xe2 || marker === 0xfe) {
      throw new HttpError(400, 'Photo metadata is not allowed. Convert the photo through the editor before uploading.');
    }
    if (marker === 0xe2) {
      // Browser canvas JPEGs contain a standard single-chunk ICC profile. Verify
      // its container, then remove it before storage rather than publish metadata.
      const profile = start + 14;
      const size = bytes[profile] * 16777216 + bytes[profile + 1] * 65536 + bytes[profile + 2] * 256 + bytes[profile + 3];
      if (frame || sawScan || iccRanges.length || length < 144 || String.fromCharCode(...bytes.subarray(start, start + 12)) !== 'ICC_PROFILE\0'
        || bytes[start + 12] !== 1 || bytes[start + 13] !== 1 || size !== end - profile
        || String.fromCharCode(...bytes.subarray(profile + 36, profile + 40)) !== 'acsp') badJpeg();
      iccRanges.push([markerStart, end]);
    } else if (marker === 0xe0) {
      // Standard JFIF header only; reject embedded thumbnails and arbitrary APP data.
      if (frame || sawScan || jfifSeen || length !== 16 || String.fromCharCode(...bytes.subarray(start, start + 5)) !== 'JFIF\0'
        || bytes[start + 12] !== 0 || bytes[start + 13] !== 0) badJpeg();
      jfifSeen = true;
    } else if (marker === 0xdb) {
      if (length < 67) badJpeg();
      for (let cursor = start; cursor < end;) {
        const table = bytes[cursor++];
        if ((table >> 4) !== 0 || (table & 15) > 3 || cursor + 64 > end) badJpeg();
        for (let index = 0; index < 64; index++) if (bytes[cursor + index] === 0) badJpeg();
        quantization.add(table & 15);
        cursor += 64;
      }
    } else if (marker === 0xc4) {
      if (length < 20) badJpeg();
      for (let cursor = start; cursor < end;) {
        const table = bytes[cursor++];
        if ((table >> 4) > 1 || (table & 15) > 3 || cursor + 16 > end) badJpeg();
        let symbols = 0;
        let available = 1;
        for (let index = 0; index < 16; index++) {
          const count = bytes[cursor++];
          available = available * 2 - count;
          if (available < 0) badJpeg();
          symbols += count;
        }
        if (!symbols || symbols > 256 || cursor + symbols > end) badJpeg();
        huffman.add(table);
        cursor += symbols;
      }
    } else if (marker === 0xc0 || marker === 0xc2) {
      if (frame || length < 11 || bytes[start] !== 8) badJpeg();
      const height = u16(start + 1);
      const width = u16(start + 3);
      const count = bytes[start + 5];
      if (!height || !width || width > 2048 || height > 2048 || ![1, 3].includes(count) || length !== 8 + 3 * count) badJpeg();
      const components = new Map();
      for (let cursor = start + 6; cursor < end; cursor += 3) {
        const id = bytes[cursor];
        const sampling = bytes[cursor + 1];
        const table = bytes[cursor + 2];
        if (components.has(id) || !(sampling >> 4) || (sampling >> 4) > 4 || !(sampling & 15) || (sampling & 15) > 4 || table > 3) badJpeg();
        components.set(id, table);
      }
      frame = { width, height, components, progressive: marker === 0xc2 };
    } else if (marker === 0xdd) {
      if (length !== 4) badJpeg();
    } else if (marker === 0xda) {
      if (!frame || length < 8) badJpeg();
      const count = bytes[start];
      if (!count || count > frame.components.size || length !== 6 + 2 * count) badJpeg();
      const selected = new Set();
      const spectralStart = bytes[end - 3];
      const spectralEnd = bytes[end - 2];
      const approximation = bytes[end - 1];
      if (frame.progressive) {
        if (spectralStart > spectralEnd || spectralEnd > 63 || (spectralStart === 0 && spectralEnd !== 0)
          || (spectralStart > 0 && count !== 1) || (approximation >> 4) > 13 || (approximation & 15) > 13
          || (approximation >> 4) !== 0 && (approximation >> 4) !== (approximation & 15) + 1) badJpeg();
      } else if (spectralStart !== 0 || spectralEnd !== 63 || approximation !== 0) badJpeg();
      for (let cursor = start + 1; cursor < end - 3; cursor += 2) {
        const id = bytes[cursor];
        const tables = bytes[cursor + 1];
        if (selected.has(id) || !frame.components.has(id) || !quantization.has(frame.components.get(id))) badJpeg();
        if ((tables >> 4) > 3 || (tables & 15) > 3) badJpeg();
        if ((!frame.progressive || spectralStart === 0) && !huffman.has(tables >> 4)) badJpeg();
        if ((!frame.progressive || spectralStart > 0) && !huffman.has(0x10 | (tables & 15))) badJpeg();
        selected.add(id);
        scannedComponents.add(id);
      }
      sawScan = true;
      at = end;
      const entropyBefore = entropy;
      while (at < bytes.length) {
        if (bytes[at] !== 0xff) { at++; entropy++; continue; }
        let next = at + 1;
        while (bytes[next] === 0xff) next++;
        if (bytes[next] === 0 || bytes[next] >= 0xd0 && bytes[next] <= 0xd7) {
          if (bytes[next] === 0) entropy++;
          at = next + 1;
        } else break;
      }
      if (entropy === entropyBefore) badJpeg();
      continue;
    } else badJpeg();
    at = end;
  }
  badJpeg();
}

async function readJpeg(request) {
  if (request.headers.get('Content-Type')?.trim().toLowerCase() !== 'image/jpeg') throw new HttpError(415, 'Upload image/jpeg.');
  if (request.headers.get('Content-Encoding') && request.headers.get('Content-Encoding') !== 'identity') throw new HttpError(415, 'Compressed upload requests are not supported.');
  const declared = request.headers.get('Content-Length');
  if (declared && Number(declared) > MAX_MEDIA_BYTES) throw new HttpError(413, 'Each converted photo must be 350 KiB or smaller.');
  if (!request.body) throw new HttpError(400, 'Choose a JPEG photo.');
  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_MEDIA_BYTES) { await reader.cancel(); throw new HttpError(413, 'Each converted photo must be 350 KiB or smaller.'); }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  const { width, height, iccRanges } = inspectJpeg(bytes);
  if (!iccRanges.length) return { bytes, width, height };
  const stripped = new Uint8Array(bytes.length - iccRanges.reduce((sum, [start, end]) => sum + end - start, 0));
  let source = 0;
  let target = 0;
  for (const [start, end] of iccRanges) {
    stripped.set(bytes.subarray(source, start), target);
    target += start - source;
    source = end;
  }
  stripped.set(bytes.subarray(source), target);
  return { bytes: stripped, width, height };
}

async function pendingSubmission(id, env) {
  const row = await env.DB.prepare(`SELECT s.id, s.kind, s.status, s.base_version, s.changes_json,
    p.record_json, p.version, p.status AS playground_status
    FROM submissions s LEFT JOIN playgrounds p ON p.id = s.target_id WHERE s.id = ?`).bind(id).first();
  if (!row) throw new HttpError(404, 'Suggestion not found.');
  if (row.status !== 'pending' || !['add', 'edit'].includes(row.kind)) throw new HttpError(409, 'Photos can only be added to a pending new playground or profile correction.');
  if (row.kind === 'edit' && (row.playground_status !== 'active' || row.version !== row.base_version)) throw new HttpError(409, 'This profile changed. Refresh the review queue before adding photos.');
  const record = row.record_json ? JSON.parse(row.record_json) : JSON.parse(row.changes_json);
  return { ...row, name: String(record.name || 'this playground'), existingCount: row.kind === 'edit' && Array.isArray(record.photos) ? record.photos.length : 0 };
}

const draftPhoto = (row) => ({ id: row.id, url: `/api/admin/media/${row.id}.jpg`, alt: row.alt,
  byteLength: row.byte_length, width: row.width, height: row.height });

export async function listDraftPhotos(id, env) {
  const submission = await pendingSubmission(id, env);
  const { results } = await env.DB.prepare(`SELECT id, alt, byte_length, width, height FROM moderator_media
    WHERE submission_id = ? AND status = 'draft' ORDER BY created_at, id`).bind(id).all();
  return { photos: results.map(draftPhoto), maxPhotos: MAX_PHOTOS, remainingSlots: Math.max(0, MAX_PHOTOS - submission.existingCount - results.length) };
}

export async function uploadDraftPhoto(id, request, env, moderator) {
  const submission = await pendingSubmission(id, env);
  const alt = validatePhotoAlt(new URL(request.url).searchParams.get('alt'), `Photo of ${submission.name}`);
  const { bytes, width, height } = await readJpeg(request);
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  const sha256 = [...new Uint8Array(hash)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  const photoId = crypto.randomUUID();
  const result = await env.DB.prepare(`INSERT INTO moderator_media
    (id, submission_id, status, jpeg, byte_length, sha256, width, height, alt, created_at, created_by)
    SELECT ?, s.id, 'draft', ?, ?, ?, ?, ?, ?, ?, ? FROM submissions s
    WHERE s.id = ? AND s.status = 'pending' AND s.kind IN ('add', 'edit')
      AND (s.kind = 'add' OR EXISTS (SELECT 1 FROM playgrounds p WHERE p.id = s.target_id AND p.status = 'active' AND p.version = s.base_version))
      AND (SELECT COUNT(*) FROM moderator_media) < ?
      AND COALESCE((SELECT SUM(byte_length) FROM moderator_media), 0) + ? <= ?
      AND (CASE WHEN s.kind = 'edit' THEN COALESCE((SELECT json_array_length(record_json, '$.photos') FROM playgrounds WHERE id = s.target_id), 0) ELSE 0 END)
        + (SELECT COUNT(*) FROM moderator_media WHERE submission_id = s.id AND status = 'draft') < ?`)
    .bind(photoId, bytes.buffer, bytes.length, sha256, width, height, alt, new Date().toISOString(), moderator.email,
      id, MAX_MEDIA_ROWS, bytes.length, MAX_TOTAL_BYTES, MAX_PHOTOS).run();
  if (!result.meta.changes) throw new HttpError(409, 'The suggestion changed, its gallery is full, or photo storage has reached its limit. Refresh the review queue.');
  return { photo: draftPhoto({ id: photoId, alt, byte_length: bytes.length, width, height }) };
}

export async function deleteDraftPhoto(id, photoId, env) {
  await pendingSubmission(id, env);
  const result = await env.DB.prepare(`DELETE FROM moderator_media WHERE id = ? AND submission_id = ? AND status = 'draft'
    AND EXISTS (SELECT 1 FROM submissions WHERE id = ? AND status = 'pending' AND kind IN ('add', 'edit'))`).bind(photoId, id, id).run();
  if (!result.meta.changes) throw new HttpError(409, 'This draft photo was not found or the suggestion has already been reviewed.');
  return { deleted: true };
}

export async function mediaResponse(id, request, env, preview = false) {
  const row = await env.DB.prepare(`SELECT jpeg, byte_length, sha256 FROM moderator_media WHERE id = ?${preview ? '' : " AND status = 'published'"}`).bind(id).first();
  if (!row) throw new HttpError(404, 'Photo not found.');
  const etag = `"sha256-${row.sha256}"`;
  const headers = { 'Content-Type': 'image/jpeg', 'X-Content-Type-Options': 'nosniff',
    'Content-Length': String(row.byte_length), 'Cache-Control': preview ? 'no-store' : 'public, max-age=31536000, immutable, no-transform', ETag: etag };
  if (request.headers.get('If-None-Match')?.split(',').map((tag) => tag.trim()).some((tag) => tag === '*' || tag === etag || tag === `W/${etag}`)) {
    delete headers['Content-Length'];
    return new Response(null, { status: 304, headers });
  }
  const bytes = row.jpeg instanceof ArrayBuffer ? new Uint8Array(row.jpeg) : new Uint8Array(row.jpeg);
  return new Response(request.method === 'HEAD' ? null : bytes, { headers });
}

export async function approvalPhotos(submission, currentPhotos, options, env) {
  if (submission.kind === 'remove' && (options.photoIds.length || options.coverPhotoId)) throw new HttpError(400, 'Removal requests cannot publish or reorder photos.');
  const existing = Array.isArray(currentPhotos) ? currentPhotos : [];
  let rows = [];
  if (options.photoIds.length) {
    const placeholders = options.photoIds.map(() => '?').join(',');
    const result = await env.DB.prepare(`SELECT id, alt FROM moderator_media WHERE submission_id = ? AND status = 'draft' AND id IN (${placeholders})`)
      .bind(submission.id, ...options.photoIds).all();
    if (result.results.length !== options.photoIds.length) throw new HttpError(409, 'A selected photo is missing, already published, or belongs to another suggestion. Refresh the review queue.');
    const byId = new Map(result.results.map((row) => [row.id, row]));
    rows = options.photoIds.map((id) => byId.get(id));
  }
  const photos = [...existing, ...rows.map((row) => ({ id: row.id, url: `/media/${row.id}.jpg`, alt: row.alt, attribution: 'Moderator photo' }))];
  if (photos.length > MAX_PHOTOS) throw new HttpError(400, 'Each playground can have at most 12 photos.');
  if (options.coverPhotoId) {
    const index = photos.findIndex((photo) => photo.id === options.coverPhotoId);
    if (index < 0) throw new HttpError(400, 'Choose a cover photo from the existing gallery or the selected new photos.');
    photos.unshift(...photos.splice(index, 1));
  }
  return photos;
}

export function selectedPhotoGuard(id, photoIds) {
  if (!photoIds.length) return { sql: '', args: [] };
  return { sql: ` AND (SELECT COUNT(*) FROM moderator_media WHERE submission_id = ? AND status = 'draft' AND id IN (${photoIds.map(() => '?').join(',')})) = ?`,
    args: [id, ...photoIds, photoIds.length] };
}

export function publishPhotoStatements(env, submissionId, playgroundId, photoIds, token, now) {
  const statements = [];
  if (photoIds.length) statements.push(env.DB.prepare(`UPDATE moderator_media SET status = 'published', playground_id = ?, published_at = ?
    WHERE submission_id = ? AND status = 'draft' AND id IN (${photoIds.map(() => '?').join(',')})
      AND EXISTS (SELECT 1 FROM submissions WHERE id = ? AND status = 'approved' AND decision_token = ?)`)
    .bind(playgroundId, now, submissionId, ...photoIds, submissionId, token));
  statements.push(discardDraftStatement(env, submissionId, token, 'approved'));
  return statements;
}

export function discardDraftStatement(env, submissionId, token, status) {
  return env.DB.prepare(`DELETE FROM moderator_media WHERE submission_id = ? AND status = 'draft'
    AND EXISTS (SELECT 1 FROM submissions WHERE id = ? AND status = ? AND decision_token = ?)`)
    .bind(submissionId, submissionId, status, token);
}
