# Explorer 2 Handoff (`explorer_http_api`) — M4 HTTP API, `backend/index.http.tsx` Integration & Server Tests

## 1. Codebase Findings

### Existing `backend/index.http.tsx`
- Uses `import { Hono } from "npm:hono"` (mapped in `backend/bun_shim.ts` to the exact same `hono` package object as `import { Hono } from "hono"`, and typed identically in `tests/shared/valtown-shims.d.ts`).
- `app.onError((err, _c) => { throw err; })` is intentionally set per Val Town rules to unwrap unhandled errors. Therefore all expected client errors (`400`, `404`, `409`, `413`) MUST be caught and returned explicitly as `c.json({ error: ... }, status)`.
- **`protectReads(app, () => Deno.env.get("ADMIN_TOKEN"))`** (`backend/auth.ts`):
  - Only registers middleware on `READ_PATHS = ["/api/playbooks", "/api/playbooks/*"]`.
  - Fails closed (`503` when `ADMIN_TOKEN` is unset, `401` on bad/missing Bearer token).
  - Does **not** match `/api/processing/playbooks` or `/api/processing/playbooks/*` — zero conflict.
- **`limitModelCalls(app, ["/api/elicit-brief", "/api/extract", "/api/review-counter", "/api/help"], createLimiter(), 256 * 1024)`** (`backend/ratelimit.ts`):
  - Only registers middleware on those 4 explicit paths.
  - Does **not** touch `/api/reviews` or `/api/processing/*`, so multipart uploads >256 KB will NOT be blocked by it.
- **Exports**: Currently `export default app.fetch;` (used by `backend/server.bun.ts` and Val Town). Must keep `export default app.fetch;` intact; can additionally export `app` (and optionally a helper) for testability and M5 wiring.
- **SQLite & `PLAYBOOK_DB_PATH`**: `backend/bun_shim.ts` lazily checks `process.env.PLAYBOOK_DB_PATH` on each query and reopens the DB if the path changes. Our processing-repos loader in `backend/index.http.tsx` should mirror this exact lazy path-tracking pattern so tests that swap `process.env.PLAYBOOK_DB_PATH` get a fresh, migrated, auto-seeded DB automatically.

### Existing Contracts & Assets (from M1)
- `shared/processing_types.ts`: defines `CatalogPlaybook`, `ReviewRecord`, `CreateReviewResponse` (`{ reviewId: string; status: "queued" }`), `DocxEngine` (`renderPreviewPdf(bytes: Uint8Array): Promise<Uint8Array>`).
- `src/db/processing_schema.sql`: defines `processing_playbooks`, `reviews`, `jobs`, `blobs` with `PRIMARY KEY`, `CHECK`, and `ON DELETE CASCADE` constraints.
- `playbooks/catalog.ts`: exports `getCatalogPlaybooks()` (11 playbooks: 10 specific + `pb-universal-other`), `UNIVERSAL_PLAYBOOK_ID = "pb-universal-other"`, `UNIVERSAL_PLAYBOOK_ALIAS = "default-best-practices"`.
- `shared/catalog.ts`: exports `assertPlaybookRecord(p: PlaybookRecord): void` — reuse this to validate `body.record` in `POST /api/processing/playbooks`.
- `backend/http_util.ts`: exports `readJsonBody<T>(c)` for safe JSON parsing.

---

## 2. Implementation Plan: `src/server/processing-routes.ts`

