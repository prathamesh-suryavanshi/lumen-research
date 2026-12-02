import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

const folder = process.env.DATA_DIR ?? 'data';
mkdirSync(folder, {recursive:true});
export const db = new DatabaseSync(join(folder,'research.sqlite'));
db.exec(`
  PRAGMA journal_mode=WAL;
  PRAGMA foreign_keys=ON;
  CREATE TABLE IF NOT EXISTS notebooks(
    id TEXT PRIMARY KEY, owner TEXT NOT NULL, title TEXT NOT NULL, created INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS sources(
    id TEXT PRIMARY KEY, notebook TEXT NOT NULL REFERENCES notebooks(id) ON DELETE CASCADE,
    title TEXT NOT NULL, kind TEXT NOT NULL, url TEXT, payload BLOB, status TEXT NOT NULL,
    error TEXT, created INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS chunks(
    id INTEGER PRIMARY KEY AUTOINCREMENT, source_id TEXT NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
    ord INTEGER NOT NULL, text TEXT NOT NULL, page INTEGER, seconds REAL, offset INTEGER, vector TEXT NOT NULL, space TEXT);
  CREATE INDEX IF NOT EXISTS notebook_owner ON notebooks(owner);
  CREATE INDEX IF NOT EXISTS source_notebook ON sources(notebook);
  CREATE INDEX IF NOT EXISTS chunk_source ON chunks(source_id,ord);
  CREATE TABLE IF NOT EXISTS visitors(id TEXT PRIMARY KEY);
  UPDATE sources SET status='failed', error='Indexing was interrupted. Choose Re-index to try again.' WHERE status='indexing';
`);
export const get = (sql,...args) => db.prepare(sql).get(...args);
export const all = (sql,...args) => db.prepare(sql).all(...args);
export const run = (sql,...args) => db.prepare(sql).run(...args);

export function transaction(callback) {
  db.exec('BEGIN');
  try {
    const result = callback();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
