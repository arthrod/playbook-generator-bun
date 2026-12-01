# Primary Review 1 (`m1_rev_1_primary`) — Milestone M1

**Verdict:** `APPROVE`

## Independent Verification Results

1. **`bunx tsc --noEmit`**
   - Exit code: `127` (`/bin/bash: line 1: bunx: command not found` — `bunx` wrapper is not installed on PATH in this VM).
2. **`bun x tsc --noEmit`** (matches `package.json` `"typecheck"` script)
   - Exit code: `0` (clean, zero diagnostics).
3. **`bun test tests/shared/`** (M1 test suite)
   - Exit code: `0`
   - Output summary: `22 pass, 0 fail, 724 expect() calls` across 5 files (`3.30s`).
4. **`bun test tests/`** (full `tests/` tree including parallel E2E Testing Track)
   - Exit code: `1`
   - Output summary: `34 pass, 4 skip, 29 fail, 882 expect() calls` across 11 files (`9.72s`).
   - All 22 `tests/shared/` tests pass; all 29 failures and 4 skips are in `tests/e2e/` (authored in parallel for M2–M5 features not yet built).
5. **`git status --short`**
   - Exit code: `0`
   - Modified: `.gitignore`, `backend/bun_shim.ts`, `backend/llm.ts`, `bun.lock`, `package.json`
   - Untracked: `.agents/teamwork/`, `PROJECT.md`, `TEST_INFRA.md`, `fixtures/`, `playbooks/`, `shared/processing_types.ts`, `src/`, `tests/`, `tsconfig.json`

## Deliverable Review Against `ORIGINAL_REQUEST.md`, `PROJECT.md`, and `AGENTS.md`

- **Dependencies, TS Config & `.gitignore` (`package.json`, `tsconfig.json`, `.gitignore`)**:
  - `package.json` includes `jubarte-wasm@^0.20.0`, `@alexstep/doc-extract@^0.2.1`, `unpdf@^2.2.3`, `hono`, `openai`, and devDependencies `@types/bun`, `happy-dom@^21.0.4`, `typescript@^5.8.0`, with `"typecheck": "bun x tsc --noEmit"` and `"test": "bun test tests/"`.
  - `tsconfig.json` enforces `strict: true`, `noEmit: true`, `allowImportingTsExtensions: true`, `resolveJsonModule: true`, `moduleResolution: "bundler"` over `src/`, `playbooks/`, `shared/`, `backend/`, `scripts/`, `tests/`.
  - `.gitignore` excludes SQLite database/WAL/SHM files and `.env*`.
- **F2 — Bun SQLite Shim (`backend/bun_shim.ts`)**:
  - `sqliteShim.execute` supports both `(sql: string, args?: unknown[])` and `({ sql: string, args?: unknown[] })` overloads (`backend/bun_shim.ts:53-96`).
  - Lazy `getDb()` respects `process.env.PLAYBOOK_DB_PATH`, closes/reopens when path changes, and configures `PRAGMA journal_mode = WAL` and `PRAGMA busy_timeout = 5000` (`backend/bun_shim.ts:35-51`).
  - Verified round-trip with `backend/db.ts` and `backend/seed.ts` in `tests/shared/bun-shim-db.test.ts`.
- **F1 — OpenRouter SDK Factory & `backend/llm.ts` (`src/llm/client.ts`, `backend/llm.ts`)**:
  - Configures `https://openrouter.ai/api/v1`, `HTTP-Referer`, `X-Title`, default model `openrouter/free`, and fallback list `["baidu/ernie-5.5-flash-preview:free", "nvidia/nemotron-3.5-super-vl:free", "particle-ai/particle-1:free"]` (`src/llm/client.ts:6-12, 122-131`).
  - Resolves `OPENROUTER_API_KEY` from override → `process.env` → `<repo>/.env` → `~/.env` → `OPENAI_API_KEY` without logging secrets or exposing them in error messages (`src/llm/client.ts:73-96, 147-151`).
  - `backend/llm.ts` preserves strict `response_format: { type: "json_schema", ... }` on `elicitBrief`, `extractPlaybook`, and `reviewCounter`, keeping `explain` (`/api/help`) as the sole free-text exception per `AGENTS.md` Rules #1–#2.
- **Shared Contracts (`shared/processing_types.ts`)**:
  - Pure TypeScript with type-only imports from `./types.ts` (zero runtime/Bun/Deno imports; browser-safe).
  - Matches all interfaces and fields specified in `PROJECT.md § Interface Contracts`.
- **SQLite Schema (`src/db/processing_schema.sql`)**:
  - Defines `processing_playbooks`, `reviews`, `jobs`, and `blobs` with all required CHECK constraints, `ON DELETE CASCADE` foreign keys, and 5 indexes. No `ALTER TABLE` statements (coexists cleanly with `playbooks_v2` per `AGENTS.md` Rule #5).
- **F3 — 10+1 Playbooks (`playbooks/`)**:
  - 10 domain-specific ACC playbooks + `pb-universal-other` (`isUniversal: true`, alias `default-best-practices`).
  - All 11 pass `assertPlaybookRecord`, have 6–8 substantive ACC rules, appropriate party vocabularies (e.g., `Lender / Borrower` in `pb-loan-credit.json`), and zero SaaS default leakage on non-SaaS agreements per `AGENTS.md`.
  - `playbooks/catalog.ts` cleanly implements `getCatalogPlaybooks`, `getCatalogPlaybookById`, `getDecisionCatalogSummaries` (exact 10 non-universal), and `playbookRecordToRedlineRules`.
- **Fixtures (`fixtures/`)**:
  - All 7 fixtures present and verified genuine/valid via `jubarte-wasm/node`, `@alexstep/doc-extract`, and `unpdf`: `small.docx`, `counterparty-redlined.docx`, `non-agreement-legal.docx`, `not-legal.docx`, `text.pdf`, `scanned.pdf`, `expected-ops.json`.
- **Unit Tests (`tests/shared/`)**:
  - Comprehensive coverage across 5 test files (`bun-shim-db.test.ts`, `schema.test.ts`, `openrouter-client.test.ts`, `playbooks.test.ts`, `fixtures-runtime.test.ts`).

## Issues Found

None blocking. All M1 acceptance criteria are met.
