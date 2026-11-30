# M1 Worker 1 Handoff — Contracts, OpenRouter Client, 10+1 Playbooks & Shim Fix

**Status:** Complete & Verified (`bun run typecheck` exit 0; `bun test tests/shared/` 22 pass / 0 fail / 724 expect() calls).

---

## Deliverables Completed

1. **Dependencies, TypeScript Config & `.gitignore`**
   - `package.json` & `bun.lock`: Added `jubarte-wasm@^0.20.0`, `@alexstep/doc-extract@^0.2.1`, `unpdf@^2.2.3` in `dependencies` and `@types/bun`, `typescript`, `happy-dom@^21.0.4` in `devDependencies`, plus scripts `"typecheck": "bun x tsc --noEmit"` and `"test": "bun test tests/"`. Installed cleanly with `bun install`.
   - `tsconfig.json`: Strict TypeScript config (`strict: true`, `noEmit: true`, `allowImportingTsExtensions: true`, `resolveJsonModule: true`, `moduleResolution: "bundler"`) covering `src/`, `playbooks/`, `shared/`, `backend/`, `scripts/`, `tests/` and excluding `node_modules`, `frontend`, `shared/*_test.ts`, `frontend/*_test.ts`.
   - `tests/shared/valtown-shims.d.ts`: Ambient declarations for `npm:hono`, `https://esm.town/v/std/sqlite/main.ts`, `https://esm.town/v/std/utils/index.ts`, `https://esm.town/v/std/openai`, and `Deno.env`.
   - `.gitignore`: Added `playbook.sqlite*`, `*.sqlite`, `*.sqlite-wal`, `*.sqlite-shm`.

2. **Bun SQLite Shim Bug Fix (F2)**
   - `backend/bun_shim.ts`: Updated `sqliteShim.execute` to accept both `(sql: string, args?: unknown[])` and `({ sql: string, args?: unknown[] })` overloads, returning `{ rows, columns, rowsAffected, lastInsertRowid? }`. Switched DB opening to lazy `getDb()` respecting `process.env.PLAYBOOK_DB_PATH` (reopening if path changes) with `PRAGMA journal_mode = WAL;` and `PRAGMA busy_timeout = 5000;`.
   - `tests/shared/bun-shim-db.test.ts`: Verified string, string+args, and object overloads plus full `backend/db.ts` (`migrate`, `savePlaybook`, `listPlaybooks`, `getPlaybook`, `listFamilyVersions`) and `backend/seed.ts` (`ensureDemoPlaybook`) round-trip on an isolated temp SQLite DB.

3. **Shared OpenRouter-Adapted OpenAI SDK Client (F1)**
   - `src/llm/client.ts`: Implemented `createOpenRouterClient`, `getOpenRouterModel`, `getOpenRouterConfig`, `resolveOpenRouterApiKey`, `readEnvKeyFromFile`, `parseJsonContent`, `DEFAULT_OPENROUTER_BASE_URL`, `DEFAULT_OPENROUTER_MODEL` (`"openrouter/free"`), and `OPENROUTER_FALLBACK_MODELS` (`["baidu/ernie-5.5-flash-preview:free", "nvidia/nemotron-3.5-super-vl:free", "particle-ai/particle-1:free"]`). Resolves `OPENROUTER_API_KEY` from override → `process.env` → `<repo>/.env` → `~/.env` → `OPENAI_API_KEY` without ever logging secrets; sets `HTTP-Referer` and `X-Title` headers.
   - `backend/llm.ts`: Replaced hardcoded `gpt-5-nano` and Val Town `std/openai` import with lazy `createOpenRouterClient()`, `getOpenRouterModel()`, and `parseJsonContent()` while preserving strict `response_format: { type: "json_schema", ... }` and all existing repair/assertion/grounding logic.
   - `tests/shared/openrouter-client.test.ts`: Verified defaults, fallback list, `.env` parsing in a temp file, safe missing-key error, fenced JSON parsing, and end-to-end `backend/llm.ts` (`explain`) routing to a local mock HTTP server verifying `Authorization`, `HTTP-Referer`, `X-Title`, and model override.

