import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_BACKUP = path.resolve(ROOT, "../davis-playgrounds-backup-2026-10-23.json");
const MAX_PHOTO_BYTES = 5 * 1024 * 1024;
const ACCESS_FIELDS = ["stepFree", "accessibleSurface", "rampedStructure", "transferPlatform", "adaptiveSwing", "groundLevelSensory", "accessibleSeating"];
const PUBLIC_KEYS = new Set(["version", "id", "name", "parkName", "address", "coordinates", "summary", "cityUrl", "googleMapsUrl", "source", "coordinatePrecision", "verificationStatus", "playAreas", "equipment", "site", "accessibility", "observedAt", "photos"]);

const plain = (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const clone = (value) => JSON.parse(JSON.stringify(value));

// Match the local app's recursive merge: objects merge, arrays and scalar values replace.
export function deepMerge(base, override) {
  if (!plain(base) || !plain(override)) return clone(override);
  const output = clone(base);
  for (const key of Object.keys(override)) {
    if (["__proto__", "prototype", "constructor"].includes(key)) throw new Error("Unsafe backup object key.");
    output[key] = plain(override[key]) && plain(output[key]) ? deepMerge(output[key], override[key]) : clone(override[key]);
  }
  return output;
}

function defaults() {
  return {
    id: "", name: "", parkName: "", address: "", coordinates: { lat: 38.5449, lng: -121.7405 },
    summary: "", cityUrl: "", googleMapsUrl: "", photos: [], playAreas: [], source: { label: "Owner-added", url: "" },
    equipment: { structures: null, slides: null, climbers: null, height: "unknown", platforms: "unknown", swings: { flat: null, bucket: null, adaptive: null }, features: [] },
    site: { ageBands: [], challenge: "unknown", surfaces: [], fencing: "unknown", gate: null, shadeEquipment: "unknown", shadeSeating: "unknown", restroom: "unknown", drinkingFountain: null, benches: null, picnicTables: null, parking: "unknown", bikeRack: null },
    accessibility: Object.fromEntries(ACCESS_FIELDS.map((key) => [key, "unknown"])),
    observedAt: "", catalogStatus: "active",
  };
}

function text(value, maximum = 10000) {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string" || value.length > maximum) throw new Error("Invalid public text field.");
  return value;
}

function strings(value) {
  return Array.isArray(value) ? value.filter((item) => typeof item === "string").map((item) => text(item, 100)) : [];
}

function url(value) {
  if (!value || typeof value !== "string") return "";
  try {
    const parsed = new URL(value);
    return ["http:", "https:"].includes(parsed.protocol) && !parsed.username && !parsed.password ? parsed.href : "";
  } catch { return ""; }
}

function count(value) {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) throw new Error("Invalid equipment count.");
  return value;
}

function boolean(value) {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "boolean") throw new Error("Invalid yes/no observation.");
  return value;
}

function coordinates(value) {
  const lat = Number(value?.lat);
  const lng = Number(value?.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < 38 || lat > 39 || lng < -123 || lng > -121) throw new Error("A playground coordinate is outside the expected Davis area.");
  return { lat, lng };
}

function parsePhoto(dataUrl) {
  const match = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/]*={0,2})$/i.exec(dataUrl);
  if (!match || match[2].length % 4 !== 0) throw new Error("A photo has an unsupported data URL.");
  const bytes = Buffer.from(match[2], "base64");
  if (!bytes.length || bytes.length > MAX_PHOTO_BYTES) throw new Error("A photo exceeds the export size limit.");
  const type = match[1].toLowerCase();
  const valid = type === "jpeg" ? bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
    : type === "png" ? bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
    : bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP";
  if (!valid) throw new Error("A photo's bytes do not match its image type.");
  return { bytes, filename: `${createHash("sha256").update(bytes).digest("hex")}.${type === "jpeg" ? "jpg" : type}` };
}