### Factory Signature & Dependencies
```ts
import { Hono } from "hono";
import type { CatalogPlaybook, CreateReviewResponse, DocxEngine } from "../../shared/processing_types.ts";
import { assertPlaybookRecord } from "../../shared/catalog.ts";
import { UNIVERSAL_PLAYBOOK_ALIAS, UNIVERSAL_PLAYBOOK_ID } from "../../playbooks/catalog.ts";

export const DEFAULT_MAX_UPLOAD_BYTES = 25 * 1024 * 1024; // 25 MB
const MULTIPART_OVERHEAD_BYTES = 64 * 1024; // headroom for Content-Length pre-check
const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

export interface ProcessingRepos {
  playbooks: PlaybooksRepo;
  reviews: ReviewsRepo;
  jobs: JobsRepo;
  blobs: BlobsRepo;
  /** Optional transaction helper from the DB layer for atomic review+blob+job creation. */
  transaction?: <T>(fn: () => T) => T;
}

export interface ProcessingRoutesOptions {
  /** Concrete repos object or lazy getter (used by backend/index.http.tsx to track PLAYBOOK_DB_PATH). */
  repos: ProcessingRepos | (() => ProcessingRepos);
  /** Optional PDF preview renderer; injected in tests/M5. */
  docxEngine?: Pick<DocxEngine, "renderPreviewPdf"> | (() => Promise<Pick<DocxEngine, "renderPreviewPdf">> | Pick<DocxEngine, "renderPreviewPdf">);
  /** Max uploaded file size in bytes (default 25 MB). */
  maxUploadBytes?: number;
}

export function createProcessingRoutes(options: ProcessingRoutesOptions): Hono
```
Resolve `repos` per request via `const getRepos = typeof options.repos === "function" ? options.repos : () => options.repos;`.

### Exact Route Specifications

#### 1. `POST /api/reviews`
- **Pre-check `Content-Length`** (if present and finite): if `contentLength > maxUploadBytes + MULTIPART_OVERHEAD_BYTES`, return `413 { error: "uploaded file exceeds maximum size" }`. (Headroom prevents false 413 when `file.size === maxUploadBytes`.)
- **Parse multipart**: `await c.req.formData()` in `try/catch`; on throw, return `400 { error: "expected multipart/form-data body" }`.
- **Validate `file`**:
  - `const file = formData.get("file");`
  - Must be `file instanceof File`. Otherwise return `400 { error: "missing file field" }`.
  - Sanitize filename: `const fileName = file.name.split(/[\\/]/).pop()?.trim() || "";`
  - Check extension (case-insensitive):
    - `.docx` → `kind = "docx"`
    - `.pdf` → `kind = "pdf"`
    - Anything else → `400 { error: "unsupported file extension; expected .docx or .pdf" }`.
  - Size checks:
    - `file.size === 0` → `400 { error: "uploaded file is empty" }`.
    - `file.size > maxUploadBytes` → `413 { error: "uploaded file exceeds maximum size" }`.
- **Validate optional `playbookId`** (BEFORE inserting any DB rows):
  - `const rawPlaybookId = formData.get("playbookId");`
  - If `rawPlaybookId !== null && typeof rawPlaybookId !== "string"` → `400 { error: "invalid playbookId" }`.
  - `const trimmed = typeof rawPlaybookId === "string" ? rawPlaybookId.trim() : "";`
  - If `trimmed === ""`:
    - `selectionMode = "auto"`, `resolvedPlaybookId = null`.
  - Else:
    - Normalize alias: `const lookupId = trimmed === UNIVERSAL_PLAYBOOK_ALIAS ? UNIVERSAL_PLAYBOOK_ID : trimmed;`
    - Look up via `repos.playbooks.getById(lookupId)`.
    - If not found → return `400 { error: `unknown playbookId: ${trimmed}` }` (NO rows created in `reviews`, `jobs`, or `blobs`).
    - If found → `selectionMode = "manual"`, `resolvedPlaybookId = found.id`.
- **Read bytes & re-verify size**:
  - `const bytes = new Uint8Array(await file.arrayBuffer());`
  - If `bytes.byteLength === 0` → `400`.
  - If `bytes.byteLength > maxUploadBytes` → `413`.
- **Atomic Persistence** (wrapped in `repos.transaction?.(...)` if provided):
  - `const reviewId = crypto.randomUUID();`
  - `const jobId = crypto.randomUUID();`
  - `repos.reviews.create({ id: reviewId, file_name: fileName, kind, playbook_id: resolvedPlaybookId, selection_mode: selectionMode, status: "queued" });`
  - `repos.blobs.put(reviewId, "input", bytes);`
  - `repos.jobs.enqueue({ id: jobId, review_id: reviewId });` (status `"queued"`, attempts `0`).
- **Response**: `202` JSON matching `CreateReviewResponse`: `{ reviewId, status: "queued" }`.