4. **Frozen Shared Contracts & SQLite Schema**
   - `shared/processing_types.ts`: Pure TypeScript contracts (type-only imports from `./types.ts`, zero runtime/Deno/Bun imports) matching `PROJECT.md § Interface Contracts` verbatim plus companion types (`DecisionCatalogSummary`, `RedlineRule`, `SkippedOp`, `ReviewPipeline`, `ReviewPipelineResult`, `CreateReviewResponse`).
   - `src/db/processing_schema.sql`: Exact DDL for `processing_playbooks`, `reviews`, `jobs`, and `blobs` with CHECK constraints, `ON DELETE CASCADE` foreign keys, and indexes.
   - `tests/shared/schema.test.ts`: Verified schema execution via `bun:sqlite`, exact table list, cascade deletes, and rejection of invalid CHECK & FK values.

5. **10 Dummy Agreement Playbooks + 1 Universal Playbook (F3)**
   - Created 11 validated `CatalogPlaybook` JSON files under `playbooks/`:
     - `pb-mutual-nda.json`, `pb-saas-msa.json`, `pb-commercial-lease.json`, `pb-employment.json`, `pb-loan-credit.json`, `pb-dpa.json`, `pb-software-license.json`, `pb-consulting-ica.json`, `pb-vendor-supply.json`, `pb-ma-apa.json` (7 ACC rules each)
     - `pb-universal-other.json` (8 ACC rules, `isUniversal: true`, alias `"default-best-practices"`)
   - `playbooks/catalog.ts`: Exports `getCatalogPlaybooks()`, `getCatalogPlaybookById(id)`, `getDecisionCatalogSummaries()`, `playbookRecordToRedlineRules(pb)`, `UNIVERSAL_PLAYBOOK_ID`, and `UNIVERSAL_PLAYBOOK_ALIAS`.
   - `tests/shared/playbooks.test.ts`: Verified all 11 playbooks pass `assertPlaybookRecord`, have 6–8 substantive rules, resolve alias `"default-best-practices"` → `"pb-universal-other"`, return 10 non-universal Decision Model summaries, convert cleanly to `RedlineRule[]`, and contain zero SaaS leakage on non-SaaS playbooks.

6. **Valid Test Fixtures & Runtime Smoke**
   - Generated all 7 fixtures under `fixtures/`:
     - `fixtures/small.docx` (clean Mutual NDA: 0 changes, 0 comments, 0 OOXML validity issues)
     - `fixtures/counterparty-redlined.docx` (4 tracked changes & 2 comments by `"Counterparty Counsel"`, 0 OOXML validity issues)
     - `fixtures/non-agreement-legal.docx` (internal legal memorandum on Lanham Act nominative fair use, valid OOXML)
     - `fixtures/not-legal.docx` (chocolate cake recipe, valid OOXML)
     - `fixtures/text.pdf` (valid PDF 1.4 with Mutual NDA clauses)
     - `fixtures/scanned.pdf` (valid PDF 1.4 with empty text layer)
     - `fixtures/expected-ops.json` (3 exact-once `EditOp` items anchored to `fixtures/small.docx`)
   - `tests/shared/fixtures-runtime.test.ts`: Verified `jubarte-wasm/node` loads natively in Bun (`runtime === "wasm"`), both `@alexstep/doc-extract` (10.7ms) and `unpdf` (320.9ms) extract `text.pdf` and return empty text for `scanned.pdf`, `counterparty-redlined.docx` preserves existing changes with `existing_revisions: "keep"`, and `expected-ops.json` applies cleanly to `small.docx` producing valid redlined OOXML.

---

## Verification Commands & Verbatim Outputs

