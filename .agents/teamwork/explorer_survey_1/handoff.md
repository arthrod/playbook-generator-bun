# Survey Explorer 1 Handoff — Codebase & Existing Architecture Map

**Core Summary:** `/home/antigravity/jandira-tech/playbook-generator` (branch `feat/bun-server-setup`, HEAD `4c2ebe0`) is a 7,959-line TypeScript/TSX Val Town Hono + React 18.2.0 + SQLite app recently ported to Bun via `bunfig.toml` preload (`backend/bun_shim.ts`). **Two immediate blockers/adaptations** were identified for the next-step playbook processing pipeline: (1) `backend/bun_shim.ts:25-48` has an active API mismatch bug where `sqliteShim.execute(sql: string, args)` crashes on `backend/db.ts`'s object-argument calls `sqlite.execute({ sql, args })`; and (2) `backend/llm.ts:29-30` hardcodes `MODEL = "gpt-5-nano"` and `new OpenAI()` with no `baseURL` or `OPENROUTER_API_KEY` wiring.

---

## 1. Observation

### 1.1 Git State & Runtime Environment
- **Branch:** `feat/bun-server-setup` (HEAD `4c2ebe0`: `Add Bun server port and .agents/environment.json setup`).
- **Git status:** Clean tracked tree; untracked: `.agents/teamwork/` and empty 0-byte `playbook.sqlite` (created when `bun_shim.ts` runs `new Database(dbPath, { create: true })`).
- **Recent commits (`git log -n 5 --oneline`):**
  - `4c2ebe0` Add Bun server port and .agents/environment.json setup
  - `dab98c1` Store confirmed playbooks in SQLite and serve a sample.
  - `536817f` Type frontend events and file extractors.
  - `8aa9ada` Point the wordmark at arthur.law.
  - `1a8cf40` Restore redacted metadata and flag unmatched markers
- **Environment & tool availability:**
  - `OPENROUTER_API_KEY`: **set** (`yes`).
  - `bun`: `/usr/local/bun/bin/bun` (`1.2.14`).
  - `deno`: **not installed** (`none`).
  - `sqlite3`: `/opt/android-sdk/platform-tools/sqlite3`.
- **Package & config files:**
  - `package.json:1-9`: `"scripts": { "start": "bun run backend/server.bun.ts" }`, `"dependencies": { "hono": "^4.13.23", "openai": "^7.65.0" }`.
  - `bunfig.toml:1`: `preload = ["./backend/bun_shim.ts"]`.
  - `.agents/environment.json:1-4`: `{"install": "bun install"}`.
  - `deno.json:4-6`: `"tasks": { "test": "VAL_TOWN_API_KEY=offline-dummy valtown=offline-dummy deno test --allow-env --allow-read --allow-import" }`.

### 1.2 Exact Directory Layout & File Responsibilities
Note: There are **no** `backend/database/` or `backend/routes/` subdirectories; the backend is flat under `backend/`, shared pure logic is flat under `shared/`, and frontend is flat under `frontend/`.

