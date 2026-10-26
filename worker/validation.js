export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const fail = (message) => { throw new HttpError(400, message); };
const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
  && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);

function fields(value, allowed, path) {
  if (!object(value)) fail(`${path} must be an object.`);
  for (const key of Object.keys(value)) {
    if (!Object.hasOwn(allowed, key)) fail(`${path}.${key} is not an editable field.`);
  }
  const output = {};
  for (const key of Object.keys(value)) output[key] = allowed[key](value[key], `${path}.${key}`);
  return output;
}

const text = (max, required = false) => (value, path) => {
  if (typeof value !== 'string' || value.length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value)) {
    fail(`${path} must be text with at most ${max} characters.`);
  }
  const result = value.trim();
  if (required && !result) fail(`${path} is required.`);
  return result;
};
const choice = (choices) => (value, path) => {
  if (!choices.includes(value)) fail(`${path} has an unsupported value.`);
  return value;
};
const count = (max) => (value, path) => {
  if (value === null) return null;
  if (!Number.isInteger(value) || value < 0 || value > max) fail(`${path} must be a whole number from 0 to ${max}, or null.`);
  return value;
};
const coordinate = (min, max) => (value, path) => {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) fail(`${path} is outside the Davis area.`);
  return value;
};
const list = (choices) => (value, path) => {
  if (!Array.isArray(value) || value.length > choices.length) fail(`${path} must be a list.`);
  value.forEach((item) => choice(choices)(item, path));
  if (new Set(value).size !== value.length) fail(`${path} contains a duplicate.`);
  return [...value];
};
const url = (value, path) => {
  const result = text(2048)(value, path);
  if (!result) return '';
  let parsed;
  try { parsed = new URL(result); } catch { fail(`${path} must be an http or https URL.`); }
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) fail(`${path} must be an http or https URL without credentials.`);
  return parsed.href;
};
const date = (value, path) => {
  if (value === '') return '';
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/u.test(value)
    || Number.isNaN(Date.parse(value)) || new Date(value).toISOString().slice(0, 10) !== value) fail(`${path} must be a calendar date.`);
  return value;
};
const triState = choice([true, false, null]);
const accessibility = Object.fromEntries(['stepFree', 'accessibleSurface', 'rampedStructure', 'transferPlatform', 'adaptiveSwing', 'groundLevelSensory', 'accessibleSeating']
  .map((key) => [key, choice(['unknown', 'yes', 'partial', 'no'])]));
const equipment = {
  structures: count(30), slides: count(50), climbers: count(50),
  height: choice(['unknown', 'short', 'average', 'tall', 'mixed']),
  platforms: choice(['unknown', 'sparse', 'average', 'abundant']),
  swings: (v, p) => fields(v, { flat: count(30), bucket: count(30), adaptive: count(30) }, p),
  features: list(['monkey bars', 'climbing wall', 'rope/net', 'spinner', 'seesaw', 'zip line', 'balance play', 'sensory panels', 'sand play', 'water play', 'imaginative play']),
};
const shade = choice(['unknown', 'none', 'some', 'mostly', 'full']);
const site = {
  ageBands: list(['2–5', '5–12', 'not_posted']),
  challenge: choice(['unknown', 'gentle', 'moderate', 'adventurous', 'mixed']),
  surfaces: list(['wood fiber', 'rubber', 'turf', 'sand', 'grass']),
  fencing: choice(['unknown', 'none', 'partial', 'full']), gate: triState,
  shadeEquipment: shade, shadeSeating: shade,
  restroom: choice(['unknown', 'on_site', 'nearby', 'none']),
  drinkingFountain: triState, benches: count(100), picnicTables: count(100),
  parking: choice(['unknown', 'lot', 'street', 'both', 'none']), bikeRack: triState,
};
const editable = {
  name: text(100, true), parkName: text(100), address: text(180),
  coordinates: (v, p) => fields(v, { lat: coordinate(38, 39), lng: coordinate(-123, -121) }, p),
  summary: text(240), cityUrl: url, googleMapsUrl: url, observedAt: date,
  equipment: (v, p) => fields(v, equipment, p),
  site: (v, p) => fields(v, site, p),
  accessibility: (v, p) => fields(v, accessibility, p),
};