### 1. Typecheck (`bun run typecheck` → `bun x tsc --noEmit`)
*(Note: `bunx` binary is not on PATH in this VM; `bun x tsc --noEmit` invokes Bun's equivalent runner.)*
```text
$ bun x tsc --noEmit
(exit code 0, no output)
```

### 2. Shared Unit Tests (`bun test tests/shared/`)
```text
bun test v1.2.14 (6a363a38)

tests/shared/bun-shim-db.test.ts:
(pass) backend/bun_shim.ts SQLite overloads & backend/db.ts round-trip > supports string, string+args, and { sql, args } object overloads [27.18ms]
(pass) backend/bun_shim.ts SQLite overloads & backend/db.ts round-trip > runs migrate, ensureDemoPlaybook (idempotent), savePlaybook, listPlaybooks, getPlaybook, and listFamilyVersions [70.12ms]

tests/shared/schema.test.ts:
(pass) src/db/processing_schema.sql > creates exact expected tables and indexes [1.75ms]
(pass) src/db/processing_schema.sql > supports valid inserts and cascades delete from reviews to jobs and blobs [1.73ms]
(pass) src/db/processing_schema.sql > enforces CHECK and FOREIGN KEY constraints [12.45ms]

tests/shared/openrouter-client.test.ts:
(pass) OpenRouter client factory & backend/llm.ts wiring > exposes expected defaults and free fallback models [0.35ms]
(pass) OpenRouter client factory & backend/llm.ts wiring > parses OPENROUTER_API_KEY from a temporary .env file without leaking secrets [1.43ms]
(pass) OpenRouter client factory & backend/llm.ts wiring > throws a safe error when no API key is configured [0.38ms]
(pass) OpenRouter client factory & backend/llm.ts wiring > parses raw JSON and single-fenced JSON responses via parseJsonContent [0.31ms]
(pass) OpenRouter client factory & backend/llm.ts wiring > routes backend/llm.ts calls through OpenRouter baseURL with required headers [44.01ms]

tests/shared/playbooks.test.ts:
(pass) playbooks/catalog.ts (10 specific + 1 universal ACC playbooks) > exposes 11 playbooks: 10 specific + 1 universal fallback [0.22ms]
(pass) playbooks/catalog.ts (10 specific + 1 universal ACC playbooks) > resolves alias default-best-practices to pb-universal-other and returns null for unknown IDs [0.12ms]
(pass) playbooks/catalog.ts (10 specific + 1 universal ACC playbooks) > returns exactly 10 non-universal summaries for the 13-way Decision Model [0.18ms]
(pass) playbooks/catalog.ts (10 specific + 1 universal ACC playbooks) > passes assertPlaybookRecord for all 11 playbooks with 6-8 substantive rules and zero SaaS leakage on non-SaaS agreements [1.37ms]
(pass) playbooks/catalog.ts (10 specific + 1 universal ACC playbooks) > converts CatalogPlaybook and PlaybookRecord into RedlineRule[] cleanly [0.45ms]

tests/shared/fixtures-runtime.test.ts:
(pass) jubarte-wasm/node, PDF extractors & fixtures/ smoke tests > loads jubarte-wasm/node in Bun with wasm runtime [92.43ms]
(pass) jubarte-wasm/node, PDF extractors & fixtures/ smoke tests > validates fixtures/small.docx as clean (0 changes, 0 comments, valid OOXML) [520.00ms]
(pass) jubarte-wasm/node, PDF extractors & fixtures/ smoke tests > validates fixtures/counterparty-redlined.docx has >=2 changes and >=2 comments by Counterparty Counsel [1177.86ms]
(pass) jubarte-wasm/node, PDF extractors & fixtures/ smoke tests > validates fixtures/non-agreement-legal.docx and fixtures/not-legal.docx [38.14ms]
(pass) jubarte-wasm/node, PDF extractors & fixtures/ smoke tests > extracts text from fixtures/text.pdf and empty text from fixtures/scanned.pdf using unpdf [320.90ms]
(pass) jubarte-wasm/node, PDF extractors & fixtures/ smoke tests > extracts text from fixtures/text.pdf and empty text from fixtures/scanned.pdf using @alexstep/doc-extract [10.70ms]
(pass) jubarte-wasm/node, PDF extractors & fixtures/ smoke tests > applies fixtures/expected-ops.json cleanly to fixtures/small.docx producing valid redlined DOCX [1106.03ms]

 22 pass
 0 fail
 724 expect() calls
Ran 22 tests across 5 files. [5.15s]
```

### 3. `git status --short`
```text
 M .gitignore
 M backend/bun_shim.ts
 M backend/llm.ts
 M bun.lock
 M package.json
?? .agents/teamwork/
?? PROJECT.md
?? TEST_INFRA.md
?? fixtures/
?? playbooks/
?? shared/processing_types.ts
?? src/
?? tests/
?? tsconfig.json
```

---

## Notes for Downstream Milestones (M2–M5)
- Both `@alexstep/doc-extract` (native N-API, ~10ms) and `unpdf` (pure JS fallback) work cleanly in Bun 1.2.14 on Linux; M2's `PdfIngest` can use `@alexstep/doc-extract` as primary and `unpdf` as fallback as planned.
- `bunfig.toml` only preloads `backend/bun_shim.ts` for `bun run` (not `bun test` unless `[test] preload` is set); tests importing Val Town URLs directly should `import "../../backend/bun_shim.ts"` before dynamically importing the Val Town module.
