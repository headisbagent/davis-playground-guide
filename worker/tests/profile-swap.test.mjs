import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { sqliteD1 } from './sqlite-d1.mjs';
import { createWorker } from '../index.js';

const sql = readFileSync(new URL('../../migrations/0004_correct_redwood_sycamore_profiles.sql', import.meta.url), 'utf8');
const values = [...sql.matchAll(/json\('((?:[^']|'')*)'\)/gu)].map((match) => JSON.parse(match[1].replaceAll("''", "'")));
const originals = [values[0], values[3]];
const photos = [values[1], values[4]];
const corrected = [values[2], values[5]];
const ids = ['redwood-park-playground', 'sycamore-park-playground'];
const snapshot = JSON.parse(readFileSync(new URL('../../public-data/catalog.json', import.meta.url), 'utf8'));

function fixture(t) {
  const DB = sqliteD1();
  t.after(() => DB.close());
  for (const [index, id] of ids.entries()) {
    const record = { ...structuredClone(snapshot.playgrounds.find((pg) => pg.id === id)), ...originals[index] };
    record.photos = photos[index];
    record.privateNotes = 'Synthetic private fixture stays with its original location';
    DB.raw.prepare("INSERT INTO playgrounds (id,record_json,version,status,updated_at) VALUES (?,?,2,'active','before-correction')")
      .run(id, JSON.stringify(record));
    DB.raw.prepare(`INSERT INTO community_reviews (id,playground_id,overall,comment,created_at,consented_at)
      VALUES (?,?,?,'Existing visitor review','2026-10-25','2026-10-25')`).run(`review-${index}`, id, index + 3);
  }
  DB.raw.prepare("INSERT INTO playgrounds (id,record_json,version,status,updated_at) VALUES ('unrelated','{}',4,'active','unchanged')").run();
  const rows = () => DB.raw.prepare('SELECT * FROM playgrounds ORDER BY id').all();
  return { DB, rows };
}

test('profile correction exchanges all observations and Maps links but preserves corrected photos, identity and reviews', (t) => {
  const { DB, rows } = fixture(t);
  const before = rows();
  const reviews = DB.raw.prepare('SELECT * FROM community_reviews ORDER BY id').all();
  DB.raw.exec(sql);
  assert.equal(DB.raw.prepare('SELECT changes() AS count').get().count, 2);
  for (const [index, id] of ids.entries()) {
    const previous = before.find((row) => row.id === id);
    const current = rows().find((row) => row.id === id);
    const expected = { ...JSON.parse(previous.record_json), ...corrected[index] };
    assert.deepEqual(JSON.parse(current.record_json), expected);
    assert.deepEqual(expected.photos, photos[index]);
    assert.equal(current.version, 3);
    assert.notEqual(current.updated_at, previous.updated_at);
    for (const field of Object.keys(corrected[index])) {
      assert.deepEqual(snapshot.playgrounds.find((pg) => pg.id === id)[field], corrected[index][field]);
    }
  }
  assert.deepEqual(rows().find((row) => row.id === 'unrelated'), before.find((row) => row.id === 'unrelated'));
  assert.deepEqual(DB.raw.prepare('SELECT * FROM community_reviews ORDER BY id').all(), reviews);
  const after = rows();
  DB.raw.exec(sql);
  assert.equal(DB.raw.prepare('SELECT changes() AS count').get().count, 0);
  assert.deepEqual(rows(), after, 'Reapplying must not swap the observations back.');
});

for (const scenario of ['version changed', 'photos changed', 'observations changed', 'archived', 'missing']) {
  test(`profile correction fails closed for both locations when one is ${scenario}`, (t) => {
    const { DB, rows } = fixture(t);
    if (scenario === 'version changed') DB.raw.prepare('UPDATE playgrounds SET version=3 WHERE id=?').run(ids[0]);
    if (scenario === 'photos changed') DB.raw.prepare("UPDATE playgrounds SET record_json=json_set(record_json,'$.photos',json('[]')) WHERE id=?").run(ids[1]);
    if (scenario === 'observations changed') DB.raw.prepare("UPDATE playgrounds SET record_json=json_set(record_json,'$.equipment.slides',99) WHERE id=?").run(ids[0]);
    if (scenario === 'archived') DB.raw.prepare("UPDATE playgrounds SET status='archived' WHERE id=?").run(ids[1]);
    if (scenario === 'missing') {
      DB.raw.prepare('DELETE FROM community_reviews WHERE playground_id=?').run(ids[1]);
      DB.raw.prepare('DELETE FROM playgrounds WHERE id=?').run(ids[1]);
    }
    const before = rows();
    DB.raw.exec(sql);
    assert.equal(DB.raw.prepare('SELECT changes() AS count').get().count, 0);
    assert.deepEqual(rows(), before);
  });
}

test('profile correction rolls back both locations if a write fails', (t) => {
  const { DB, rows } = fixture(t);
  const before = rows();
  DB.raw.exec(`CREATE TRIGGER fixture_profile_failure BEFORE UPDATE ON playgrounds
    WHEN NEW.id='sycamore-park-playground' BEGIN SELECT RAISE(ABORT, 'Fixture write failure'); END`);
  assert.throws(() => DB.raw.exec(sql), /Fixture write failure/);
  assert.deepEqual(rows(), before);
});

test('profile correction prevents older pending suggestions from overwriting corrected observations', async (t) => {
  const { DB } = fixture(t);
  const submissionId = '11111111-1111-4111-8111-111111111111';
  DB.raw.prepare(`INSERT INTO submissions (id,kind,target_id,base_version,changes_json,status,created_at)
    VALUES (?,'edit',?,2,'{"equipment":{"slides":9}}','pending','2026-10-25')`).run(submissionId, ids[0]);
  DB.raw.exec(sql);
  const worker = createWorker({ authenticate: async () => ({ email: 'fixture@example.org' }) });
  const response = await worker.fetch(new Request(`https://davisplaygrounds.org/api/admin/submissions/${submissionId}/approve`, {
    method: 'POST', headers: { Origin: 'https://davisplaygrounds.org', 'Content-Type': 'application/json' }, body: '{}',
  }), { DB });
  assert.equal(response.status, 409);
  assert.equal(DB.raw.prepare('SELECT status FROM submissions WHERE id=?').get(submissionId).status, 'pending');
});
