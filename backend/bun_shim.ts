import { Database, type SQLQueryBindings } from "bun:sqlite";
import OpenAI from "openai";
import * as hono from "hono";
import { join, extname, resolve, sep } from "node:path";
import { readFile as fsReadFile } from "node:fs/promises";

const ROOT_DIR = resolve(import.meta.dir, "..");

// Shim Deno.env for Val Town / Deno code running under Bun.
// Every method reads or writes process.env directly, so values set through
// either API are visible to the other.
const g = globalThis as Record<string, unknown>;
if (!g.Deno) {
  g.Deno = {
    env: {
      /** Returns the variable's value, or undefined when it is unset. */
      get: (key: string) => process.env[key],
      /** Sets the variable for the rest of the process. */
      set: (key: string, val: string) => {
        process.env[key] = val;
      },
      /** Unsets the variable. Deleting an unset variable is a no-op. */
      delete: (key: string) => {
        delete process.env[key];
      },
      /** Returns a snapshot copy of every set variable. */
      toObject: (): Record<string, string> => {
        const out: Record<string, string> = {};
        for (const [k, v] of Object.entries(process.env)) {
          if (v !== undefined) out[k] = v;
        }
        return out;
      },
    },
  };
}

export interface SqliteExecuteResult {
  rows: unknown[][];
  columns: string[];
  rowsAffected: number;
  lastInsertRowid?: number | bigint;
}

export type SqliteQueryInput = string | { sql: string; args?: unknown[] };

// Lazy SQLite connection backed by bun:sqlite (respects PLAYBOOK_DB_PATH changes)
let db: Database | null = null;
let currentDbPath: string | null = null;

/**
 * Returns the cached connection for the current PLAYBOOK_DB_PATH (default
 * `playbook.sqlite` at the repo root), reopening it when the path changes.
 * The connection uses WAL and a 5 s busy timeout. If opening throws, nothing
 * stays cached, so the next call retries.
 */
function getDb(): Database {
  const targetPath = process.env.PLAYBOOK_DB_PATH || join(ROOT_DIR, "playbook.sqlite");
  if (!db || currentDbPath !== targetPath) {
    const stale = db;
    // Forget the old handle before opening the new one, so a failed open
    // leaves nothing cached and the next call retries from scratch.
    db = null;
    currentDbPath = null;
    if (stale) {
      try {
        stale.close();
      } catch {
        // ignore close errors on stale handle
      }
    }
    const opened = new Database(targetPath, { create: true });
    opened.exec("PRAGMA journal_mode = WAL;");
    opened.exec("PRAGMA busy_timeout = 5000;");
    db = opened;
    currentDbPath = targetPath;
  }
  return db;
}

const sqliteShim = {
  /**
   * Val Town `sqlite.execute` over bun:sqlite.
   *
   * Accepts `execute(sql)`, `execute(sql, args)` or `execute({ sql, args })`;
   * args bind positionally. Statements with result columns (SELECT, PRAGMA,
   * WITH, or any write with RETURNING) return their rows, and `rowsAffected`
   * is the `total_changes()` delta (0 for pure reads); they omit
   * `lastInsertRowid`. Other statements return empty rows and columns, with
   * `rowsAffected` and `lastInsertRowid` from Bun's `run()` result. SQLite
   * errors propagate unchanged.
   */
  async execute(
    sqlOrQuery: SqliteQueryInput,
    maybeArgs: unknown[] = [],
  ): Promise<SqliteExecuteResult> {
    const sql = typeof sqlOrQuery === "string" ? sqlOrQuery : sqlOrQuery.sql;
    const rawArgs =
      typeof sqlOrQuery === "string" ? maybeArgs : (sqlOrQuery.args ?? []);
    const bindings = rawArgs as SQLQueryBindings[];

    const activeDb = getDb();
    const stmt = activeDb.query(sql);
    // A prepared statement knows its result columns before it runs, so this
    // routes comments, EXPLAIN, VALUES and RETURNING correctly without
    // sniffing keywords (which a string literal could fool).
    if (stmt.columnNames.length > 0) {
      const columns = [...stmt.columnNames];
      const totalChanges = activeDb.query<{ n: number }, []>("SELECT total_changes() AS n");
      const before = totalChanges.get()?.n ?? 0;
      const rawRows = stmt.values(...bindings) as unknown[][];
      const after = totalChanges.get()?.n ?? 0;
      return {
        rows: rawRows,
        columns,
        rowsAffected: after - before,
      };
    } else {
      const res = stmt.run(...bindings);
      return {
        rows: [],
        columns: [],
        rowsAffected: res.changes,
        lastInsertRowid: res.lastInsertRowid,
      };
    }
  },
};

