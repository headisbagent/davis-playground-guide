import { DatabaseSync } from 'node:sqlite';
import { readFileSync, readdirSync } from 'node:fs';

// Execute the production schema and SQL against real SQLite. D1's batch contract
// is atomic; this adapter models that contract rather than matching SQL strings.
export function sqliteD1() {
  const db = new DatabaseSync(':memory:');
  const migrations = new URL('../../migrations/', import.meta.url);
  for (const name of readdirSync(migrations).filter((name) => /^\d+.*\.sql$/u.test(name)).sort()) {
    db.exec(readFileSync(new URL(name, migrations), 'utf8'));
  }
  function prepare(sql) {
    const statement = db.prepare(sql);
    let values = [];
    const result = {
      bind(...bindings) { values = bindings.map((value) => value instanceof ArrayBuffer ? new Uint8Array(value) : value); return result; },
      async first() { return statement.get(...values) ?? null; },
      async all() { return { results: statement.all(...values), success: true }; },
      async run() { return execute(); },
      execute,
    };
    function execute() {
      const results = statement.all(...values);
      return { results, success: true, meta: { changes: db.prepare('SELECT changes() AS count').get().count } };
    }
    return result;
  }
  return {
    prepare,
    async batch(statements) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const result = statements.map((statement) => statement.execute());
        db.exec('COMMIT');
        return result;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
    close() { db.close(); },
    raw: db,
  };
}
