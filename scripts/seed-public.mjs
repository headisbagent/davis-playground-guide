import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const catalog = JSON.parse(await readFile(path.join(ROOT, "public-data/catalog.json"), "utf8"));
const quote = (value) => `'${String(value).replaceAll("'", "''")}'`;
assert(Array.isArray(catalog.playgrounds) && catalog.playgrounds.length > 0, "Export a public catalog first.");
const updatedAt = new Date(catalog.updatedAt).toISOString();
const lines = ["-- Generated public catalog only. Existing moderated records are never overwritten."];
for (const record of catalog.playgrounds) {
  assert.equal(record.version, 1);
  const json = JSON.stringify(record);
  assert(!/"(?:privateNotes|reviews|favorites|removalNotes|removedAt|isCustom|autoAlt|legacyIds)"\s*:/.test(json), "Private field in public seed.");
  lines.push(`INSERT INTO playgrounds (id, record_json, version, status, updated_at) VALUES (${quote(record.id)}, ${quote(json)}, 1, 'active', ${quote(updatedAt)}) ON CONFLICT(id) DO NOTHING;`);
}
await mkdir(path.join(ROOT, ".generated"), { recursive: true });
await writeFile(path.join(ROOT, ".generated/seed.sql"), `${lines.join("\n")}\n`);
console.log(JSON.stringify({ seed: ".generated/seed.sql", records: catalog.playgrounds.length, existingRecords: "preserved", privacyChecks: "passed" }));
