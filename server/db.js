import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
  password_hash TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'fan' CHECK (role IN ('fan','admin')));
CREATE TABLE IF NOT EXISTS balls (
  match_id TEXT NOT NULL, seq INTEGER NOT NULL, game INTEGER NOT NULL, innings INTEGER NOT NULL,
  data TEXT NOT NULL, PRIMARY KEY (match_id, seq));
CREATE TABLE IF NOT EXISTS predictions (
  user_id INTEGER NOT NULL REFERENCES users(id), match_id TEXT NOT NULL, game INTEGER NOT NULL,
  innings INTEGER NOT NULL, over INTEGER NOT NULL, bucket TEXT NOT NULL,
  points INTEGER, runs INTEGER,
  UNIQUE (user_id, match_id, game, innings, over));
CREATE TABLE IF NOT EXISTS chat (
  id INTEGER PRIMARY KEY, match_id TEXT NOT NULL, user_id INTEGER NOT NULL REFERENCES users(id),
  text TEXT NOT NULL, ts INTEGER NOT NULL);
`;

export function openDb(path) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;');
  db.exec(SCHEMA);
  return db;
}
