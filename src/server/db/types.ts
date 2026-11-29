export type SqlValue = string | number | null | Uint8Array;

/**
 * The whole storage surface the server needs. Two drivers implement it (node:sqlite and sql.js); both are SQLite,
 * so schema, triggers and transactions behave the same. A D1 driver would be a third small file.
 */
export interface Db {
  exec(sql: string): void;
  all<T>(sql: string, ...params: SqlValue[]): T[];
  one<T>(sql: string, ...params: SqlValue[]): T | undefined;
  run(sql: string, ...params: SqlValue[]): { changes: number; lastId: number };
  /**
   * Runs `fn` in one write transaction (BEGIN IMMEDIATE: the write lock is taken up front, so a read-then-write
   * sequence inside cannot interleave with another writer). Nested calls join the outer one. A throw rolls back
   * everything. `fn` must be synchronous: awaiting inside a transaction would hold the lock across other work.
   */
  tx<T>(fn: () => T): T;
  /** The database file as bytes (sql.js only); used by the browser to persist to IndexedDB. */
  export(): Uint8Array;
  close(): void;
}

/** Shared transaction bookkeeping for drivers. */
export function makeTx(exec: (sql: string) => void): <T>(fn: () => T) => T {
  let depth = 0;
  return <T>(fn: () => T): T => {
    if (depth > 0) return fn();
    exec('BEGIN IMMEDIATE');
    depth = 1;
    try {
      const result = fn();
      exec('COMMIT');
      return result;
    } catch (err) {
      exec('ROLLBACK');
      throw err;
    } finally {
      depth = 0;
    }
  };
}
