import test from 'node:test';
import assert from 'node:assert/strict';
import { HttpError, mergeChanges, newPlayground, publicRecord, readJson, validateChanges, validateSubmission } from '../validation.js';

const edit = { kind: 'edit', targetId: 'park-one', baseVersion: 1, changes: { equipment: { swings: { bucket: 4 } } }, turnstileToken: 'token' };
const invalid = (fn, status = 400) => assert.throws(fn, (error) => error instanceof HttpError && error.status === status);

test('sparse nested edits preserve all unedited public fields', () => {
  const value = validateSubmission(edit);
  const before = newPlayground('park-one', { name: 'Test park', coordinates: { lat: 38.55, lng: -121.74 }, equipment: { slides: 3, swings: { flat: 2, bucket: 0 } } });
  before.photos = [{ id: 'photo', url: '/photos/one.jpg', alt: 'A slide' }];
  const after = mergeChanges(before, value.changes);
  assert.equal(after.equipment.swings.bucket, 4);
  assert.equal(after.equipment.swings.flat, 2);
  assert.equal(after.equipment.slides, 3);
  assert.deepEqual(after.photos, before.photos);
  assert.equal(before.equipment.swings.bucket, 0);
});

test('all writable fields use explicit allowlists; private fields and prototype keys are rejected', () => {
  for (const key of ['id', 'photos', 'privateNotes', 'reviews', 'favorites', 'catalogStatus', 'source', 'version', 'isCustom']) {
    invalid(() => validateChanges({ [key]: 'injected' }));
  }
  invalid(() => validateChanges({ equipment: { privateNotes: 'secret' } }));
  invalid(() => validateChanges({ equipment: { swings: { admin: 1 } } }));
  invalid(() => validateChanges(JSON.parse('{"__proto__":{"polluted":true}}')));
  invalid(() => validateChanges({ site: { constructor: {} } }));
  invalid(() => validateSubmission({ ...edit, approved: true }));
  invalid(() => validateSubmission({ ...edit, website: 'https://spam.invalid' }));
  assert.equal({}.polluted, undefined);
});

test('counts, enums, coordinates, arrays, dates, strings and URLs reject invalid values', () => {
  for (const value of [-1, 51, 1.5, '2', Infinity, NaN]) invalid(() => validateChanges({ equipment: { slides: value } }));
  assert.equal(validateChanges({ equipment: { slides: null } }).equipment.slides, null);
  invalid(() => validateChanges({ equipment: { height: 'huge' } }));
  invalid(() => validateChanges({ coordinates: { lat: 37, lng: -121.7 } }));
  invalid(() => validateChanges({ coordinates: { lat: 38.5, lng: '-121.7' } }));
  invalid(() => validateChanges({ site: { surfaces: ['sand', 'sand'] } }));
  invalid(() => validateChanges({ site: { surfaces: ['concrete'] } }));
  invalid(() => validateChanges({ accessibility: { adaptiveSwing: true } }));
  invalid(() => validateChanges({ observedAt: '2026-02-30' }));
  assert.equal(validateChanges({ observedAt: '2024-02-29' }).observedAt, '2024-02-29');
  invalid(() => validateChanges({ summary: 'x'.repeat(241) }));
  invalid(() => validateChanges({ name: ' \t ' }));
  invalid(() => validateChanges({ summary: 'bad\u0000value' }));
  for (const badUrl of ['javascript:alert(1)', 'data:text/html,x', '/relative', 'https://user:password@example.org/']) invalid(() => validateChanges({ cityUrl: badUrl }));
  assert.equal(validateChanges({ cityUrl: 'https://example.org' }).cityUrl, 'https://example.org/');
});

test('submission kinds enforce IDs, versions, removal reason and new-location requirements', () => {
  const add = { kind: 'add', changes: { name: 'A park', coordinates: { lat: 38.55, lng: -121.74 } }, turnstileToken: 'ok' };
  assert.equal(validateSubmission(add).targetId, null);
  invalid(() => validateSubmission({ ...add, targetId: 'existing' }));
  invalid(() => validateSubmission({ ...add, changes: { name: 'A park', coordinates: { lat: 38.55 } } }));
  invalid(() => validateSubmission({ ...edit, baseVersion: 0 }));
  invalid(() => validateSubmission({ ...edit, baseVersion: '1' }));
  invalid(() => validateSubmission({ ...edit, targetId: '../admin' }));
  invalid(() => validateSubmission({ ...edit, changes: { equipment: {} } }));
  invalid(() => validateSubmission({ ...edit, kind: 'remove', changes: {}, reason: '' }));
  invalid(() => validateSubmission({ ...edit, kind: 'remove', reason: 'closed' }));
  assert.equal(validateSubmission({ ...edit, kind: 'remove', changes: {}, reason: 'closed' }).reason, 'closed');
});

test('catalog shaping excludes private notebook records', () => {
  const record = newPlayground('one', { name: 'A park', coordinates: { lat: 38.55, lng: -121.74 } });
  Object.assign(record, { privateNotes: 'secret', reviews: ['secret'], favorites: ['secret'], removalNotes: 'private' });
  record.equipment.privateNotes = 'also secret';
  record.equipment.swings.privateNotes = 'also secret';
  record.photos = [{ id: 'photo', url: '/photos/p.jpg', alt: 'Slide', originalFilename: 'private file name' }];
  const output = publicRecord(record, 4);
  assert.equal(output.version, 4);
  for (const key of ['privateNotes', 'reviews', 'favorites', 'removalNotes']) assert.equal(Object.hasOwn(output, key), false);
  assert.equal(Object.hasOwn(output.equipment, 'privateNotes'), false);
  assert.equal(Object.hasOwn(output.equipment.swings, 'privateNotes'), false);
  assert.equal(Object.hasOwn(output.photos[0], 'originalFilename'), false);
});

test('JSON input enforces content type, valid encoding and both declared and streamed byte caps', async () => {
  await assert.rejects(readJson(new Request('https://example.org', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: '{}' })), { status: 415 });
  await assert.rejects(readJson(new Request('https://example.org', { method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': '9999' }, body: '{}' }), 100), { status: 413 });
  await assert.rejects(readJson(new Request('https://example.org', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: 'x'.repeat(101) }), 100), { status: 413 });
  await assert.rejects(readJson(new Request('https://example.org', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{' })), { status: 400 });
  assert.deepEqual(await readJson(new Request('https://example.org', { method: 'POST', headers: { 'Content-Type': 'application/json; charset=utf-8' }, body: '{"x":1}' })), { x: 1 });
});