| Path | Lines | Responsibility |
|---|---:|---|
| `AGENTS.md` | 61 | Hard rules: strict JSON schemas, React 18.2.0 pin, SQLite table-versioning (no `ALTER TABLE`), varied-customer non-SaaS rules, no secrets in code |
| `DESIGN.md` | 26 | Visual tokens (`#FAFAF8` paper, `#0A0A0A` ink, `#FFD400` highlighter, square borders, Libre Franklin + Roboto Mono) |
| `README.md` | 73 | Workflow, API table, demo mode / `ADMIN_TOKEN` docs |
| `backend/server.bun.ts` | 10 | Bun HTTP entrypoint: `Bun.serve({ port: Number(process.env.PORT \|\| 3000), fetch: appFetch })` importing `./index.http.tsx` |
| `backend/bun_shim.ts` | 122 | Preloaded Bun plugin shimming `Deno.env`, `npm:hono`, `https://esm.town/v/std/sqlite/main.ts`, `https://esm.town/v/std/openai`, `https://esm.town/v/std/utils/index.ts` |
| `backend/index.http.tsx` | 318 | Main Hono app (`export default app.fetch`), middleware (`protectReads`, `limitModelCalls`), static asset routes (`/frontend/*`, `/shared/*`, `/`), all `/api/*` routes |
| `backend/llm.ts` | 275 | OpenAI SDK calls: `elicitBrief`, `extractPlaybook`, `reviewCounter`, `explain` (`MODEL = "gpt-5-nano"`, `const openai = new OpenAI()`) |
| `backend/db.ts` | 175 | SQLite layer on table `playbooks_v2`: `migrate`, `savePlaybook`, `listPlaybooks`, `getPlaybook`, `listFamilyVersions` |
| `backend/seed.ts` | 14 | `ensureDemoPlaybook()` — inserts `demoPlaybook()` once under `DEMO_FAMILY_ID` (`"demo-sample-nda"`) |
| `backend/auth.ts` | 41 | `protectReads(app, getToken)` + `adminOnly` bearer-token middleware guarding `READ_PATHS = ["/api/playbooks", "/api/playbooks/*"]` |
| `backend/mode.ts` | 8 | `persistenceEnabled(getToken)` — returns true iff `ADMIN_TOKEN` is non-empty |
| `backend/ratelimit.ts` | 68 | In-memory rate limiter (`perIp: 8 / 10min`, `global: 6 / 1min`) + body size cap (`256 * 1024` bytes) |
| `backend/http_util.ts` | 20 | `readJsonBody<T>(c)` — safe JSON parser returning `null` on malformed body |
| `shared/types.ts` | 303 | All shared TypeScript interfaces (`PlaybookRule`, `PlaybookBrief`, `PlaybookRecord`, `PlaybookSummary`, `PlaybookRow`, `ClientSession`, `Stage`, request/response types) |
| `shared/catalog.ts` | 1243 | Core schemas (`EXTRACT_SCHEMA`, `ELICIT_BRIEF_SCHEMA`), prompts (`buildElicitBriefPrompt`, `buildExtractPrompt`, `buildHelpPrompt`), repair/assert (`repairExtract`, `assertExtract`, `assertPlaybookRecord`), `MAX_DOC_CHARS = 14000`, `truncateDoc`, `isSafeAssetPath`, option catalogs |
| `shared/counter.ts` | 327 | Counterparty review pure module: `COUNTER_SCHEMA`, `buildCounterPrompt`, `repairCounterReview`, `assertCounterReview`, `CounterStatus`, `CounterAssessment`, `CounterReviewResponse`, UI helpers |
| `shared/demo_playbook.ts` | 101 | `DEMO_FAMILY_ID = "demo-sample-nda"`, `demoPlaybook()`, `lineageForSubmit()` |
| `shared/docx_model.ts` | 87 | Pure `buildDocxModel(record)` mapper for Word export |
| `shared/ingest.ts` | 93 | `pickExtractor(filename, mime)` (`.docx`, `.pdf`, text), `needsFallback`, `fallbackMessage` |
| `shared/redact.ts` | 199 | `redactSensitive`, `restoreRedactions`, `restoreRuleFields` |
| `shared/elicit_redaction.ts` | 27 | `prepareElicitation` |
| `shared/extract_redaction.ts` | 27 | `restoreExtractResponse`, `containsRedactionMarkers` |
| `shared/verify.ts` | 171 | `verifyQuote`, `annotateQuoteVerification` (exact/normalized/fuzzy/not_found/empty) |
| `shared/versioning.ts` | 68 | `nextVersion`, `latestPerFamily`, `diffRules` |
| `shared/organize.ts` | 66 | `moveRule`, `normalizeLink`, `toggleLink`, `linkedIds`, `pruneLinks` |
| `shared/library.ts` | 52 | `versionLabel`, `summarizeDiff`, `relativeDate` |
| `shared/review_session.ts` | 41 | `keptIds`, `recordLinks`, `visibleLinkedIds` |
| `shared/core_test.ts` | 88 | `Deno.test` unit tests (redaction, ingest, verifyQuote, versioning, ratelimit, mode) |
| `shared/demo_playbook_test.ts` | 22 | `Deno.test` unit tests (`jsr:@std/assert@1`) for `demoPlaybook` & `lineageForSubmit` |
| `frontend/index.html` | 18 | Loads `cdn.twind.style`, `esm.town/v/std/catch`, Google Fonts, `/frontend/design.css`, `<script type="module" src="/frontend/index.tsx">` |
| `frontend/index.tsx` | 351 | Root React 18.2.0 `App` state machine (`intent` → `document` → `eliciting` → `elicit` → `processing` → `review` → `confirm` → `saved` / `error`) + `LibraryScreen` & `CounterReviewScreen` overlays |
| `frontend/session.ts` | 286 | `localStorage` persistence (`playbook-from-doc.session.v3`), all `fetch("/api/...")` helpers, `buildRecord`, `sessionFromRecord` |
| `frontend/ui.tsx` | 212 | `Shell` (header, hero, 5-step progress bar), `Card`, `PrimaryButton`, `GhostButton`, `ErrorBox`, inline Help |
| `frontend/steps_intake.tsx` | 703 | `IntentStep`, `DocumentStep`, `ElicitStep`, `ProcessingStep` |
| `frontend/steps_review.tsx` | 1021 | `ReviewStep`, `ConfirmStep`, `SavedStep` |
| `frontend/library.tsx` | 576 | `LibraryScreen`, `DemoLibrary`, `LibraryList`, `PlaybookDetail`, `VersionHistory` |
| `frontend/counter.tsx` | 313 | `CounterReviewScreen` — paste/upload counterparty draft & render clause-by-clause `CounterReviewResponse` |
| `frontend/fileextract.ts` | 71 | Client-side `.docx` (`mammoth@1.8.0`) & `.pdf` (`pdfjs-dist@4.7.76`) raw text extraction via dynamic `import()` from `esm.sh` |
| `frontend/exporters.ts` | 223 | Markdown & `.docx` (`docx@9.5.1`) exporters |
| `frontend/clipboard.ts` | 34 | Clipboard copy helper |
| `frontend/sample.ts` | 28 | Sample NDA text for paste box |
| `frontend/design.css` | 63 | CSS custom properties & square-border design overrides |
| `frontend/library_api_test.ts` | 80 | `Deno.test` unit tests for library fetch helpers + `protectReads` interop |
| `frontend/strict_types_test.ts` | 14 | `Deno.test` check forbidding `: any` in `frontend/*.ts(x)` (excluding `*_test.ts`) |