#### 2. `GET /api/reviews`
- Calls `repos.reviews.list()` (returns `ReviewRecord[]` ordered newest first: `ORDER BY created_at DESC, rowid DESC`).
- Returns `200` JSON: `ReviewRecord[]`.

#### 3. `GET /api/reviews/:id`
- Calls `repos.reviews.getById(c.req.param("id"))`.
- Not found → `404 { error: "review not found" }`.
- Found → `200` JSON: `ReviewRecord`.

#### 4. `GET /api/reviews/:id/docx`
- Look up review via `repos.reviews.getById(id)`. Not found → `404 { error: "review not found" }`.
- If `review.status !== "done"` → `409 { error: "review is not complete", status: review.status }`.
- Look up output blob via `repos.blobs.get(id, "output")`.
- If `!bytes` → `409 { error: "review has no output docx", outcome: review.outcome }` (covers `skipped_non_agreement` and `rejected_not_legal`).
- Build safe ASCII download filename: strip `.docx`/`.pdf` extension, strip quotes/newlines/path chars (`[^a-zA-Z0-9._-]`), append `-redlined.docx`.
- Return `200` `new Response(bytes, { status: 200, headers: { "Content-Type": DOCX_MIME, "Content-Disposition": `attachment; filename="${safeName}"`, "Content-Length": String(bytes.byteLength), "Cache-Control": "no-store" } })`.

#### 5. `GET /api/reviews/:id/preview.pdf`
- Look up review via `repos.reviews.getById(id)`. Not found → `404 { error: "review not found" }`.
- If `review.status !== "done"` → `409 { error: "review is not complete", status: review.status }`.
- Look up output blob via `repos.blobs.get(id, "output")`. If `!docxBytes` → `409 { error: "review has no output docx", outcome: review.outcome }`.
- Obtain renderer:
  - Use `options.docxEngine` if provided (calling function if lazy).
  - If omitted, lazy-load `jubarte-wasm/node` `docxToPdf` as default renderer (already installed and verified in M1), or return `503 { error: "preview renderer unavailable" }` if unavailable.
- Render `const pdfBytes = await engine.renderPreviewPdf(docxBytes);`.
- Return `200` `new Response(pdfBytes, { status: 200, headers: { "Content-Type": "application/pdf", "Content-Disposition": 'inline; filename="preview.pdf"', "Content-Length": String(pdfBytes.byteLength), "Cache-Control": "no-store" } })`.

#### 6. `GET /api/processing/playbooks`
- Calls `repos.playbooks.list()`.
- Returns `200` JSON: `CatalogPlaybook[]`.

#### 7. `GET /api/processing/playbooks/:id`
- Normalize `"default-best-practices"` → `"pb-universal-other"` (also supported inside `PlaybooksRepo.getById`).
- Calls `repos.playbooks.getById(id)`.
- Not found → `404 { error: "playbook not found" }`.
- Found → `200` JSON: `CatalogPlaybook`.

#### 8. `POST /api/processing/playbooks`
- Parse JSON safely (try/catch `c.req.json()`, return `400 { error: "invalid JSON body" }` on error).
- Validate `CatalogPlaybook` body:
  - Must be a non-null plain object.
  - `id`: non-empty trimmed string matching `/^[a-zA-Z0-9._-]{1,128}$/`.
  - `title`: non-empty trimmed string.
  - `description`: non-empty trimmed string.
  - `isUniversal`: `typeof body.isUniversal === "boolean"` (reject non-boolean with `400`).
  - `version`: `typeof body.version === "number" && Number.isInteger(body.version) && body.version >= 1`.
  - `record`: validate via `assertPlaybookRecord(body.record)` in `try/catch` → on error return `400 { error: err.message }`.
- Upsert via `repos.playbooks.upsert(playbook)`.
- Return `201` JSON: the upserted `CatalogPlaybook`.

---

## 3. Integration Plan: `backend/index.http.tsx`