export function validateChanges(value, kind = 'edit') {
  const result = fields(value, editable, 'changes');
  if (kind === 'add' && (!result.name || !result.coordinates
    || !Object.hasOwn(result.coordinates, 'lat') || !Object.hasOwn(result.coordinates, 'lng'))) {
    fail('A new playground needs a name, latitude, and longitude.');
  }
  if (kind === 'edit' && !hasLeaf(result)) fail('Include at least one changed field.');
  return result;
}

function hasLeaf(value) {
  return Object.values(value).some((item) => !object(item) || hasLeaf(item));
}

export function validateSubmission(value) {
  if (!object(value)) fail('The submission must be an object.');
  const allowed = ['kind', 'targetId', 'baseVersion', 'changes', 'reason', 'notes', 'turnstileToken', 'website'];
  for (const key of Object.keys(value)) if (!allowed.includes(key)) fail(`Unknown submission field: ${key}.`);
  const kind = choice(['add', 'edit', 'remove'])(value.kind, 'kind');
  const reason = text(100)(value.reason ?? '', 'reason');
  const notes = text(1500)(value.notes ?? '', 'notes');
  const token = text(2048, true)(value.turnstileToken, 'turnstileToken');
  const website = text(500)(value.website ?? '', 'website');
  if (website) fail('This submission could not be accepted.');
  if (kind === 'add' && (value.targetId !== undefined || value.baseVersion !== undefined)) fail('New playgrounds must not specify an existing ID or version.');
  let targetId = null;
  let baseVersion = null;
  if (kind !== 'add') {
    targetId = text(100, true)(value.targetId, 'targetId');
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/u.test(targetId)) fail('Invalid playground ID.');
    baseVersion = value.baseVersion;
    if (!Number.isSafeInteger(baseVersion) || baseVersion < 1) fail('An existing playground needs its current version.');
  }
  let changes = {};
  if (kind === 'remove') {
    if (value.changes !== undefined && (!object(value.changes) || Object.keys(value.changes).length)) fail('Removal requests cannot edit profile fields.');
    if (!reason) fail('Please give a reason for removing this location.');
  } else {
    changes = validateChanges(value.changes, kind);
  }
  return { kind, targetId, baseVersion, changes, reason, notes, token };
}

export function validatePlaygroundId(value, path = 'playgroundId') {
  const id = text(100, true)(value, path);
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/u.test(id)) fail('Invalid playground ID.');
  return id;
}

export function validateReview(value) {
  const rating = (number, path) => number === null ? null : choice([1, 2, 3, 4, 5])(number, path);
  const validated = fields(value, {
    playgroundId: validatePlaygroundId,
    displayName: text(60), visitedAt: date,
    overall: rating, fun: rating, condition: rating, shade: rating,
    crowding: choice(['unknown', 'quiet', 'comfortable', 'busy', 'packed']),
    childAges: list(['0–2', '2–5', '5–8', '9–12']), comment: text(1500),
    publishConsent: choice([true]), turnstileToken: text(2048, true), website: text(500),
  }, 'review');
  if (!validated.playgroundId) fail('A playground ID is required.');
  if (validated.publishConsent !== true) fail('Please consent to publishing this review.');
  if (!validated.turnstileToken) fail('Please complete the bot check.');
  if (validated.website) fail('This review could not be accepted.');
  const review = {
    playgroundId: validated.playgroundId,
    displayName: validated.displayName || 'Anonymous visitor', visitedAt: validated.visitedAt || '',
    overall: validated.overall ?? null, fun: validated.fun ?? null,
    condition: validated.condition ?? null, shade: validated.shade ?? null,
    crowding: validated.crowding || 'unknown', childAges: validated.childAges || [],
    comment: validated.comment || '', token: validated.turnstileToken,
  };
  if (review.overall === null && !review.comment) fail('Include a comment or an overall rating.');
  return review;
}

