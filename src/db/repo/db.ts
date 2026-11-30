import { Database } from "bun:sqlite";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const REPO_ROOT = join(import.meta.dir, "..", "..", "..");
const SCHEMA_PATH = join(import.meta.dir, "..", "processing_schema.sql");

let cachedSchemaSql: string | null = null;

function loadSchemaSql(): string {
  if (cachedSchemaSql === null) {
    cachedSchemaSql = readFileSync(SCHEMA_PATH, "utf8");
  }
  return cachedSchemaSql;
}

/**
 * Resolves the default SQLite database path, respecting `PLAYBOOK_DB_PATH`
 * so processing tables coexist with `playbooks_v2` in the same DB file.
 */
export function getDefaultDbPath(): string {
  return process.env.PLAYBOOK_DB_PATH || join(REPO_ROOT, "playbook.sqlite");
}

/**
 * Applies required SQLite PRAGMAs (WAL, foreign_keys, busy_timeout) and
 * executes `src/db/processing_schema.sql` idempotently.
 */
export function initProcessingSchema(db: Database): Database {
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec("PRAGMA busy_timeout = 5000;");
  db.exec(loadSchemaSql());
  return db;
}

/**
 * Opens (or initializes an existing) SQLite database with the processing schema.
 * Accepts `":memory:"`, a file path, an existing `Database` instance, or
 * `undefined` (defaults to `getDefaultDbPath()`).
 */
export function openProcessingDb(dbOrPath?: string | Database): Database {
  if (dbOrPath instanceof Database) {
    return initProcessingSchema(dbOrPath);
  }
  const target = dbOrPath ?? getDefaultDbPath();
  const db =
    target === ":memory:"
      ? new Database(":memory:")
      : new Database(target, { create: true });
  return initProcessingSchema(db);
}