### 1.3 How `backend/bun_shim.ts` Shims Val Town / Deno APIs
1. **`Deno.env` (`backend/bun_shim.ts:10-19`):**
   - Polyfills `globalThis.Deno = { env: { get: (k) => process.env[k], set: (k, v) => { process.env[k] = v; } } }` if `Deno` is absent.
2. **`npm:hono` (`backend/bun_shim.ts:105-108`):**
   - `build.module("npm:hono", () => ({ exports: hono, loader: "object" }))` forwarding npm `hono@^4.13.23`.
3. **`https://esm.town/v/std/sqlite/main.ts` (`backend/bun_shim.ts:22-48, 109-112`):**
   - Opens `new Database(process.env.PLAYBOOK_DB_PATH || join(ROOT_DIR, "playbook.sqlite"), { create: true })` via `bun:sqlite`.
   - Exposes `sqliteShim.execute(sql: string, args: any[] = [])`:
     - Branches on `sql.trim().toUpperCase()` (`SELECT`/`PRAGMA`/`WITH` → `stmt.all(...args)` returning `{ rows: any[][], columns, rowsAffected: 0 }`; else `stmt.run(...args)` returning `{ rows: [], columns: [], rowsAffected: res.changes, lastInsertRowid: res.lastInsertRowid }`).
   - **CRITICAL BUG OBSERVED:** `backend/db.ts` calls `sqlite.execute({ sql: "...", args: [...] })` (object signature) at lines `50-53`, `56-74`, `140-143`, `149-152`, and `165-169`, while `backend/db.ts:13` calls `sqlite.execute(sqlString)`. Calling `sqliteShim.execute({ sql, args })` will immediately throw `TypeError: sql.trim is not a function`.
