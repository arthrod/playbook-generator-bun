# M1 Explorer 1 Handoff — Infra (`package.json`, `tsconfig.json`, `.gitignore`), SQLite Shim Fix (F2) & OpenRouter Client (F1)

**Core Summary:** This blueprint covers the exact configuration and implementation specs for M1's infrastructure, `backend/bun_shim.ts` SQLite fix (F2), and OpenRouter SDK adaptation (`src/llm/client.ts` + `backend/llm.ts`, F1). Notably, `/home/antigravity/.env` already exists and contains `OPENROUTER_API_KEY` (while `<repo>/.env` does not exist yet), so `src/llm/client.ts` must fall back to parsing `<repo>/.env` and `homedir()/.env`.

---

## 1. `package.json`, `tsconfig.json`, `types/valtown-shims.d.ts`, and `.gitignore`

### 1.1 Existing `package.json` & Required Updates
**Current `package.json` (lines 1–9):**
```json
{
  "scripts": {
    "start": "bun run backend/server.bun.ts"
  },
  "dependencies": {
    "hono": "^4.13.23",
    "openai": "^7.65.0"
  }
}
```
Currently `node_modules/` only contains `hono` and `openai`, and `tsc` is not globally installed.

**Target `package.json` for M1:**
```json
{
  "scripts": {
    "start": "bun run backend/server.bun.ts",
    "typecheck": "bunx tsc --noEmit",
    "test": "bun test tests/"
  },
  "dependencies": {
    "@alexstep/doc-extract": "^0.2.1",
    "hono": "^4.13.23",
    "jubarte-wasm": "^0.20.0",
    "openai": "^7.65.0",
    "unpdf": "^2.2.3"
  },
  "devDependencies": {
    "@types/bun": "latest",
    "happy-dom": "^21.0.4",
    "typescript": "^5.8.0"
  }
}
```
- **Test runner caveat (`bunfig.toml`):** Legacy Deno test files (`shared/core_test.ts`, `shared/demo_playbook_test.ts`, `frontend/library_api_test.ts`, `frontend/strict_types_test.ts`) import `jsr:@std/assert@1` and call `Deno.test(...)`. Running bare `bun test` will discover and fail on those files unless tests are invoked via `bun test tests/` (or `[test]\nroot = "tests"` is added to `bunfig.toml`).

### 1.2 Existing `.gitignore` & Required Updates
**Current `.gitignore` (lines 1–7):**
```gitignore
.vt/
node_modules/
.env
.env.*
!.env.example
.DS_Store
```
**Recommended additions** (to keep runtime SQLite files out of git status — note `playbook.sqlite` is currently untracked):
```gitignore
*.sqlite
*.sqlite-wal
*.sqlite-shm
```

### 1.3 `tsconfig.json` & Ambient Val Town Declarations (`types/valtown-shims.d.ts`)
Existing non-npm imports in the repo:
- `backend/`:
  - `npm:hono` (`backend/index.http.tsx:1`, `backend/auth.ts:4`, `backend/ratelimit.ts:8`)
  - `https://esm.town/v/std/sqlite/main.ts` (`backend/db.ts:1`)
  - `https://esm.town/v/std/utils/index.ts` (`backend/index.http.tsx:2`)
  - `https://esm.town/v/std/openai` (`backend/llm.ts:1` — replaced in M1 by `../src/llm/client.ts`)
  - Global `Deno.env.get(...)` (`backend/index.http.tsx:35, 233`)
- `frontend/`:
  - `/** @jsxImportSource https://esm.sh/react@18.2.0 */` and URL imports (`https://esm.sh/react@18.2.0?...`, `https://esm.sh/react-dom@18.2.0/client?...`, `https://esm.sh/docx@9.5.1?bundle`)
- `shared/*_test.ts`, `frontend/*_test.ts`:
  - `jsr:@std/assert@1` and `Deno.test`
- All non-test `shared/*.ts` files are pure TS using `.ts` relative extensions.