// Val Town utils shim (readFile + serveFile with on-the-fly TS/TSX transpilation)
const transpiler = new Bun.Transpiler({
  loader: "tsx",
  target: "browser",
  tsconfig: JSON.stringify({
    compilerOptions: {
      jsx: "react",
      jsxFactory: "h",
      jsxFragmentFactory: "Fragment",
    },
  }),
});

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".ts": "application/javascript; charset=utf-8",
  ".tsx": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

/**
 * Resolves a root-anchored request path (for example `/frontend/index.html`)
 * against the repository root. Returns null when `..` segments would leave it.
 */
function resolveInsideRoot(reqPath: string): string | null {
  const full = resolve(ROOT_DIR, reqPath.replace(/^\/+/, ""));
  return full === ROOT_DIR || full.startsWith(ROOT_DIR + sep) ? full : null;
}

const utilsShim = {
  /**
   * Val Town `readFile`: reads a UTF-8 file. `reqPath` is resolved from the
   * repository root (leading slashes ignored); `baseUrl` is accepted for API
   * compatibility and unused. Throws when the path leaves the root or the
   * file cannot be read.
   */
  async readFile(reqPath: string, _baseUrl?: string): Promise<string> {
    const fullPath = resolveInsideRoot(reqPath);
    if (!fullPath) {
      throw new Error(`readFile: ${reqPath} resolves outside the project root`);
    }
    return await fsReadFile(fullPath, "utf-8");
  },
  /**
   * Val Town `serveFile`: returns a Response for a file under the repository
   * root, transpiling `.ts`/`.tsx` to browser JS. `baseUrl` is accepted for API
   * compatibility and unused: paths always resolve from the repo root. Paths
   * that leave the root or do not exist give 404; a transpile or read failure
   * gives 500 and is logged.
   */
  async serveFile(reqPath: string, _baseUrl?: string): Promise<Response> {
    const clean = reqPath.replace(/^\/+/, "");
    const fullPath = resolveInsideRoot(reqPath);
    if (!fullPath) {
      return new Response("Not Found", { status: 404 });
    }
    const ext = extname(fullPath).toLowerCase();
    const contentType = MIME_TYPES[ext] || "application/octet-stream";

    try {
      if (ext === ".ts" || ext === ".tsx") {
        const src = await fsReadFile(fullPath, "utf-8");
        const js = transpiler.transformSync(src, ext === ".ts" ? "ts" : "tsx");
        return new Response(js, {
          headers: { "content-type": contentType },
        });
      }
      const file = Bun.file(fullPath);
      if (!(await file.exists())) {
        return new Response("Not Found", { status: 404 });
      }
      return new Response(file, {
        headers: { "content-type": contentType },
      });
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") {
        return new Response("Not Found", { status: 404 });
      }
      console.error(`Failed to serve ${clean}:`, error);
      return new Response("Internal Server Error", { status: 500 });
    }
  },
};

// Register Bun.plugin to intercept Val Town / Deno imports
Bun.plugin({
  name: "valtown-bun-shim",
  setup(build) {
    build.module("npm:hono", () => ({
      exports: hono,
      loader: "object",
    }));
    build.module("https://esm.town/v/std/sqlite/main.ts", () => ({
      exports: { sqlite: sqliteShim },
      loader: "object",
    }));
    build.module("https://esm.town/v/std/openai", () => ({
      exports: { OpenAI },
      loader: "object",
    }));
    build.module("https://esm.town/v/std/utils/index.ts", () => ({
      exports: utilsShim,
      loader: "object",
    }));
  },
});
