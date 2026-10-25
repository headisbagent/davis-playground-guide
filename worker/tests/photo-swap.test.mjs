import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { sqliteD1 } from './sqlite-d1.mjs';

const sql = readFileSync(new URL('../../migrations/0003_correct_redwood_sycamore_photos.sql', import.meta.url), 'utf8');
const arrays = [...sql.matchAll(/json\('((?:[^']|'')*)'\)/gu)].map((match) => JSON.parse(match[1].replaceAll("''", "'")));
const [originalRedwood, originalSycamore] = arrays;
const [correctedRedwood, correctedSycamore] = [...sql.matchAll(/(?:THEN|ELSE) '((?:[^']|'')*)'/gu)]
  .map((match) => JSON.parse(match[1].replaceAll("''", "'")));
const snapshot = JSON.parse(readFileSync(new URL('../../public-data/catalog.json', import.meta.url), 'utf8'));
const ids = ['redwood-park-playground', 'sycamore-park-playground'];

function fixture(t) {
  const DB = sqliteD1();
  t.after(() => DB.close());
  for (const [index, id] of ids.entries()) {
    const record = structuredClone(snapshot.playgrounds.find((pg) => pg.id === id));
    record.photos = index ? originalSycamore : originalRedwood;
    record.privateNotes = 'Synthetic private fixture must remain untouched';
    DB.raw.prepare("INSERT INTO playgrounds (id,record_json,version,status,updated_at) VALUES (?,?,1,'active',?)")
      .run(id, JSON.stringify(record), '2026-10-24T00:00:00Z');
  }
  DB.raw.prepare("INSERT INTO playgrounds (id,record_json,version,status,updated_at) VALUES ('unrelated','{}',3,'active','unchanged')").run();
  DB.raw.prepare(`INSERT INTO community_reviews (id,playground_id,overall,comment,created_at,consented_at)
    VALUES ('existing-review',?,5,'Existing review fixture','2026-10-24','2026-10-24')`).run(ids[0]);
  const rows = () => DB.raw.prepare('SELECT * FROM playgrounds ORDER BY id').all();
  return { DB, rows };
}

test('photo correction swaps both complete galleries and cover order without changing profile details or reviews', (t) => {
  const { DB, rows } = fixture(t);
  const before = rows();
  const reviews = DB.raw.prepare('SELECT * FROM community_reviews').all();
  DB.raw.exec(sql);
  assert.equal(DB.raw.prepare('SELECT changes() AS count').get().count, 2);
  for (const [index, id] of ids.entries()) {
    const previous = before.find((row) => row.id === id);
    const current = rows().find((row) => row.id === id);
    const expected = JSON.parse(previous.record_json);
    expected.photos = index ? correctedSycamore : correctedRedwood;
    assert.deepEqual(JSON.parse(current.record_json), expected);
    assert.equal(current.version, previous.version + 1);
    assert.notEqual(current.updated_at, previous.updated_at);
    assert.deepEqual(snapshot.playgrounds.find((pg) => pg.id === id).photos, expected.photos);
  }
  assert.deepEqual(rows().find((row) => row.id === 'unrelated'), before.find((row) => row.id === 'unrelated'));
  assert.deepEqual(DB.raw.prepare('SELECT * FROM community_reviews').all(), reviews);
  const after = rows();
  DB.raw.exec(sql);
  assert.equal(DB.raw.prepare('SELECT changes() AS count').get().count, 0);
  assert.deepEqual(rows(), after, 'Repeating the migration must not swap the galleries back.');
});

for (const scenario of ['version changed', 'photos changed', 'location archived']) {
  test(`photo correction leaves both galleries untouched when ${scenario}`, (t) => {
    const { DB, rows } = fixture(t);
    if (scenario === 'version changed') DB.raw.prepare('UPDATE playgrounds SET version=2 WHERE id=?').run(ids[0]);
    if (scenario === 'photos changed') DB.raw.prepare("UPDATE playgrounds SET record_json=json_set(record_json,'$.photos',json('[]')) WHERE id=?").run(ids[1]);
    if (scenario === 'location archived') DB.raw.prepare("UPDATE playgrounds SET status='archived' WHERE id=?").run(ids[1]);
    const before = rows();
    DB.raw.exec(sql);
    assert.equal(DB.raw.prepare('SELECT changes() AS count').get().count, 0);
    assert.deepEqual(rows(), before);
  });
}
