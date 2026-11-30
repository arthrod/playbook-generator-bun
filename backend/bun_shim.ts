import { Database, type SQLQueryBindings } from "bun:sqlite";
import OpenAI from "openai";
import * as hono from "hono";
import { join, extname } from "node:path";
import { readFile as fsReadFile } from "node:fs/promises";

const ROOT_DIR = join(import.meta.dir, "..");

// Shim Deno.env for Val Town / Deno code running under Bun
const g = globalThis as Record<string, unknown>;
if (!g.Deno) {
  g.Deno = {
    env: {
      get: (key: string) => process.env[key],
      set: (key: string, val: string) => {
        process.env[key] = val;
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

function getDb(): Database {
  const targetPath = process.env.PLAYBOOK_DB_PATH || join(ROOT_DIR, "playbook.sqlite");
  if (!db || currentDbPath !== targetPath) {
    if (db) {
      try {
        db.close();
      } catch {
        // ignore close errors on stale handle
      }
    }
    db = new Database(targetPath, { create: true });
    db.exec("PRAGMA journal_mode = WAL;");
    db.exec("PRAGMA busy_timeout = 5000;");
    currentDbPath = targetPath;
  }
  return db;
}

const sqliteShim = {
  async execute(
    sqlOrQuery: SqliteQueryInput,
    maybeArgs: unknown[] = [],
  ): Promise<SqliteExecuteResult> {
    const sql = typeof sqlOrQuery === "string" ? sqlOrQuery : sqlOrQuery.sql;
    const rawArgs =
      typeof sqlOrQuery === "string" ? maybeArgs : (sqlOrQuery.args ?? []);
    const bindings = rawArgs as SQLQueryBindings[];

    const trimmed = sql.trim().toUpperCase();
    const isRead =
      trimmed.startsWith("SELECT") ||
      trimmed.startsWith("PRAGMA") ||
      trimmed.startsWith("WITH") ||
      /\bRETURNING\b/.test(trimmed);

    const activeDb = getDb();
    if (isRead) {
      const stmt = activeDb.query(sql);
      const objects = stmt.all(...bindings) as Record<string, unknown>[];
      const columns =
        objects.length > 0
          ? Object.keys(objects[0])
          : Array.isArray(stmt.columnNames)
            ? stmt.columnNames
            : [];
      return {
        rows: objects.map((r) => columns.map((c) => r[c])),
        columns,
        rowsAffected: 0,
      };
    } else {
      const stmt = activeDb.query(sql);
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

const utilsShim = {
  async readFile(reqPath: string, _baseUrl?: string): Promise<string> {
    const clean = reqPath.replace(/^\/+/, "");
    return await fsReadFile(join(ROOT_DIR, clean), "utf-8");
  },
  async serveFile(reqPath: string, _baseUrl?: string): Promise<Response> {
    const clean = reqPath.replace(/^\/+/, "");
    const fullPath = join(ROOT_DIR, clean);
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
