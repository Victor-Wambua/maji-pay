import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import initSqlJs from 'sql.js';
import { ensureSchema, storedSchemaVersion } from '../src/server/db/init.ts';
import { openNodeSqlite } from '../src/server/db/nodeSqlite.ts';
import { SCHEMA_VERSION } from '../src/server/db/schema.ts';
import { openSqlJs } from '../src/server/db/sqljs.ts';
import type { Db } from '../src/server/db/types.ts';

const SQL = await initSqlJs();
const drivers: [string, () => Db][] = [
  ['node:sqlite', () => openNodeSqlite()],
  ['sql.js (WebAssembly)', () => openSqlJs(SQL)],
];

for (const [name, open] of drivers) {
  describe(`the ${name} driver keeps the Db contract`, () => {
    test('run, all and one return plain objects, counts and the last id', () => {
      const db = open();
      db.exec('CREATE TABLE t (id INTEGER PRIMARY KEY, a TEXT, b INTEGER)');
      const r = db.run('INSERT INTO t (a, b) VALUES (?, ?)', 'x', 5);
      assert.deepEqual(r, { changes: 1, lastId: 1 });
      db.run('INSERT INTO t (a, b) VALUES (?, ?)', 'y', null);
      assert.deepEqual(db.all('SELECT a, b FROM t ORDER BY id'), [
        { a: 'x', b: 5 },
        { a: 'y', b: null },
      ]);
      assert.deepEqual(db.one('SELECT a FROM t WHERE id = ?', 2), { a: 'y' });
      assert.equal(db.one('SELECT a FROM t WHERE id = ?', 99), undefined);
      assert.equal(db.run('UPDATE t SET b = 1').changes, 2);
      db.close();
    });

    test('foreign keys are enforced', () => {
      const db = open();
      db.exec(
        'CREATE TABLE p (id INTEGER PRIMARY KEY); CREATE TABLE c (id INTEGER PRIMARY KEY, p INTEGER REFERENCES p(id))',
      );
      assert.throws(() => db.run('INSERT INTO c (p) VALUES (9)'), /FOREIGN KEY/);
      db.close();
    });

    test('transactions commit, roll back on a throw, and nested calls join the outer one', () => {
      const db = open();
      db.exec('CREATE TABLE t (n INTEGER)');
      db.tx(() => {
        db.run('INSERT INTO t VALUES (1)');
        db.tx(() => db.run('INSERT INTO t VALUES (2)'));
      });
      assert.equal(db.all('SELECT * FROM t').length, 2);
      assert.throws(
        () =>
          db.tx(() => {
            db.run('INSERT INTO t VALUES (3)');
            db.tx(() => {
              db.run('INSERT INTO t VALUES (4)');
              throw new Error('stop');
            });
          }),
        /stop/,
      );
      assert.equal(db.all('SELECT * FROM t').length, 2, 'the outer and inner inserts were both undone');
      assert.equal(
        db.tx(() => 7),
        7,
      );
      db.tx(() => db.run('INSERT INTO t VALUES (5)'));
      assert.equal(db.all('SELECT * FROM t').length, 3, 'a transaction can start again after a rollback');
      db.close();
    });

    test('the schema loads with its triggers, and loading it twice is a no-op', () => {
      const db = open();
      assert.equal(storedSchemaVersion(db), null);
      assert.equal(ensureSchema(db), true);
      assert.equal(ensureSchema(db), false);
      assert.equal(storedSchemaVersion(db), SCHEMA_VERSION);
      assert.ok(
        (db.one<{ n: number }>(`SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'trigger'`)?.n ?? 0) >
          25,
      );
      assert.equal(db.one<{ n: number }>('SELECT COUNT(*) AS n FROM accounts')?.n, 6);
      db.close();
    });
  });
}

describe('database bytes', () => {
  test('sql.js exports bytes that open as the same database; the Node driver says it has none', () => {
    const a = openSqlJs(SQL);
    ensureSchema(a);
    a.run(`INSERT INTO scheme (id, name) VALUES (1, 'Kept')`);
    const bytes = a.export();
    a.close();
    const b = openSqlJs(SQL, bytes);
    assert.equal(b.one<{ name: string }>('SELECT name FROM scheme')?.name, 'Kept');
    assert.equal(ensureSchema(b), false);
    b.close();
    const n = openNodeSqlite();
    assert.throws(() => n.export(), /no bytes to export/);
    n.close();
  });
});