4. **`https://esm.town/v/std/openai` (`backend/bun_shim.ts:2, 113-116`):**
   - Directly re-exports `{ OpenAI }` from npm `openai@^7.65.0` with **no** `baseURL` override or `OPENROUTER_API_KEY` injection.
5. **`https://esm.town/v/std/utils/index.ts` (`backend/bun_shim.ts:51-99, 117-120`):**
   - `readFile(reqPath)` reads UTF-8 from `join(ROOT_DIR, clean)`.
   - `serveFile(reqPath)` transpiles `.ts`/`.tsx` on the fly with `new Bun.Transpiler({ loader: "tsx", target: "browser" })` and serves static files with `MIME_TYPES`.

### 1.4 Current OpenAI Usage & OpenRouter Adaptation Points
In `backend/llm.ts`:
- **Line 1:** `import { OpenAI } from "https://esm.town/v/std/openai";`
- **Lines 29-30:** `const MODEL = "gpt-5-nano";` and `const openai = new OpenAI();`
- **Call sites (all use `openai.chat.completions.create`):**
  1. `elicitBrief` (`backend/llm.ts:55-62`): `model: MODEL`, `response_format: { type: "json_schema", json_schema: ELICIT_BRIEF_SCHEMA }`. No retry; parses JSON → `repairElicitBrief`.
  2. `extractPlaybook` (`backend/llm.ts:100-107`, retry `126-141`): `model: MODEL`, `response_format: { type: "json_schema", json_schema: EXTRACT_SCHEMA }`. Parses JSON → `repairExtract` → `assertExtract` (1 retry with rejection error in a second `system` message) → `groundQuotes`.
  3. `reviewCounter` (`backend/llm.ts:198-205`, retry `224-239`): `model: MODEL`, `response_format: { type: "json_schema", json_schema: COUNTER_SCHEMA }`. Parses JSON → `repairCounterReview` → `assertCounterReview` (1 retry).
  4. `explain` (`backend/llm.ts:263-269`): `model: MODEL`, free-text (no `response_format`).
- **OpenRouter adaptation needs:**
  - OpenRouter endpoint: `baseURL: "https://openrouter.ai/api/v1"`, `apiKey: Deno.env.get("OPENROUTER_API_KEY") || process.env.OPENROUTER_API_KEY`, plus optional recommended headers (`HTTP-Referer`, `X-Title`).
  - Model ID: `gpt-5-nano` is Val Town's proxy model and not an OpenRouter free model ID; must support configurable free model (e.g. via env `OPENROUTER_MODEL` with a verified free model default).
  - Structured output compatibility: OpenRouter free models vary in `response_format: { type: "json_schema", json_schema: { strict: true, ... } }` support; fallback/JSON extraction or selecting a free model that supports `json_schema` / `json_object` must be handled carefully alongside `AGENTS.md` rules.
  - Note `backend/bun_shim.ts:113-116`: Can either wrap/subclass `OpenAI` in `bun_shim.ts` to default `baseURL` + `apiKey` when `OPENROUTER_API_KEY` is present, OR create a dedicated client factory in `backend/llm.ts` (or both, keeping Val Town compatibility if desired).

### 1.5 Existing SQLite Schema & Queries (`backend/db.ts`)
- **Table name:** `const TABLE = "playbooks_v2";` (`backend/db.ts:7`).
- **Schema (`backend/db.ts:13-29`):**
  ```sql
  CREATE TABLE IF NOT EXISTS playbooks_v2 (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    family_id TEXT NOT NULL,
    version INTEGER NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    name TEXT NOT NULL,
    intent TEXT NOT NULL,
    audience TEXT NOT NULL,
    our_side TEXT NOT NULL,
    contract_type TEXT,
    rule_count INTEGER NOT NULL,
    vault_only INTEGER NOT NULL DEFAULT 0,
    links TEXT,
    payload TEXT NOT NULL
  )
  ```