**Target `tsconfig.json`:**
```json
{
  "compilerOptions": {
    "target": "ESNext",
    "module": "Preserve",
    "moduleResolution": "bundler",
    "allowImportingTsExtensions": true,
    "resolveJsonModule": true,
    "isolatedModules": true,
    "noEmit": true,
    "strict": true,
    "skipLibCheck": true,
    "esModuleInterop": true,
    "jsx": "react-jsx"
  },
  "include": [
    "src/**/*.ts",
    "playbooks/**/*.ts",
    "shared/**/*.ts",
    "backend/**/*.ts",
    "backend/**/*.tsx",
    "scripts/**/*.ts",
    "tests/**/*.ts",
    "types/**/*.d.ts"
  ],
  "exclude": [
    "node_modules",
    "frontend",
    "shared/*_test.ts",
    "frontend/*_test.ts"
  ]
}
```
- `allowImportingTsExtensions: true` is mandatory because existing code imports `./types.ts`, `./index.http.tsx`, etc.
- `resolveJsonModule: true` enables typed imports of `playbooks/*.json` and `fixtures/expected-ops.json`.
- Excluding `frontend` and `*_test.ts` avoids `tsc` failing on browser `https://esm.sh/...` URLs and legacy `jsr:@std/assert@1` Deno tests while strictly checking `src/`, `playbooks/`, `shared/`, `backend/`, `scripts/`, and `tests/`.

**Target `types/valtown-shims.d.ts`:**
```ts
declare module "npm:hono" {
  export * from "hono";
}

declare module "https://esm.town/v/std/sqlite/main.ts" {
  export interface SqliteExecuteResult {
    rows: unknown[][];
    columns: string[];
    rowsAffected: number;
    lastInsertRowid?: number | bigint;
  }

  export type SqliteQueryInput = string | { sql: string; args?: unknown[] };

  export const sqlite: {
    execute(sql: string, args?: unknown[]): Promise<SqliteExecuteResult>;
    execute(query: { sql: string; args?: unknown[] }): Promise<SqliteExecuteResult>;
    execute(sqlOrQuery: SqliteQueryInput, args?: unknown[]): Promise<SqliteExecuteResult>;
  };
}

declare module "https://esm.town/v/std/utils/index.ts" {
  export function readFile(reqPath: string, baseUrl?: string): Promise<string>;
  export function serveFile(reqPath: string, baseUrl?: string): Promise<Response>;
}

declare module "https://esm.town/v/std/openai" {
  export { OpenAI } from "openai";
}

declare namespace Deno {
  namespace env {
    function get(key: string): string | undefined;
    function set(key: string, value: string): void;
  }
}
```
- **Typecheck watch-out:** Verify `bunx tsc --noEmit` after updating `backend/llm.ts` — `ELICIT_BRIEF_SCHEMA`, `EXTRACT_SCHEMA`, and `COUNTER_SCHEMA` in `shared/catalog.ts` and `shared/counter.ts` have shape `{ name: string, strict: true, schema: { ... } }` which matches OpenAI SDK `ResponseFormatJSONSchema.JSONSchema`, and `backend/bun_shim.ts` should replace `(globalThis as any)` with `(globalThis as Record<string, unknown>)` if strictness is desired (though `strict: true` permits explicit `any`).

---

## 2. `backend/bun_shim.ts` SQLite Fix (F2)

### 2.1 Exact Bug
In `backend/bun_shim.ts:25-48`:
```ts
const sqliteShim = {
  async execute(sql: string, args: any[] = []) {
    const trimmed = sql.trim().toUpperCase();
    ...
```
In `backend/db.ts`:
- Line 13 calls `sqlite.execute("CREATE TABLE IF NOT EXISTS ...")` (string form).
- Lines 50–53, 56–74, 140–143, 149–152, and 165–169 call `sqlite.execute({ sql: "...", args: [...] })` (object form).
- `backend/seed.ts` calls `listFamilyVersions`, `savePlaybook`, and `getPlaybook` from `backend/db.ts`, all of which use the object form.
- Under Bun, any call to `savePlaybook`, `listPlaybooks`, `getPlaybook`, `listFamilyVersions`, or `ensureDemoPlaybook` throws `TypeError: sql.trim is not a function`.

