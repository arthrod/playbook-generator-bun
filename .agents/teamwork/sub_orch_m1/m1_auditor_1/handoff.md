# M1 Forensic Audit Report (`m1_auditor_1`)

**Verdict:** `CLEAN`

---

## 1. Scope Compliance

- **`git diff --name-only` (tracked modifications):**
  - `.gitignore`
  - `backend/bun_shim.ts`
  - `backend/llm.ts`
  - `bun.lock`
  - `package.json`
  - All 5 modified tracked files are strictly within M1's owned paths.
- **Untracked files created by M1:**
  - `tsconfig.json`
  - `shared/processing_types.ts`
  - `src/db/processing_schema.sql`
  - `src/llm/client.ts`
  - `playbooks/` (`catalog.ts` + 11 `.json` playbooks)
  - `fixtures/` (7 files: `small.docx`, `counterparty-redlined.docx`, `non-agreement-legal.docx`, `not-legal.docx`, `text.pdf`, `scanned.pdf`, `expected-ops.json`)
  - `tests/shared/` (5 test files + `valtown-shims.d.ts`)
  - All strictly within M1's owned paths.
- **Other untracked files observed (not M1 scope violations):**
  - `.agents/teamwork/` (orchestration state)
  - `PROJECT.md` (orchestrator contract)
  - `TEST_INFRA.md` and `tests/e2e/*` (parallel E2E Testing Track `sub_orch_e2e_track`)
- **Stray files check (`.env` / `playbook.sqlite`):**
  - No `.env` file exists in the repository.
  - A 0-byte `playbook.sqlite` exists in the repo root with mtime `2026-11-29 23:00:41 UTC`, predating the initial user request (`23:13:07 UTC`) and commit `4c2ebe0` (`23:03:17 UTC`). It is now ignored via `.gitignore` (`playbook.sqlite*`), and M1 tests use isolated temporary SQLite databases.

---

## 2. Secret Hygiene

- Inspected `src/llm/client.ts`, `backend/llm.ts`, `tests/shared/`, `.gitignore`, and ran regex scans across all M1 directories.
- **No hardcoded real API keys** exist anywhere in the codebase. Only clearly synthetic test strings (`"sk-or-fake-unit-test-token"`, `"sk-or-mock-key-for-local-server"`, `"dummy-test-key"`) appear in `tests/shared/openrouter-client.test.ts`.
- **No logging or printing of `OPENROUTER_API_KEY`**: `resolveOpenRouterApiKey` reads env/dotenv silently; missing-key error throws `"OPENROUTER_API_KEY is not configured in environment or .env"` without exposing any secret value.
- **`.gitignore`** explicitly ignores `.env`, `.env.*` (with `!.env.example`), `playbook.sqlite*`, `*.sqlite`, `*.sqlite-wal`, and `*.sqlite-shm`.

---

## 3. Anti-Cheating / Genuineness Audit

### `backend/bun_shim.ts`
- Genuinely wraps `bun:sqlite` (`new Database(targetPath, { create: true })`) with WAL mode and `busy_timeout = 5000`, lazily reopening if `PLAYBOOK_DB_PATH` changes.
- `sqliteShim.execute` genuinely handles both `(sql: string, args?: unknown[])` and `({ sql: string, args?: unknown[] })` overloads, returning real `rows`, `columns`, `rowsAffected`, and `lastInsertRowid`. No mocked or hardcoded return values.

### `src/llm/client.ts` & `backend/llm.ts`
- `createOpenRouterClient` genuinely instantiates `new OpenAI({ apiKey, baseURL: "https://openrouter.ai/api/v1", defaultHeaders: { "HTTP-Referer", "X-Title" }, timeout, maxRetries })`.
- `backend/llm.ts` routes `elicitBrief`, `extractPlaybook`, `reviewCounter`, and `explain` through `createOpenRouterClient()` and `getOpenRouterModel()` (default `"openrouter/free"`).
- All structured calls (`elicitBrief`, `extractPlaybook`, `reviewCounter`) strictly preserve `response_format: { type: "json_schema", json_schema: ... }`; only `explain` (`/api/help`) uses free-text per `AGENTS.md`. No stubbed or hardcoded LLM outputs.

### `playbooks/` (11 Playbooks + `catalog.ts`)
- All 11 JSON files are substantive (12,993 B – 14,769 B each), containing 7 ACC rules per specific agreement and 8 rules in `pb-universal-other.json` (`isUniversal: true`, alias `"default-best-practices"`).
- Verified **0 duplicate `preferred` rule texts** across all 78 rules.
- Verified domain-accurate `agreement_type` and `party_vocabulary` across all 11 playbooks (e.g., `Lender / Borrower` for `pb-loan-credit`, `Landlord / Tenant` for `pb-commercial-lease`, `Controller / Processor` for `pb-dpa`, `Buyer / Seller` for `pb-ma-apa`, `Party A / Party B` for `pb-universal-other`).
- Verified **0 SaaS framing hits** on all 10 non-SaaS playbooks, and spot-checked `pb-loan-credit.json`, `pb-commercial-lease.json`, and `pb-universal-other.json` directly.

### `fixtures/` (7 Fixtures)
- Byte header and size inspection confirmed all 7 files are genuine:
  - `small.docx`: 5,103 B, ZIP/OOXML (`504b0304`), 0 changes, 0 comments, 0 OOXML validation issues.
  - `counterparty-redlined.docx`: 7,476 B, ZIP/OOXML (`504b0304`), real tracked changes & comments by `"Counterparty Counsel"`, 0 OOXML validation issues, preserves changes under `existing_revisions: "keep"`.
  - `non-agreement-legal.docx`: 4,578 B, ZIP/OOXML (`504b0304`), valid OOXML legal memorandum.
  - `not-legal.docx`: 4,477 B, ZIP/OOXML (`504b0304`), valid OOXML chocolate cake recipe.
  - `text.pdf`: 1,266 B, `%PDF-1.4`, text extracted by both `@alexstep/doc-extract` and `unpdf`.
  - `scanned.pdf`: 520 B, `%PDF-1.4`, empty text layer verified by both `@alexstep/doc-extract` and `unpdf`.
  - `expected-ops.json`: 747 B, 3 exact-once `EditOp` entries that apply cleanly to `small.docx` via `jubarte.applyEditPlan`.

### `tests/shared/` (5 Test Files)
- Inspected all 5 test files (`bun-shim-db.test.ts`, `schema.test.ts`, `openrouter-client.test.ts`, `playbooks.test.ts`, `fixtures-runtime.test.ts`).
- All 22 tests (724 `expect()` calls) genuinely exercise real modules, SQLite constraints/FKs, local HTTP OpenRouter-compatible server round-trips, `assertPlaybookRecord`, `jubarte-wasm/node`, `@alexstep/doc-extract`, and `unpdf`. Zero skipped or tautological tests.

---

## 4. Independent Verification Results

1. **TypeScript Typecheck (`bun x tsc --noEmit`)**:
   - Exit code: `0` (clean, no output).
2. **Shared Unit Tests (`bun test tests/shared/`)**:
   - Exit code: `0`
   - Result: `22 pass, 0 fail, 724 expect() calls` across 5 files in `6.47s`.