- **Queries:**
  - `migrate()` (`db.ts:11-31`): lazy one-shot `CREATE TABLE IF NOT EXISTS`.
  - `savePlaybook(playbook: PlaybookRecord, familyId?: string): Promise<SaveResult>` (`db.ts:43-76`).
  - `listPlaybooks(opts?: { limit?: number; includeVault?: boolean }): Promise<PlaybookSummary[]>` (`db.ts:134-145`) — returns latest version per `family_id`.
  - `getPlaybook(id: number): Promise<PlaybookRow | null>` (`db.ts:147-160`).
  - `listFamilyVersions(familyId: string): Promise<PlaybookRow[]>` (`db.ts:163-175`).
- **`AGENTS.md` SQLite rule (`AGENTS.md:18-20`):** Never use `ALTER TABLE`; bump table suffix (`playbooks_v3`, or add new tables like `processing_runs_v1`) when adding/changing schema.

### 1.6 Existing HTTP Routes & Middleware (`backend/index.http.tsx`)
- **Error handler (`index.http.tsx:29-31`):** `app.onError((err, _c) => { throw err; });` (unwraps errors).
- **Middleware order (`index.http.tsx:35-42`):**
  - `protectReads(app, () => Deno.env.get("ADMIN_TOKEN"))` guards `/api/playbooks` and `/api/playbooks/*` (returns 503 if `ADMIN_TOKEN` unset, 401 if bearer mismatch).
  - `limitModelCalls(app, ["/api/elicit-brief", "/api/extract", "/api/review-counter", "/api/help"], createLimiter(), 256 * 1024)` — **Note:** Any new LLM-calling route (e.g., `/api/process` or `/api/classify`) should be evaluated for inclusion in `limitModelCalls` (and note `256 KB` body limit may be too small if `.docx` binary uploads are sent; binary/multipart routes may need a larger cap).
- **Routes:**
  - `GET /` → serves `/frontend/index.html`
  - `GET /frontend/*`, `GET /shared/*` → `isSafeAssetPath` + `serveFile`
  - `GET /api/mode` → `{ demo: boolean }`
  - `GET /api/demo-playbook` → `{ playbook: PlaybookRow }` (public, seeds `demo-sample-nda`)
  - `POST /api/elicit-brief` → `{ elicitation: BriefElicitation }`
  - `POST /api/extract` → `ExtractResponse`
  - `POST /api/review-counter` → `CounterReviewResponse` (max 200 rules, `counterparty_text >= 40 chars`, no DB write)
  - `POST /api/submit` → `SubmitResponse` (validates via `assertPlaybookRecord`, blocks `DEMO_FAMILY_ID` versioning, saves to SQLite)
  - `POST /api/help` → `{ explanation: string }`
  - `GET /api/playbooks` (`?vault=exclude`), `GET /api/playbooks/family/:familyId`, `GET /api/playbooks/:id` (all `ADMIN_TOKEN`-protected)

### 1.7 Frontend Architecture & Constraints
- **React pin (`AGENTS.md:16-17`, `frontend/index.tsx:1-3`):**
  - Every `.tsx` file MUST begin with `/** @jsxImportSource https://esm.sh/react@18.2.0 */` and import React/ReactDOM pinned to `18.2.0` (`?deps=react@18.2.0,react-dom@18.2.0`).
- **Strict typing (`frontend/strict_types_test.ts:3-14`):** No `: any` annotations allowed in any `frontend/*.ts(x)` file.
- **Styling (`frontend/index.html:7,12`, `frontend/design.css`, `DESIGN.md`):**
  - Tailwind via `https://cdn.twind.style` + custom editorial brutalist tokens in `frontend/design.css` (`.playbook-theme`, square `border-radius: 0`, `#FAFAF8` paper, `#0A0A0A` ink, `#FFD400` yellow highlighter).
- **Overlays vs linear flow (`frontend/index.tsx:58-224`):**
  - Linear playbook-creation flow: `intent → document → eliciting → elicit → processing → review → confirm → saved`.
  - Self-contained overlays managed in `App`: `libraryOpen` (`LibraryScreen`) and `counterRecord` (`CounterReviewScreen`). A new "Process Agreement" / document-triage screen can cleanly plug in as a sibling overlay or top-level nav mode alongside `LibraryScreen` and `CounterReviewScreen`.