1. **Lazy DB + Auto-Seeding Helper**:
   - Create a small lazy getter (in `backend/index.http.tsx` or `src/db/repo/index.ts`):
     ```ts
     let cachedPath: string | null = null;
     let cachedRepos: ProcessingRepos | null = null;
     let cachedDb: Database | null = null;

     function getDefaultProcessingRepos(): ProcessingRepos {
       const targetPath = process.env.PLAYBOOK_DB_PATH || join(ROOT_DIR, "playbook.sqlite");
       if (!cachedRepos || cachedPath !== targetPath) {
         if (cachedDb) {
           try { cachedDb.close(); } catch { /* ignore */ }
         }
         const db = openProcessingDb(targetPath); // WAL, foreign_keys=ON, busy_timeout=5000, applies processing_schema.sql
         const repos = createProcessingRepos(db);
         seedCatalogPlaybooks(repos.playbooks); // idempotent INSERT OR IGNORE for all 11 catalog playbooks
         cachedDb = db;
         cachedRepos = repos;
         cachedPath = targetPath;
       }
       return cachedRepos;
     }
     ```
   - Using `INSERT OR IGNORE` (or `seedCatalogPlaybooks` checking existence / `ON CONFLICT DO NOTHING`) ensures idempotency on first access without clobbering user-updated playbooks.
   - Because `getDefaultProcessingRepos` checks `process.env.PLAYBOOK_DB_PATH` on each request, tests that set a temp `PLAYBOOK_DB_PATH` get an isolated, schema-initialized, 11-playbook-seeded DB automatically.
2. **Mounting**:
   - After existing route registrations in `backend/index.http.tsx` (or right before `export default app.fetch`), mount:
     ```ts
     const processingRoutes = createProcessingRoutes({
       repos: getDefaultProcessingRepos,
     });
     app.route("/", processingRoutes);
     ```
   - **Zero impact on existing routes**:
     - `/`, `/frontend/*`, `/shared/*`, `/api/mode`, `/api/demo-playbook`, `/api/elicit-brief`, `/api/extract`, `/api/review-counter`, `/api/submit`, `/api/help`, `/api/playbooks`, `/api/playbooks/family/:familyId`, `/api/playbooks/:id` are completely untouched.
   - **Zero impact on `limitModelCalls` (256 KB cap)**:
     - `limitModelCalls` only binds to `["/api/elicit-brief", "/api/extract", "/api/review-counter", "/api/help"]`, so `POST /api/reviews` multipart uploads bypass it cleanly.
   - **Zero impact on `ADMIN_TOKEN` guard**:
     - `protectReads` only binds to `["/api/playbooks", "/api/playbooks/*"]`, so `/api/playbooks*` stays protected while `/api/processing/playbooks*` is publicly readable/writable.
3. **Exports**:
   - Keep `export default app.fetch;` unchanged for `backend/server.bun.ts` and Val Town.
   - Add `export { app, getDefaultProcessingRepos };` so tests and M5 (`backend/server.bun.ts`) can access the Hono instance and shared repos cleanly.

---

## 4. Test Plan

### A. `tests/server/reviews.test.ts`
1. **DOCX upload (auto mode)**: `POST /api/reviews` with `fixtures/small.docx` and no `playbookId` → `202 { reviewId, status: "queued" }`; verify `reviews` row (`kind: "docx"`, `selection_mode: "auto"`, `playbook_id: null`, `status: "queued"`), `jobs` row (`status: "queued"`, `attempts: 0`), and `blobs` (`role: "input"`) byte-identical to `fixtures/small.docx`.
2. **PDF upload (manual mode)**: `POST /api/reviews` with `fixtures/text.pdf` and `playbookId: "pb-mutual-nda"` → `202`, `kind: "pdf"`, `selection_mode: "manual"`, `playbook_id: "pb-mutual-nda"`.
3. **Alias resolution**: `POST /api/reviews` with `playbookId: "default-best-practices"` → `202`, `selection_mode: "manual"`, `playbook_id: "pb-universal-other"`.
4. **Unknown `playbookId`**: `POST /api/reviews` with `playbookId: "nonexistent"` → `400`, assert **0** rows in `reviews`, `jobs`, `blobs`.
5. **Invalid uploads**: missing `file` → `400`; unsupported extension (`.txt`) → `400`; 0-byte `.docx` → `400`; non-multipart JSON body → `400`; all leave 0 rows created.
6. **Oversized upload (`413`)**: with `maxUploadBytes: 1024`, 2048-byte `.docx` → `413` and 0 rows created; exact 1024-byte `.docx` → `202`.
7. **Listing & retrieval**: `GET /api/reviews` returns `200` newest-first array; `GET /api/reviews/:id` returns `200` `ReviewRecord`; `GET /api/reviews/unknown-id` returns `404`.
8. **Mounted `backend/index.http.tsx` integration**:
   - Upload a 300 KB `.docx` (> 256 KB `limitModelCalls` cap) to `POST /api/reviews` on the full `backend/index.http.tsx` app → `202` (verifies `limitModelCalls` does not block uploads).
   - Smoke check existing `/api/mode` → `200` and `/` → `200`.