export function publicRecord(input, photos) {
  const eq = input.equipment;
  const site = input.site;
  const record = {
    version: 1,
    id: text(input.id, 200), name: text(input.name || "Unnamed playground", 300), parkName: text(input.parkName, 300),
    address: text(input.address, 1000), coordinates: coordinates(input.coordinates), summary: text(input.summary),
    cityUrl: url(input.cityUrl), googleMapsUrl: url(input.googleMapsUrl),
    source: { label: text(input.source?.label, 1000), url: url(input.source?.url) },
    playAreas: Array.isArray(input.playAreas) ? input.playAreas.filter((area) => area && area.coordinates).map((area, index) => ({
      id: text(area.id || `${input.id}-area-${index + 1}`, 200), label: text(area.label || `Play area ${index + 1}`, 300), coordinates: coordinates(area.coordinates),
    })) : [],
    equipment: {
      structures: count(eq.structures), slides: count(eq.slides), climbers: count(eq.climbers), height: text(eq.height, 100), platforms: text(eq.platforms, 100),
      swings: { flat: count(eq.swings.flat), bucket: count(eq.swings.bucket), adaptive: count(eq.swings.adaptive) }, features: strings(eq.features),
    },
    site: {
      ageBands: strings(site.ageBands), challenge: text(site.challenge, 100), surfaces: strings(site.surfaces), fencing: text(site.fencing, 100), gate: boolean(site.gate),
      shadeEquipment: text(site.shadeEquipment, 100), shadeSeating: text(site.shadeSeating, 100), restroom: text(site.restroom, 100),
      drinkingFountain: boolean(site.drinkingFountain), benches: count(site.benches), picnicTables: count(site.picnicTables), parking: text(site.parking, 100), bikeRack: boolean(site.bikeRack),
    },
    accessibility: Object.fromEntries(ACCESS_FIELDS.map((key) => [key, text(input.accessibility[key], 100)])),
    observedAt: text(input.observedAt, 100),
    photos: (Array.isArray(input.photos) ? input.photos : []).map((original, index) => {
      const photo = typeof original === "string" ? { url: original } : original;
      if (!photo || typeof photo.url !== "string") throw new Error("Invalid photo record.");
      let imageUrl;
      if (photo.url.startsWith("data:")) {
        const parsed = parsePhoto(photo.url);
        photos.set(parsed.filename, parsed.bytes);
        imageUrl = `/photos/${parsed.filename}`;
      } else {
        imageUrl = url(photo.url);
        if (!imageUrl) throw new Error("A photo URL is unsafe.");
      }
      return { id: text(photo.id || `${input.id}-photo-${index + 1}`, 200), url: imageUrl, alt: text(photo.alt || `Photo of ${input.name}`, 2000), attribution: text(photo.attribution, 2000) };
    }),
  };
  if (!record.id || !/^[a-z0-9][a-z0-9-]*$/.test(record.id)) throw new Error("Invalid playground ID.");
  for (const key of ["coordinatePrecision", "verificationStatus"]) if (input[key]) record[key] = text(input[key], 100);
  return record;
}

function assertPublicRecord(record) {
  assert(Object.keys(record).every((key) => PUBLIC_KEYS.has(key)));
  const expected = {
    coordinates: ["lat", "lng"], source: ["label", "url"],
    equipment: ["structures", "slides", "climbers", "height", "platforms", "swings", "features"],
    site: ["ageBands", "challenge", "surfaces", "fencing", "gate", "shadeEquipment", "shadeSeating", "restroom", "drinkingFountain", "benches", "picnicTables", "parking", "bikeRack"],
    accessibility: ACCESS_FIELDS,
  };
  for (const [key, keys] of Object.entries(expected)) assert.deepEqual(Object.keys(record[key]).sort(), [...keys].sort());
  assert.deepEqual(Object.keys(record.equipment.swings).sort(), ["adaptive", "bucket", "flat"]);
  for (const photo of record.photos) assert.deepEqual(Object.keys(photo).sort(), ["alt", "attribution", "id", "url"]);
  for (const area of record.playAreas) {
    assert.deepEqual(Object.keys(area).sort(), ["coordinates", "id", "label"]);
    assert.deepEqual(Object.keys(area.coordinates).sort(), ["lat", "lng"]);
  }
}

