import { Database } from "bun:sqlite";
import OpenAI from "openai";
import * as hono from "hono";
import { join, extname } from "node:path";
import { readFile as fsReadFile } from "node:fs/promises";

const ROOT_DIR = join(import.meta.dir, "..");

// Shim Deno.env for Val Town / Deno code running under Bun
if (!(globalThis as any).Deno) {
  (globalThis as any).Deno = {
    env: {
      get: (key: string) => process.env[key],
      set: (key: string, val: string) => {
        process.env[key] = val;
      },
    },
  };
}

// SQLite shim backed by bun:sqlite
const dbPath = process.env.PLAYBOOK_DB_PATH || join(ROOT_DIR, "playbook.sqlite");
const db = new Database(dbPath, { create: true });

const sqliteShim = {
  async execute(sql: string, args: any[] = []) {
    const trimmed = sql.trim().toUpperCase();
    if (trimmed.startsWith("SELECT") || trimmed.startsWith("PRAGMA") || trimmed.startsWith("WITH")) {
      const stmt = db.query(sql);
      const rows = stmt.all(...args) as Record<string, any>[];
      const columns = rows.length > 0 ? Object.keys(rows[0]) : [];
      return {
        rows: rows.map((r) => columns.map((c) => r[c])),
        columns,
        rowsAffected: 0,
      };
    } else {
      const stmt = db.query(sql);
      const res = stmt.run(...args);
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
        const js = transpiler.transformSync(src);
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
    } catch {
      return new Response("Not Found", { status: 404 });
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