- **Client-side file extraction (`frontend/fileextract.ts`):** Currently extracts *raw text only* via `mammoth.extractRawText` (which strips Word XML tracked changes `<w:ins>`/`<w:del>` and comments `<w:comment>`!). **Important implication for requirement (3):** detecting tracked changes and comments in a `.docx` file CANNOT rely on `mammoth.extractRawText` — it requires inspecting the `.docx` ZIP/OOXML (`word/document.xml`, `word/comments.xml`) via a script/server-side parser (or `jubarte` / JS ZIP XML inspection).

---

## 2. Logic Chain

1. **Bun SQLite shim blocks all DB writes/reads:** Because `backend/db.ts:50-175` passes `{ sql, args }` objects to `sqlite.execute`, while `backend/bun_shim.ts:26-27` assumes `sql` is a `string` and calls `sql.trim()`, any call to `savePlaybook`, `listPlaybooks`, `getPlaybook`, `listFamilyVersions`, or `ensureDemoPlaybook` under Bun will throw a runtime `TypeError` until `bun_shim.ts` is updated to support both `(sql: string, args?: any[])` and `({ sql, args })`.
2. **OpenRouter adaptation cleanly centralizes in `backend/bun_shim.ts` + `backend/llm.ts`:** Because `backend/llm.ts` is the sole caller of `OpenAI` (lines 1, 29-30) and `bun_shim.ts:113-116` intercepts `https://esm.town/v/std/openai`, adapting the OpenAI client with `baseURL: "https://openrouter.ai/api/v1"` and `apiKey: process.env.OPENROUTER_API_KEY` (and switching `MODEL` from `"gpt-5-nano"` to a configurable free OpenRouter model) enables all existing and new LLM calls without leaking secrets into code.
3. **Seeding 10 dummy playbooks + universal rules fits existing `PlaybookRecord` + `playbooks_v2` model:** `backend/seed.ts` and `shared/demo_playbook.ts` already demonstrate idempotent seeding into `playbooks_v2` by `family_id`. Adding 10 typed agreement playbooks + 1 universal-rules playbook (for `"other agreements"`) can reuse `PlaybookRecord` (each with `name`, `summary`/brief description, `agreement_type`, `rules[]`) and be seeded idempotently (or stored as a catalog module + seeded into SQLite).
4. **Requirement (3) (detecting tracked changes & comments) requires OOXML/ZIP inspection, not `mammoth.extractRawText`:** `frontend/fileextract.ts:36-43` uses `mammoth.extractRawText`, which discards OOXML revision markup (`w:ins`, `w:del`, `w:commentReference`, `word/comments.xml`). Therefore, a dedicated script/module operating on the `.docx` archive (or inspecting OOXML XML directly) is required to determine whether an incoming agreement is a counterparty response draft (has track changes or comments) vs. a clean initial draft, and to pass that flag + global-assessment instruction to the processing LLM step.
5. **Existing `shared/counter.ts` + `POST /api/review-counter` is the closest architectural precedent:** The repo already has strict-JSON-schema counterparty review (`COUNTER_SCHEMA`, `buildCounterPrompt`, `repairCounterReview`, `assertCounterReview`), so the new processing pipeline (decision/routing model → track-change/comment detection script → playbook application/review) can follow the exact same pure-`shared/` schema+prompt+repair+assert pattern plus `backend/` execution and `bun test` coverage.

---

## 3. Caveats

