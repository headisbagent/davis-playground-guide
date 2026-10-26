import assert from "node:assert/strict";
import { copyFile, mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TARGET = path.join(ROOT, ".generated/site");
const catalog = JSON.parse(await readFile(path.join(ROOT, "public-data/catalog.json"), "utf8"));
assert(Array.isArray(catalog.playgrounds) && catalog.playgrounds.length > 0, "Export a public catalog first.");
assert(!/"(?:privateNotes|reviews|favorites|removalNotes|removedAt|isCustom|autoAlt|legacyIds)"\s*:/.test(JSON.stringify(catalog)), "The catalog contains private fields.");
assert.equal(TARGET, path.resolve(ROOT, ".generated", "site"));

// This directory is exclusively generated output. Never copy the repository
// recursively. Clear files without removing directories: Windows sync/indexing
// tools can hold a directory handle even while its files remain writable.
async function clearGeneratedFiles(directory) {
  let entries;
  try { entries = await readdir(directory, { withFileTypes: true }); }
  catch (error) { if (error.code === 'ENOENT') return; throw error; }
  for (const entry of entries) {
    const absolute = path.join(directory, entry.name);
    if (entry.isDirectory()) await clearGeneratedFiles(absolute);
    else await rm(absolute, { force: true, maxRetries: 3, retryDelay: 100 });
  }
}
await clearGeneratedFiles(TARGET);
await mkdir(path.join(TARGET, "data"), { recursive: true });
await mkdir(path.join(TARGET, "photos"), { recursive: true });
for (const filename of ["index.html", "styles.css", "app.js", "favicon.svg"]) await copyFile(path.join(ROOT, filename), path.join(TARGET, filename));
await writeFile(path.join(TARGET, "config.js"), 'window.PLAYGROUND_CONFIG = Object.freeze({ mode: "public" });\n');
const escapedData = JSON.stringify(catalog).replaceAll("<", "\\u003c").replaceAll("\u2028", "\\u2028").replaceAll("\u2029", "\\u2029");
await writeFile(path.join(TARGET, "data/playgrounds.js"), `window.PLAYGROUND_DATA = ${escapedData};\n`);
await copyFile(path.join(ROOT, "public-data/catalog.json"), path.join(TARGET, "data/catalog.json"));
const photoNames = new Set();
for (const pg of catalog.playgrounds) {
  for (const photo of pg.photos) {
    if (!photo.url.startsWith("/photos/")) continue;
    const filename = photo.url.slice("/photos/".length);
    assert(/^[a-f0-9]{64}\.(jpg|png|webp)$/.test(filename), "Unsafe public photo path.");
    photoNames.add(filename);
  }
}
for (const filename of photoNames) await copyFile(path.join(ROOT, "public-data/photos", filename), path.join(TARGET, "photos", filename));

// Admin assets are an explicit allowlist too; no backend source, secrets, or local data.
let adminCount = 0;
for (const filename of ["index.html", "admin.js", "admin.css", "photo-upload.js"]) {
  const source = path.join(ROOT, "admin", filename);
  try { await stat(source); } catch (error) { if (error.code === "ENOENT") continue; throw error; }
  await mkdir(path.join(TARGET, "admin"), { recursive: true });
  await copyFile(source, path.join(TARGET, "admin", filename));
  adminCount++;
}
await writeFile(path.join(TARGET, "robots.txt"), "User-agent: *\nDisallow: /admin/\nDisallow: /api/\n");

async function files(directory) {
  const result = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const absolute = path.join(directory, entry.name);
    if (entry.isDirectory()) result.push(...await files(absolute));
    else { assert(entry.isFile(), "Unexpected non-file build artifact."); result.push(path.relative(TARGET, absolute).replaceAll("\\", "/")); }
  }
  return result;
}
const artifacts = await files(TARGET);
assert(artifacts.every((filename) => ["index.html", "styles.css", "app.js", "favicon.svg", "config.js", "data/playgrounds.js", "data/catalog.json", "robots.txt", "admin/index.html", "admin/admin.js", "admin/admin.css", "admin/photo-upload.js"].includes(filename) || /^photos\/[a-f0-9]{64}\.(jpg|png|webp)$/.test(filename)), "Unexpected public build artifact.");
console.log(JSON.stringify({ build: ".generated/site", publicRecords: catalog.playgrounds.length, photoFiles: photoNames.size, adminAssets: adminCount, files: artifacts.length, privacyChecks: "passed" }));