### 2.2 Required Signature, Return Shape & Lazy DB Opening
1. **Overload handling:**
   ```ts
   import { Database, type SQLQueryBindings } from "bun:sqlite";

   export interface SqliteExecuteResult {
     rows: unknown[][];
     columns: string[];
     rowsAffected: number;
     lastInsertRowid?: number | bigint;
   }

   export type SqliteQueryInput = string | { sql: string; args?: unknown[] };
   ```
   Inside `sqliteShim.execute(sqlOrQuery: SqliteQueryInput, maybeArgs: unknown[] = []): Promise<SqliteExecuteResult>`:
   - Extract:
     ```ts
     const sql = typeof sqlOrQuery === "string" ? sqlOrQuery : sqlOrQuery.sql;
     const rawArgs = typeof sqlOrQuery === "string" ? maybeArgs : (sqlOrQuery.args ?? []);
     const bindings = rawArgs as SQLQueryBindings[];
     ```
   - Determine read vs write:
     ```ts
     const trimmed = sql.trim().toUpperCase();
     const isRead =
       trimmed.startsWith("SELECT") ||
       trimmed.startsWith("PRAGMA") ||
       trimmed.startsWith("WITH") ||
       /\bRETURNING\b/.test(trimmed);
     ```
   - Read branch:
     ```ts
     const stmt = getDb().query(sql);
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
     ```
   - Write branch:
     ```ts
     const stmt = getDb().query(sql);
     const res = stmt.run(...bindings);
     return {
       rows: [],
       columns: [],
       rowsAffected: res.changes,
       lastInsertRowid: res.lastInsertRowid,
     };
     ```

2. **Lazy DB opening + `PLAYBOOK_DB_PATH` isolation (CRITICAL for `bunfig.toml` preload):**
   - Because `bunfig.toml` preloads `./backend/bun_shim.ts` before test files execute, opening `new Database(...)` eagerly at module top-level creates `playbook.sqlite` in the repo root before tests can set `process.env.PLAYBOOK_DB_PATH`.
   - Replace lines 22–23 (`const dbPath = ...; const db = new Database(...)`) with a lazy `getDb()` that checks `process.env.PLAYBOOK_DB_PATH` on each call and reopens if the path changed:
     ```ts
     let db: Database | null = null;
     let currentDbPath: string | null = null;

     function getDb(): Database {
       const targetPath = process.env.PLAYBOOK_DB_PATH || join(ROOT_DIR, "playbook.sqlite");
       if (!db || currentDbPath !== targetPath) {
         if (db) {
           try { db.close(); } catch { /* ignore */ }
         }
         db = new Database(targetPath, { create: true });
         db.exec("PRAGMA journal_mode = WAL;");
         db.exec("PRAGMA busy_timeout = 5000;");
         currentDbPath = targetPath;
       }
       return db;
     }
     ```
   - **Test isolation note for `backend/db.ts`:** `backend/db.ts:9` has a module-scoped `let migrated = false;`. In `tests/shared/bun_shim_db.test.ts`:
     - Set `process.env.PLAYBOOK_DB_PATH = join(tmpDir, "test.sqlite")` in `beforeAll` *before* calling `ensureDemoPlaybook()` / `savePlaybook()` / `listPlaybooks()` / `getPlaybook()` / `listFamilyVersions()`.
     - Clean up `tmpDir` and restore `process.env.PLAYBOOK_DB_PATH` in `afterAll`.
     - Test both `sqlite.execute("SELECT 1 AS n")` (string form), `sqlite.execute("SELECT ? AS n", [42])` (string + args), and `sqlite.execute({ sql: "SELECT ? AS n", args: [42] })` (object form), plus full `backend/db.ts` + `backend/seed.ts` round-trip (`ensureDemoPlaybook` idempotency, `savePlaybook` versioning, `listPlaybooks`, `getPlaybook`, `listFamilyVersions`).