export function mergeChanges(base, changes) {
  const result = structuredClone(base);
  for (const [key, value] of Object.entries(changes)) {
    if (object(value)) result[key] = mergeChanges(object(result[key]) ? result[key] : {}, value);
    else result[key] = structuredClone(value);
  }
  return result;
}

export function newPlayground(id, changes) {
  return mergeChanges({
    id, name: '', parkName: '', address: '', summary: '', cityUrl: '', googleMapsUrl: '',
    photos: [], playAreas: [], source: { label: 'Community contribution', url: '' },
    equipment: { structures: null, slides: null, climbers: null, height: 'unknown', platforms: 'unknown', swings: { flat: null, bucket: null, adaptive: null }, features: [] },
    site: { ageBands: [], challenge: 'unknown', surfaces: [], fencing: 'unknown', gate: null, shadeEquipment: 'unknown', shadeSeating: 'unknown', restroom: 'unknown', drinkingFountain: null, benches: null, picnicTables: null, parking: 'unknown', bikeRack: null },
    accessibility: Object.fromEntries(Object.keys(accessibility).map((key) => [key, 'unknown'])),
    observedAt: '', catalogStatus: 'active', version: 1,
  }, changes);
}

// Explicitly shape responses so a mistaken notebook import cannot expose its private data.
export function publicRecord(record, version) {
  const result = {};
  for (const key of ['id', ...Object.keys(editable)]) {
    if (Object.hasOwn(record, key)) result[key] = structuredClone(record[key]);
  }
  const select = (value, keys) => Object.fromEntries(keys.filter((key) => object(value) && Object.hasOwn(value, key)).map((key) => [key, structuredClone(value[key])]));
  if (record.coordinates) result.coordinates = select(record.coordinates, ['lat', 'lng']);
  if (record.equipment) {
    result.equipment = select(record.equipment, Object.keys(equipment));
    if (record.equipment.swings) result.equipment.swings = select(record.equipment.swings, ['flat', 'bucket', 'adaptive']);
  }
  if (record.site) result.site = select(record.site, Object.keys(site));
  if (record.accessibility) result.accessibility = select(record.accessibility, Object.keys(accessibility));
  result.photos = Array.isArray(record.photos) ? record.photos.map((photo) => select(photo, ['id', 'url', 'alt', 'attribution'])) : [];
  result.playAreas = Array.isArray(record.playAreas) ? record.playAreas.map((area) => ({
    ...select(area, ['id', 'label']), coordinates: select(area?.coordinates, ['lat', 'lng']),
  })) : [];
  result.source = select(record.source, ['label', 'url']);
  result.catalogStatus = 'active';
  result.version = version;
  return result;
}

export async function readJson(request, maxBytes = 32768) {
  const contentType = request.headers.get('content-type') || '';
  if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/iu.test(contentType)) throw new HttpError(415, 'Send application/json.');
  const declared = request.headers.get('content-length');
  if (declared && Number(declared) > maxBytes) throw new HttpError(413, 'The submission is too large.');
  if (!request.body) fail('A JSON body is required.');
  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) { await reader.cancel(); throw new HttpError(413, 'The submission is too large.'); }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
  catch { fail('Send valid JSON.'); }
}

export function validateDecision(value) {
  return fields(value, { note: text(1000) }, 'decision');
}

export function validateApproval(value) {
  const uuid = (id, path) => {
    if (typeof id !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u.test(id)) fail(`${path} must be a photo ID.`);
    return id;
  };
  const validated = fields(value, {
    note: text(1000), coverPhotoId: text(240, true),
    photoIds: (ids, path) => {
      if (!Array.isArray(ids) || ids.length > 12 || new Set(ids).size !== ids.length) fail(`${path} must contain at most 12 unique photo IDs.`);
      return ids.map((id) => uuid(id, path));
    },
  }, 'approval');
  return { note: validated.note || '', photoIds: validated.photoIds || [], coverPhotoId: validated.coverPhotoId || null };
}

export function validatePhotoAlt(value, fallback) {
  const alt = text(240)(value ?? '', 'alt');
  return alt || fallback;
}
