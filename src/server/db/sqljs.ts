import type { Database, SqlJsStatic, SqlValue as SqlJsValue } from 'sql.js';
import { makeTx, type Db, type SqlValue } from './types.ts';

/** SQLite as WebAssembly. Used in the browser demo and in tests. */
/** `onWrite` is called after any statement that changed rows, so a host can save the database. */
export function openSqlJs(SQL: SqlJsStatic, bytes?: Uint8Array, onWrite?: () => void): Db {
  const raw: Database = new SQL.Database(bytes);
  raw.run('PRAGMA foreign_keys = ON');
  const exec = (sql: string) => void raw.run(sql);
  const norm = (p: SqlValue[]) => p as SqlJsValue[];

  const all = <T>(sql: string, ...params: SqlValue[]): T[] => {
    const st = raw.prepare(sql);
    try {
      st.bind(norm(params));
      const rows: T[] = [];
      while (st.step()) rows.push(st.getAsObject() as T);
      return rows;
    } finally {
      st.free();
    }
  };

  return {
    exec,
    all,
    one: <T>(sql: string, ...params: SqlValue[]) => all<T>(sql, ...params)[0],
    run(sql, ...params) {
      const st = raw.prepare(sql);
      try {
        st.bind(norm(params));
        st.step();
      } finally {
        st.free();
      }
      const changes = raw.getRowsModified();
      if (changes > 0) onWrite?.();
      const last = raw.exec('SELECT last_insert_rowid()')[0]?.values[0]?.[0];
      return { changes, lastId: Number(last ?? 0) };
    },
    tx: makeTx(exec),
    export: () => raw.export(),
    close: () => raw.close(),
  };
}