---

## 3. OpenRouter Client (`src/llm/client.ts`) & `backend/llm.ts` Adaptation (F1)

### 3.1 Exact Current `backend/llm.ts`
- Line 1: `import { OpenAI } from "https://esm.town/v/std/openai";`
- Lines 29–30: `const MODEL = "gpt-5-nano";` and `const openai = new OpenAI();` (eager instantiation at import time!).
- 4 exported functions:
  1. `elicitBrief(brief, documentText)` (lines 36–77): `response_format: { type: "json_schema", json_schema: ELICIT_BRIEF_SCHEMA }`
  2. `extractPlaybook(brief, documentText)` (lines 82–158): `response_format: { type: "json_schema", json_schema: EXTRACT_SCHEMA }` + 1 retry on `assertExtract` failure (lines 126–141)
  3. `reviewCounter(rules, counterpartyText, partyVocab?)` (lines 176–256): `response_format: { type: "json_schema", json_schema: COUNTER_SCHEMA }` + 1 retry on `assertCounterReview` failure (lines 224–239)
  4. `explain(brief, question)` (lines 258–275): free-text (no `response_format`)

### 3.2 Exact Design for `src/llm/client.ts`
Create `src/llm/client.ts` importing `OpenAI` from `"openai"`, `readFileSync` from `"node:fs"`, `homedir` from `"node:os"`, and `join`, `dirname` from `"node:path"`:

- **Constants:**
  ```ts
  export const DEFAULT_OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";
  export const DEFAULT_OPENROUTER_MODEL = "openrouter/free";
  export const FALLBACK_OPENROUTER_MODELS = [
    "baidu/ernie-5.5-flash-preview:free",
    "nvidia/nemotron-3.5-super-vl:free",
    "particle-ai/particle-1:free",
  ] as const;
  ```
- **Types:**
  ```ts
  export interface OpenRouterClientOptions {
    apiKey?: string;
    baseURL?: string;
    model?: string;
    siteUrl?: string;
    appTitle?: string;
    timeoutMs?: number;
    maxRetries?: number;
  }

  export interface OpenRouterConfig {
    apiKey: string;
    baseURL: string;
    model: string;
    fallbackModels: readonly string[];
    defaultHeaders: Record<string, string>;
  }
  ```
- **API key resolution (`resolveOpenRouterApiKey(override?: string): string`):**
  1. `override?.trim()` if non-empty.
  2. `process.env.OPENROUTER_API_KEY?.trim()`.
  3. Parse `.env` files in order (never logging or throwing secret values):
     - Repo root: `join(dirname(import.meta.dir), "..", ".env")` (note: `src/llm/` is two levels below repo root, so `join(import.meta.dir, "..", "..", ".env")`).
     - Home dir: `join(homedir(), ".env")` — **verified present in this VM with key `OPENROUTER_API_KEY`**.
  4. Secondary fallback: `process.env.OPENAI_API_KEY?.trim()` (helps offline mock servers / tests).
  5. Return `""` if not found.
  - `.env` parser helper `readEnvKeyFromFile(filePath: string, key: string): string`:
    - `try { content = readFileSync(filePath, "utf8"); } catch { return ""; }`
    - Iterate lines, trim, skip empty / `#` comments, strip optional `export ` prefix, split on first `=`, match `k.trim() === key`, trim value, strip matching outer `"..."` or `'...'`.
- **Model resolution (`getOpenRouterModel(override?: string): string`):**
  - `override?.trim() || process.env.OPENROUTER_MODEL?.trim() || DEFAULT_OPENROUTER_MODEL`.
