import { Database } from "bun:sqlite";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "../..");

type Row = Record<string, unknown>;

class FakeStatement {
  constructor(
    private readonly db: Database,
    private readonly sql: string,
    private readonly params: unknown[] = [],
  ) {}

  bind(...params: unknown[]): FakeStatement {
    return new FakeStatement(this.db, this.sql, params);
  }

  async first<T = Row>(column?: string): Promise<T | null> {
    const row = this.db.query(this.sql).get(...this.params as never[]) as Row | null;
    if (!row) return null;
    if (column) return (row[column] as T) ?? null;
    return row as T;
  }

  async all<T = Row>(): Promise<{ results: T[]; success: true }> {
    const results = this.db.query(this.sql).all(...this.params as never[]) as T[];
    return { results, success: true };
  }

  async run(): Promise<{ success: true; meta: { last_row_id: number; changes: number } }> {
    const result = this.db.query(this.sql).run(...this.params as never[]);
    return {
      success: true,
      meta: { last_row_id: Number(result.lastInsertRowid), changes: result.changes },
    };
  }

  async raw<T = unknown[]>(): Promise<T[]> {
    return this.db.query(this.sql).values(...this.params as never[]) as T[];
  }
}

export interface FakeD1 {
  db: Database;
  prepare(sql: string): FakeStatement;
  batch(statements: FakeStatement[]): Promise<unknown[]>;
  exec(sql: string): Promise<{ count: number; duration: number }>;
  dump(): Promise<ArrayBuffer>;
}

export function createFakeD1(opts: { sessionLogs?: boolean } = { sessionLogs: true }): FakeD1 {
  const db = new Database(":memory:");
  db.exec(readFileSync(join(ROOT, "migrations/0000_playbooks.sql"), "utf8"));
  if (opts.sessionLogs !== false) {
    db.exec(readFileSync(join(ROOT, "migrations/0003_session_logs.sql"), "utf8"));
  }
  return {
    db,
    prepare(sql: string) {
      return new FakeStatement(db, sql);
    },
    async batch(statements: FakeStatement[]) {
      const out = [];
      for (const statement of statements) out.push(await statement.all());
      return out;
    },
    async exec(sql: string) {
      db.exec(sql);
      return { count: 1, duration: 0 };
    },
    async dump() {
      return new ArrayBuffer(0);
    },
  };
}