- `frontend/steps_intake.tsx` (703 lines), `frontend/steps_review.tsx` (1021 lines), and the full prompt text bodies inside `shared/catalog.ts` (1243 lines) were not read line-by-line; their exports, interfaces, and integration points in `frontend/index.tsx` and `backend/llm.ts` were verified directly.
- `bun run start` was NOT executed during this read-only survey, so `Bun.Transpiler`'s handling of `/** @jsxImportSource https://esm.sh/react@18.2.0 */` in `serveFile` was not runtime-tested.
- Existing tests (`shared/core_test.ts`, `shared/demo_playbook_test.ts`, `frontend/library_api_test.ts`, `frontend/strict_types_test.ts`) are written for `Deno.test` + `jsr:@std/assert@1`, and `deno` is not installed in this VM. New tests should use `bun:test` (runnable via `bun test`).
- `playbook_process.txt` (`/home/antigravity/playbook_process.txt`) is being analyzed by another explorer and was not read here to stay scoped to the repository codebase.

---

## 4. Conclusion

The `playbook-generator` codebase is clean, modular, and cleanly separated into `shared/` (pure types, strict JSON schemas, prompts, repair/assert), `backend/` (Hono routes, SQLite, OpenAI calls, Bun shim), and `frontend/` (React 18.2.0 SPA). To build the next-step playbook processing pipeline on `feat/bun-server-setup`, the architecture requires:

1. **Fix `backend/bun_shim.ts:25-48`** so `sqliteShim.execute` accepts both `(sql: string, args?: any[])` and `({ sql, args })` (matching Val Town's `std/sqlite` API used in `backend/db.ts`).
2. **Adapt OpenAI client for OpenRouter** (`baseURL: "https://openrouter.ai/api/v1"`, `apiKey: OPENROUTER_API_KEY`, configurable free model) in `backend/bun_shim.ts` and/or `backend/llm.ts`, preserving strict JSON schema discipline (`repair` + `assert` + retry).
3. **Add 10 dummy agreement playbooks + universal rules playbook** following the `PlaybookRecord` schema (`shared/types.ts:95-109`), with brief descriptions and titles suitable for the decision/routing model, and idempotent seeding into `playbooks_v2` (following `backend/seed.ts`).
4. **Add the decision/routing model** (pure schema/prompt/repair/assert in `shared/`, LLM call in `backend/`) classifying incoming documents into one of the 10 playbooks, `"other_agreements"` (triggers universal rules), `"other_legal_document"`, or `"not_a_legal_document"`.
5. **Add the revision/comment detection script** (inspecting `.docx` OOXML ZIP entries for `w:ins`, `w:del`, `w:moveFrom`, `w:moveTo`, `word/comments.xml`, etc., rather than `mammoth.extractRawText`) and wire its boolean/metadata result into the processing prompt so drafts with prior changes/comments are assessed globally as counterparty responses to avoid negotiation loops.
6. **Expose HTTP route(s) in `backend/index.http.tsx`** (respecting `limitModelCalls` body-size needs for `.docx` uploads and `protectReads` rules) and wire a frontend processing UI (or CLI/API + UI) following React 18.2.0 pin, no `: any`, and `DESIGN.md` tokens.
7. **Test with `bun test`** (since `deno` is absent in this environment).

---

## 5. Verification Method

1. **Verify `sqliteShim` bug:** Inspect `backend/bun_shim.ts:25-30` (`async execute(sql: string, args: any[] = [])` → `sql.trim()`) vs `backend/db.ts:50-53` (`sqlite.execute({ sql: ..., args: [...] })`). Running `bun -e 'import { ensureDemoPlaybook } from "./backend/seed.ts"; await ensureDemoPlaybook();'` will reproduce `TypeError: sql.trim is not a function`.
2. **Verify OpenAI / OpenRouter config:** Inspect `backend/llm.ts:1,29-30` and `backend/bun_shim.ts:113-116`. Confirm `OPENROUTER_API_KEY` is present in env via `[ -n "$OPENROUTER_API_KEY" ] && echo ok`.
3. **Verify git state & file inventory:** Run `git status`, `git log -n 5 --oneline`, and `wc -l backend/* shared/* frontend/*` in `/home/antigravity/jandira-tech/playbook-generator`.
4. **Invalidation conditions:** Any commit on `feat/bun-server-setup` after `4c2ebe0` modifying `backend/bun_shim.ts`, `backend/llm.ts`, `backend/db.ts`, or `backend/index.http.tsx` would supersede line numbers and bug status reported here.