- **Config builder (`getOpenRouterConfig(opts?: OpenRouterClientOptions): OpenRouterConfig`):**
  - `apiKey`: `resolveOpenRouterApiKey(opts?.apiKey)`
  - `baseURL`: `opts?.baseURL?.trim() || process.env.OPENROUTER_BASE_URL?.trim() || process.env.OPENAI_BASE_URL?.trim() || DEFAULT_OPENROUTER_BASE_URL`
  - `model`: `getOpenRouterModel(opts?.model)`
  - `fallbackModels`: `FALLBACK_OPENROUTER_MODELS`
  - `defaultHeaders`:
    ```ts
    {
      "HTTP-Referer": opts?.siteUrl || process.env.OPENROUTER_SITE_URL || "http://localhost:3000",
      "X-Title": opts?.appTitle || process.env.OPENROUTER_APP_TITLE || "Playbook Generator & Processor",
    }
    ```
- **Client factory (`createOpenRouterClient(opts?: OpenRouterClientOptions): OpenAI`):**
  - Calls `const config = getOpenRouterConfig(opts);`
  - If `!config.apiKey`, throw `new Error("OPENROUTER_API_KEY is not configured in environment or .env")` (NEVER include key fragments).
  - Returns:
    ```ts
    return new OpenAI({
      apiKey: config.apiKey,
      baseURL: config.baseURL,
      defaultHeaders: config.defaultHeaders,
      timeout: opts?.timeoutMs ?? 60_000,
      maxRetries: opts?.maxRetries ?? 1,
    });
    ```
- **Optional JSON helper (`parseJsonContent(raw: string): unknown`):**
  - First attempts `JSON.parse(raw)`.
  - Only if that throws, checks if `raw.trim()` is wrapped in a single markdown fence ```` ```json ... ``` ```` (or ```` ``` ... ``` ````) and parses the inner content; otherwise rethrows the original parse error. Useful resilience for free OpenRouter models without relaxing `response_format: { type: "json_schema" }`.

### 3.3 Wiring `backend/llm.ts`
- Replace line 1 (`import { OpenAI } from "https://esm.town/v/std/openai";`) and lines 28–30 (`const MODEL = "gpt-5-nano"; const openai = new OpenAI();`) with:
  ```ts
  import {
    createOpenRouterClient,
    getOpenRouterModel,
    parseJsonContent,
  } from "../src/llm/client.ts";
  ```
- **Lazy instantiation:** Inside each of `elicitBrief`, `extractPlaybook`, `reviewCounter`, and `explain`, obtain:
  ```ts
  const openai = createOpenRouterClient();
  const model = getOpenRouterModel();
  ```
  This ensures:
  1. Importing `backend/llm.ts` or `backend/index.http.tsx` never crashes when `OPENROUTER_API_KEY` is absent in unit tests.
  2. Tests that override `OPENROUTER_BASE_URL` and `OPENROUTER_API_KEY` to point at a local mock HTTP server work seamlessly without module cache resets.
- Keep `response_format: { type: "json_schema", json_schema: ELICIT_BRIEF_SCHEMA | EXTRACT_SCHEMA | COUNTER_SCHEMA }` unchanged on all 3 structured endpoints, and keep `explain` free-text unchanged.
- Keep all `repair*`, `assert*`, `groundQuotes`, and 1-retry logic intact.

---

## 4. Verification Checklist for M1 Implementers
1. `bun install` installs `jubarte-wasm`, `@alexstep/doc-extract`, `unpdf`, `@types/bun`, `typescript`, `happy-dom` cleanly.
2. `bunx tsc --noEmit` exits `0` with zero errors across `src/`, `playbooks/`, `shared/`, `backend/`, `scripts/`, `tests/`.
3. `tests/shared/` unit tests verify:
   - `sqliteShim.execute` string + object overloads and full `backend/db.ts` + `backend/seed.ts` round-trip against an isolated temp SQLite DB (`PLAYBOOK_DB_PATH`).
   - `src/llm/client.ts` (`getOpenRouterConfig`, `getOpenRouterModel`, `createOpenRouterClient`, `.env` fallback parsing, missing-key error without leaking secrets, custom `OPENROUTER_BASE_URL` pointing to a local mock HTTP server verifying `Authorization: Bearer ...` and `HTTP-Referer` / `X-Title` headers).
   - `backend/llm.ts` (`elicitBrief` / `explain`) routed to a local mock OpenRouter server via `OPENROUTER_BASE_URL`.
