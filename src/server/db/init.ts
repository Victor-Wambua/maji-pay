import { bytesToHex } from '@noble/hashes/utils.js';
import { randomBytes } from '../crypto.ts';
import { SCHEMA, SCHEMA_VERSION } from './schema.ts';
import type { Db } from './types.ts';

/** Creates the schema on an empty database. Returns false when the database already has one. */
export function ensureSchema(db: Db): boolean {
  const has = db.one<{ n: number }>(`SELECT COUNT(*) AS n FROM sqlite_master WHERE name = 'settings'`);
  if (has && has.n > 0) return false;
  db.tx(() => {
    db.exec(SCHEMA);
    db.run('INSERT INTO settings (key, value) VALUES (?, ?)', 'schema_version', String(SCHEMA_VERSION));
    // Keys the customer phone hash. In a real deployment this is a host secret; here it is generated per database.
    db.run('INSERT INTO settings (key, value) VALUES (?, ?)', 'phone_pepper', bytesToHex(randomBytes(16)));
  });
  return true;
}

/** The schema version stored in a database, or null when it has none. */
export function storedSchemaVersion(db: Db): number | null {
  try {
    const row = db.one<{ value: string }>(`SELECT value FROM settings WHERE key = 'schema_version'`);
    return row ? Number(row.value) : null;
  } catch {
    return null;
  }
}