### B. `tests/server/results.test.ts`
Uses `createProcessingRoutes` with a stub `docxEngine.renderPreviewPdf` returning deterministic `%PDF-1.4\n...` bytes and recording calls.
1. **`done` review with output blob**:
   - `GET /api/reviews/:id/docx` → `200`, `Content-Type: application/vnd.openxmlformats-officedocument.wordprocessingml.document`, `Content-Disposition` attachment with `.docx`, exact stored bytes.
   - `GET /api/reviews/:id/preview.pdf` → `200`, `Content-Type: application/pdf`, bytes start with `%PDF-` and match stub output; stub received the stored output DOCX bytes.
2. **`queued` / `running` / `failed` review**:
   - `GET /api/reviews/:id/docx` → `409`.
   - `GET /api/reviews/:id/preview.pdf` → `409`.
3. **`done` review without output blob** (`outcome: "skipped_non_agreement"` or `"rejected_not_legal"`):
   - `GET /api/reviews/:id/docx` → `409`.
   - `GET /api/reviews/:id/preview.pdf` → `409`.
4. **Unknown review ID**:
   - `GET /api/reviews/does-not-exist/docx` → `404`.
   - `GET /api/reviews/does-not-exist/preview.pdf` → `404`.

### C. `tests/server/playbooks.test.ts`
1. **Auto-seed on first access**:
   - Against a fresh temp `PLAYBOOK_DB_PATH`, `GET /api/processing/playbooks` on `backend/index.http.tsx` returns `200` with all 11 catalog playbooks (10 specific + `pb-universal-other`); repeated call still returns 11.
2. **Lookup & alias**:
   - `GET /api/processing/playbooks/pb-mutual-nda` → `200` `CatalogPlaybook`.
   - `GET /api/processing/playbooks/default-best-practices` → `200` returning `pb-universal-other`.
   - `GET /api/processing/playbooks/unknown-pb` → `404`.
3. **`POST /api/processing/playbooks`**:
   - Valid `CatalogPlaybook` → `201`, persisted and retrievable via `GET`.
   - Upsert same `id` with bumped `version` → `201`, updated.
   - Invalid JSON, missing `id`/`title`/`description`, invalid `version`, or `record` failing `assertPlaybookRecord` → `400`.
4. **`ADMIN_TOKEN` guard preservation** (on `backend/index.http.tsx`):
   - `ADMIN_TOKEN` unset: `GET /api/playbooks` → `503`; `GET /api/processing/playbooks` → `200`.
   - `ADMIN_TOKEN` set: `GET /api/playbooks` without token → `401`; with wrong token → `401`; with matching Bearer token → `200`; `GET /api/processing/playbooks` without token → `200`.
5. **5,000-row `EXPLAIN QUERY PLAN` & p95 latency check**:
   - Seed a temp file-backed SQLite DB with 5,000 playbooks.
   - Run `EXPLAIN QUERY PLAN SELECT id, title, description, is_universal, version, json FROM processing_playbooks WHERE id = ?` and assert output contains `SEARCH` using primary key/autoindex and does **not** contain `SCAN`.
   - After 200 warm-up calls, measure 1,000 in-process `GET /api/processing/playbooks/:id` requests on random IDs and assert `p95 < 50 ms`.