function privacyCheck() {
  const marker = "PRIVATE_EXPORT_CANARY_19f6482c";
  const input = defaults();
  input.id = "privacy-test";
  for (const key of ["privateNotes", "reviews", "favorites", "removalNotes", "savedInternals", "autoAlt"]) input[key] = marker;
  for (const value of [input.coordinates, input.source, input.equipment, input.equipment.swings, input.site, input.accessibility]) value.privateNotes = marker;
  input.photos = [{ id: "test-photo", url: "https://example.com/photo.jpg", privateNotes: marker, autoAlt: marker }];
  input.playAreas = [{ id: "test-area", label: "Test area", coordinates: { lat: 38.54, lng: -121.74, privateNotes: marker }, privateNotes: marker }];
  const result = publicRecord(input, new Map());
  assertPublicRecord(result);
  assert(!JSON.stringify(result).includes(marker), "A private canary escaped the recursive whitelist.");
  assert.equal(result.equipment.slides, null);
  input.equipment.slides = 0;
  assert.equal(publicRecord(input, new Map()).equipment.slides, 0);
  assert.equal(url("javascript:alert(1)"), "");
  assert.equal(url("https://user:password@example.com"), "");
  assert.deepEqual(deepMerge({ a: { b: 1, c: 2 }, d: [1] }, { a: { b: 0 }, d: [] }), { a: { b: 0, c: 2 }, d: [] });
}

export async function exportPublic({ backupPath = DEFAULT_BACKUP, dryRun = false } = {}) {
  privacyCheck();
  const backup = JSON.parse(await readFile(backupPath, "utf8"));
  if (!plain(backup.data) || !plain(backup.data.overrides) || !Array.isArray(backup.data.added)) throw new Error("The file is not a compatible playground backup.");
  const sandbox = vm.createContext({ window: {} });
  // Only repository code is evaluated. The backup is parsed as JSON and is never evaluated.
  vm.runInContext(await readFile(path.join(ROOT, "data/playgrounds.js"), "utf8"), sandbox, { timeout: 1000 });
  const seed = clone(sandbox.window.PLAYGROUND_DATA);
  const starter = seed.playgrounds.map((raw) => {
    const base = deepMerge(defaults(), raw);
    return backup.data.overrides[base.id] ? deepMerge(base, backup.data.overrides[base.id]) : base;
  });
  const starterIds = new Set(starter.map((pg) => pg.id));
  const added = backup.data.added.map((raw) => deepMerge(defaults(), raw)).filter((pg) => pg.id && !starterIds.has(pg.id));
  const all = [...starter, ...added];
  const active = all.filter((pg) => pg.catalogStatus !== "hidden");
  const photos = new Map();
  const playgrounds = active.map((pg) => publicRecord(pg, photos));
  assert.equal(new Set(playgrounds.map((pg) => pg.id)).size, playgrounds.length, "Duplicate playground IDs.");
  playgrounds.forEach(assertPublicRecord);
  const updatedAt = backup.exportedAt || backup.data.updatedAt;
  if (typeof updatedAt !== "string" || !Number.isFinite(Date.parse(updatedAt))) throw new Error("The backup export timestamp is invalid.");
  const catalog = {
    version: 1, updatedAt: new Date(updatedAt).toISOString(),
    source: { name: "Davis Playgrounds field observations", url: url(seed.source?.url), gisUrl: url(seed.source?.gisUrl) },
    playgrounds,
  };
  const json = `${JSON.stringify(catalog, null, 2)}\n`;
  assert(!/"(?:privateNotes|reviews|favorites|removalNotes|removedAt|isCustom|autoAlt|legacyIds)"\s*:/.test(json), "Unexpected private field in public export.");
  const photoReferences = playgrounds.reduce((total, pg) => total + pg.photos.length, 0);
  const photoBytes = [...photos.values()].reduce((total, bytes) => total + bytes.length, 0);
  if (!dryRun) {
    await mkdir(path.join(ROOT, "public-data/photos"), { recursive: true });
    for (const [filename, bytes] of photos) await writeFile(path.join(ROOT, "public-data/photos", filename), bytes);
    await writeFile(path.join(ROOT, "public-data/catalog.json"), json);
  }
  console.log(JSON.stringify({ dryRun, records: playgrounds.length, hiddenExcluded: all.length - active.length, photoReferences, uniqueImageFiles: photos.size, actualImageMiB: Number((photoBytes / 1024 / 1024).toFixed(2)), privacyChecks: "passed" }));
  return catalog;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  let backupPath = DEFAULT_BACKUP;
  let dryRun = false;
  for (let index = 0; index < args.length; index++) {
    if (args[index] === "--dry-run") dryRun = true;
    else if (args[index] === "--backup" && args[index + 1]) backupPath = path.resolve(args[++index]);
    else throw new Error("Usage: node scripts/export-public.mjs [--backup FILE] [--dry-run]");
  }
  await exportPublic({ backupPath, dryRun });
}
