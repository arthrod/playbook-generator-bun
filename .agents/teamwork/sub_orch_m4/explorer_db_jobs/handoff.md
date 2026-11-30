# Explorer 1 (`explorer_db_jobs`) Handoff — Persistence, Seeder & Job Worker (M4)

## 1. Inspected Files & Key Findings

- **[`src/db/processing_schema.sql`](file:///home/antigravity/jandira-tech/playbook-generator/src/db/processing_schema.sql)** (frozen in M1):
  - 4 tables coexisting with `playbooks_v2` in `playbook.sqlite`:
    - `processing_playbooks(id TEXT PRIMARY KEY, title TEXT NOT NULL, description TEXT NOT NULL, is_universal INTEGER NOT NULL DEFAULT 0 CHECK(is_universal IN (0, 1)), version INTEGER NOT NULL DEFAULT 1, json TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')))`
    - `reviews(id TEXT PRIMARY KEY, file_name TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('docx', 'pdf')), playbook_id TEXT, selection_mode TEXT NOT NULL CHECK(selection_mode IN ('manual', 'auto')), status TEXT NOT NULL CHECK(status IN ('queued', 'running', 'done', 'failed')), outcome TEXT CHECK(outcome IS NULL OR outcome IN ('redlined', 'skipped_non_agreement', 'rejected_not_legal', 'failed')), classification_json TEXT, prior_draft_json TEXT, general_comment TEXT, warnings_json TEXT NOT NULL DEFAULT '[]', skipped_ops_json TEXT NOT NULL DEFAULT '[]', error TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')))`
    - `jobs(id TEXT PRIMARY KEY, review_id TEXT NOT NULL REFERENCES reviews(id) ON DELETE CASCADE, status TEXT NOT NULL CHECK(status IN ('queued', 'running', 'done', 'failed')), attempts INTEGER NOT NULL DEFAULT 0, lease_until INTEGER, error TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')))`
    - `blobs(review_id TEXT NOT NULL REFERENCES reviews(id) ON DELETE CASCADE, role TEXT NOT NULL CHECK(role IN ('input', 'output')), bytes BLOB NOT NULL, PRIMARY KEY (review_id, role))`
  - 5 indexes: `idx_jobs_status_lease(status, lease_until)`, `idx_jobs_review_id(review_id)`, `idx_reviews_created_at(created_at DESC)`, `idx_reviews_status(status)`, `idx_processing_playbooks_universal(is_universal)`.
- **[`shared/processing_types.ts`](file:///home/antigravity/jandira-tech/playbook-generator/shared/processing_types.ts)** (frozen in M1):
  - Exports `CatalogPlaybook`, `DecisionCatalogSummary`, `ClassificationResult`, `PriorDraftAssessment`, `ReviewStatus`, `ReviewOutcome`, `SkippedOp`, `ReviewRecord`, `DocxEngine`, `CreateReviewResponse`, etc.
  - **Mismatch / Gap**: `JobRecord` and `JobStatus` are **not** defined in `shared/processing_types.ts`. Define and export them in `src/db/repo/jobs.ts` and re-export from `src/db/repo/index.ts` (do not touch frozen M1 contracts).
- **[`playbooks/catalog.ts`](file:///home/antigravity/jandira-tech/playbook-generator/playbooks/catalog.ts)**:
  - Exports `UNIVERSAL_PLAYBOOK_ID = "pb-universal-other"`, `UNIVERSAL_PLAYBOOK_ALIAS = "default-best-practices"`, `getCatalogPlaybooks()` (11 playbooks: 10 specific + 1 universal), `getCatalogPlaybookById(id)`, `getDecisionCatalogSummaries()`, `playbookRecordToRedlineRules(pb)`.
- **[`backend/bun_shim.ts`](file:///home/antigravity/jandira-tech/playbook-generator/backend/bun_shim.ts)** & **[`backend/db.ts`](file:///home/antigravity/jandira-tech/playbook-generator/backend/db.ts)**:
  - `bun_shim.ts` opens `process.env.PLAYBOOK_DB_PATH || join(ROOT_DIR, "playbook.sqlite")` with `PRAGMA journal_mode = WAL;` and `PRAGMA busy_timeout = 5000;`.
- **[`tsconfig.json`](file:///home/antigravity/jandira-tech/playbook-generator/tsconfig.json)** & **[`package.json`](file:///home/antigravity/jandira-tech/playbook-generator/package.json)**:
  - Strict TS (`"strict": true`, `"allowImportingTsExtensions": true`, `"moduleResolution": "bundler"`, `"noEmit": true`).
  - Typecheck via `bun run typecheck` (`bun x tsc --noEmit`; note `bunx` is not on PATH).
  - Tests via `bun test <path>` using `bun:test` (`describe`, `it`, `expect`, `beforeAll`, `afterAll`).

---

## 2. Implementation Plan

### 2.1 `src/db/repo/db.ts` — Connection, PRAGMAs & Schema Init

- **Exports**:
  - `getDefaultDbPath(): string` — returns `process.env.PLAYBOOK_DB_PATH || join(REPO_ROOT, "playbook.sqlite")` (matching `backend/bun_shim.ts` so `playbooks_v2` and processing tables share the same DB file).
  - `initProcessingSchema(db: Database): Database` — applies PRAGMAs and runs `src/db/processing_schema.sql` idempotently.
  - `openProcessingDb(dbOrPath?: string | Database): Database`:
    - If `dbOrPath instanceof Database`: calls `initProcessingSchema(dbOrPath)` and returns it.
    - Otherwise resolves `const target = dbOrPath ?? getDefaultDbPath()`.
    - Opens `target === ":memory:" ? new Database(":memory:") : new Database(target, { create: true })`.
    - Calls `initProcessingSchema(db)` and returns `db`.
- **Exact PRAGMAs** (executed in order):
  ```sql
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  PRAGMA busy_timeout = 5000;
  ```
  *(On `:memory:`, SQLite safely returns `"memory"` for `journal_mode = WAL` without throwing.)*
- **Schema loading**:
  - Load `join(import.meta.dir, "..", "processing_schema.sql")` via `readFileSync(..., "utf8")` (cached at module level) and execute `db.exec(schemaSql)`.

---

### 2.2 `src/db/repo/playbooks.ts` — `PlaybooksRepo`

- **Row shape**:
  ```ts
  interface PlaybookDbRow {
    id: string;
    title: string;
    description: string;
    is_universal: number;
    version: number;
    json: string;
    created_at: string;
  }
  ```
- **Serialization / Deserialization**:
  - Store `JSON.stringify(pb)` (full `CatalogPlaybook`) in `processing_playbooks.json` so both `JSON.parse(row.json) as CatalogPlaybook` (AC-4.3) and `rowToCatalogPlaybook(row)` work cleanly.
  - In `rowToCatalogPlaybook(row)`: parse `row.json`; if parsed object has `.record`, use `parsed.record`, else fall back to `parsed as PlaybookRecord`. Always hydrate top-level fields (`id`, `title`, `description`, `isUniversal: row.is_universal === 1`, `version`) from the table columns.
- **Alias resolution**:
  - `getById(id)` and `exists(id)`: query exact `WHERE id = ? LIMIT 1` first (primary-key index lookup: `SEARCH processing_playbooks USING INDEX sqlite_autoindex_processing_playbooks_1 (id=?)` — satisfies AC-4.6!). If not found and `id === UNIVERSAL_PLAYBOOK_ALIAS` (`"default-best-practices"`), retry with `UNIVERSAL_PLAYBOOK_ID` (`"pb-universal-other"`).
- **Prepared statements & methods**:
  - `upsert(pb: CatalogPlaybook): CatalogPlaybook` — `INSERT INTO processing_playbooks (id, title, description, is_universal, version, json) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET title = excluded.title, description = excluded.description, is_universal = excluded.is_universal, version = excluded.version, json = excluded.json`
  - `upsertMany(playbooks: readonly CatalogPlaybook[]): number` — wraps `upsert` in `db.transaction(...)` (inserts 5,000 rows in <100ms).
  - `getById(id: string): CatalogPlaybook | null`
  - `exists(id: string): boolean`
  - `getUniversal(): CatalogPlaybook | null` — `WHERE is_universal = 1 ORDER BY created_at ASC, rowid ASC LIMIT 1`
  - `list(opts?: { limit?: number; offset?: number }): CatalogPlaybook[]` — `ORDER BY is_universal ASC, id ASC` (apply `LIMIT ? OFFSET ?` when provided).
  - `listDecisionSummaries(): DecisionCatalogSummary[]` — `SELECT id, title, description FROM processing_playbooks WHERE is_universal = 0 ORDER BY id ASC` (no JSON parsing overhead).
  - `count(): number` — `SELECT COUNT(*) AS count FROM processing_playbooks`.
  - `delete(id: string): boolean` — `DELETE FROM processing_playbooks WHERE id = ?`.
  - `seedDefaults(): number` — calls `this.upsertMany(getCatalogPlaybooks())`.

---

### 2.3 `src/db/repo/reviews.ts` — `ReviewsRepo`

- **Input / Patch types**:
  ```ts
  export interface CreateReviewInput {
    id?: string;
    file_name: string;
    kind: "docx" | "pdf";
    playbook_id?: string | null;
    selection_mode?: "manual" | "auto";
    status?: ReviewStatus;
    warnings?: string[];
  }

  export interface UpdateReviewPatch {
    playbook_id?: string | null;
    status?: ReviewStatus;
    outcome?: ReviewOutcome | null;
    classification?: ClassificationResult | null;
    prior_draft?: PriorDraftAssessment | null;
    general_comment?: string | null;
    warnings?: string[];
    skipped_ops?: SkippedOp[];
    error?: string | null;
  }
  ```
- **JSON column mapping**:
  - `classification_json` ↔ `classification: ClassificationResult | null`
  - `prior_draft_json` ↔ `prior_draft: PriorDraftAssessment | null`
  - `warnings_json` ↔ `warnings: string[]` (safe parse fallback `[]`)
  - `skipped_ops_json` ↔ `skipped_ops: SkippedOp[]` (safe parse fallback `[]`)
- **Ordering gotcha**:
  - SQLite `datetime('now')` has 1-second granularity. Use `ORDER BY created_at DESC, rowid DESC` in `list()` so newest-first order is deterministic even for rapid back-to-back inserts within the same second.
- **Methods**:
  - `create(input: CreateReviewInput): ReviewRecord` — defaults `id = crypto.randomUUID()`, `playbook_id = null`, `selection_mode = playbook_id ? "manual" : "auto"`, `status = "queued"`, `warnings = []`.
  - `getById(id: string): ReviewRecord | null`
  - `list(opts?: { limit?: number; offset?: number; status?: ReviewStatus }): ReviewRecord[]`
  - `update(id: string, patch: UpdateReviewPatch): ReviewRecord | null` — dynamically updates only keys where `patch[k] !== undefined` (preserving ability to explicitly clear nullable fields with `null`), always sets `updated_at = datetime('now')`.
  - `markRunning(id: string): ReviewRecord | null` — sets `status = 'running'`, `error = null`.
  - `markDone(id: string, result: { outcome: ReviewOutcome; playbook_id?: string | null; classification?: ClassificationResult | null; prior_draft?: PriorDraftAssessment | null; general_comment?: string | null; warnings?: string[]; skipped_ops?: SkippedOp[] }): ReviewRecord | null`
  - `markFailed(id: string, error: string): ReviewRecord | null` — sets `status = 'failed'`, `outcome = 'failed'`, `error`.
  - `delete(id: string): boolean` (cascades to `jobs` and `blobs` via FK).

---

### 2.4 `src/db/repo/jobs.ts` — `JobsRepo` & Atomic `claimNext`

- **Exported types**:
  ```ts
  export type JobStatus = "queued" | "running" | "done" | "failed";

  export interface JobRecord {
    id: string;
    review_id: string;
    status: JobStatus;
    attempts: number;
    lease_until: number | null;
    error: string | null;
    created_at: string;
    updated_at: string;
  }
  ```
- **Atomic `claimNext(leaseMs: number, opts?: { now?: number; maxAttempts?: number }): JobRecord | null`**:
  - Uses `db.transaction(() => { ... }).immediate()` (`BEGIN IMMEDIATE`) so two concurrent workers—even across **separate `Database` connections** to the same WAL-mode file—never race or double-claim.
  - Inside the `IMMEDIATE` transaction (`const now = opts?.now ?? Date.now(); const maxAttempts = opts?.maxAttempts ?? 3; const leaseUntil = now + leaseMs;`):
    1. **Expire exhausted stale leases** (prevents a crashed final attempt from lingering in `running` forever):
       ```sql
       UPDATE jobs
       SET status = 'failed',
           lease_until = NULL,
           error = COALESCE(error, 'Lease expired after max attempts'),
           updated_at = datetime('now')
       WHERE status = 'running'
         AND lease_until IS NOT NULL
         AND lease_until <= ?
         AND attempts >= ?
       ```
    2. **Atomically claim oldest eligible job** (`ORDER BY created_at ASC, rowid ASC` for deterministic FIFO):
       ```sql
       UPDATE jobs
       SET status = 'running',
           attempts = attempts + 1,
           lease_until = ?,
           updated_at = datetime('now')
       WHERE id = (
         SELECT id FROM jobs
         WHERE (
           status = 'queued'
           OR (status = 'running' AND lease_until IS NOT NULL AND lease_until <= ?)
         )
         AND attempts < ?
         ORDER BY created_at ASC, rowid ASC
         LIMIT 1
       )
       RETURNING id, review_id, status, attempts, lease_until, error, created_at, updated_at
       ```
- **Other methods**:
  - `enqueue(reviewId: string, id?: string): JobRecord` — inserts `(id ?? crypto.randomUUID(), reviewId, 'queued', 0, NULL, NULL)`.
  - `getById(id: string): JobRecord | null`
  - `getByReviewId(reviewId: string): JobRecord | null` — `ORDER BY created_at DESC, rowid DESC LIMIT 1`.
  - `list(opts?: { status?: JobStatus; limit?: number }): JobRecord[]`
  - `complete(jobId: string): JobRecord | null` — sets `status = 'done'`, `lease_until = NULL`, `error = NULL`, `updated_at = datetime('now')` with `RETURNING *`.
  - `failAttempt(jobId: string, errorMessage: string, maxAttempts = 3): JobRecord | null` — single atomic SQL statement:
    ```sql
    UPDATE jobs
    SET status = CASE WHEN attempts >= ? THEN 'failed' ELSE 'queued' END,
        lease_until = NULL,
        error = ?,
        updated_at = datetime('now')
    WHERE id = ?
    RETURNING id, review_id, status, attempts, lease_until, error, created_at, updated_at
    ```
  - `extendLease(jobId: string, leaseMs: number, now?: number): boolean` — updates `lease_until = (now ?? Date.now()) + leaseMs` where `id = ? AND status = 'running'`.

---

### 2.5 `src/db/repo/blobs.ts` — `BlobsRepo`

- **Type**: `export type BlobRole = "input" | "output";`
- **Methods**:
  - `put(reviewId: string, role: BlobRole, bytes: Uint8Array): void` — `INSERT INTO blobs (review_id, role, bytes) VALUES (?, ?, ?) ON CONFLICT(review_id, role) DO UPDATE SET bytes = excluded.bytes`.
  - `get(reviewId: string, role: BlobRole): Uint8Array | null` — returns `row ? new Uint8Array(row.bytes) : null` (normalizes `Buffer` → pure `Uint8Array` so `bun:test` equality checks never trip on Buffer vs Uint8Array).
  - `has(reviewId: string, role: BlobRole): boolean`
  - `delete(reviewId: string, role?: BlobRole): number`

---

### 2.6 `src/db/repo/index.ts` — Factory & Barrel

- Re-export all classes, functions, and types from `./db.ts`, `./playbooks.ts`, `./reviews.ts`, `./jobs.ts`, `./blobs.ts`.
- Export `ProcessingRepos` interface and `createRepos(dbOrPath?: string | Database): ProcessingRepos`:
  - Opens/initializes DB via `openProcessingDb(dbOrPath)`.
  - Instantiates `{ db, playbooks, reviews, jobs, blobs }`.
  - Provides `createReviewWithJob(input: CreateReviewInput, inputBytes: Uint8Array): { review: ReviewRecord; job: JobRecord }` wrapped in a single `db.transaction(...)` so uploads never leave partial rows without a blob or job.
  - Provides `close(): void` (closes `db` if owned by `createRepos`, or always closes `db` when called explicitly).

---

### 2.7 `scripts/seed-playbooks.ts` — Idempotent Seeder (10+1 & Optional N-Scale)

- **Exported helper**: `seedPlaybooks(dbOrPath?: string | Database, targetCount?: number): { seeded: number; total: number; dbPath: string }`
  - Opens DB via `openProcessingDb(dbOrPath)` (respecting `process.env.PLAYBOOK_DB_PATH`).
  - Loads all 11 real catalog playbooks via `getCatalogPlaybooks()`.
  - If `targetCount` is omitted: upserts all 11 catalog playbooks (`pb-mutual-nda` .. `pb-ma-apa` + `pb-universal-other`).
  - If `targetCount` is provided (positive integer, e.g. `5000`):
    - If `targetCount <= catalog.length`: upserts `catalog.slice(0, targetCount)`.
    - If `targetCount > catalog.length`: upserts all 11 catalog playbooks + `targetCount - 11` deterministic synthetic playbooks (`pb-synthetic-0001` .. `pb-synthetic-${pad(N-11)}`).
    - **Synthetic template strategy**: Clone from the 10 non-universal real catalog playbooks round-robin (`const base = specificCatalog[i % specificCatalog.length]`), setting unique `id`, `title: "${base.title} (Variant #${idx})"`, `description`, `isUniversal: false`, `version: 1`, and `record: { ...base.record, name: "..." }`. Because all 10 base playbooks already pass `assertPlaybookRecord` and have zero SaaS leakage on non-SaaS agreements, every synthetic row's `json` parses cleanly as a valid `CatalogPlaybook` and passes `assertPlaybookRecord`.
  - Runs `playbooks.upsertMany(batch)` inside a single transaction (idempotent: running `seed-playbooks.ts 5000` twice leaves `count() === 5000`).
- **CLI entrypoint** (`if (import.meta.main)`):
  - Parses optional `process.argv[2]`: if present, must be a positive integer (exit 1 with stderr error if invalid, e.g. `NaN` or `<= 0`).
  - Calls `seedPlaybooks(undefined, parsedCount)`, logs a concise summary to stdout, closes DB, exits 0.

---

### 2.8 `src/jobs/worker.ts` — `JobWorker`

- **Options**:
  ```ts
  export type JobHandler = (reviewId: string, job: JobRecord) => Promise<void>;

  export interface JobWorkerOptions {
    jobs: JobsRepo;
    reviews?: ReviewsRepo;
    handler: JobHandler;
    pollIntervalMs?: number; // default: 250
    leaseMs?: number;        // default: 60_000
    maxAttempts?: number;    // default: 3
    now?: () => number;      // default: () => Date.now()
    onError?: (err: unknown, job: JobRecord) => void;
  }
  ```
- **Methods**:
  - `runOnce(): Promise<JobRecord | null>`:
    1. Claims next job via `jobs.claimNext(leaseMs, { now: now(), maxAttempts })`. Returns `null` if none eligible.
    2. Awaits `handler(job.review_id, job)`.
    3. On resolve: calls `jobs.complete(job.id)` and returns updated `JobRecord`.
    4. On reject: extracts `err instanceof Error ? err.message : String(err)`, calls `jobs.failAttempt(job.id, msg, maxAttempts)`. If resulting `status === "failed"` and `reviews` repo was provided, calls `reviews.markFailed(job.review_id, msg)`. Invokes `onError?.(err, updated)`. Returns updated `JobRecord`.
  - `start(): void`: idempotent; starts background async poll loop. Drains immediately while `runOnce()` returns non-null; sleeps `pollIntervalMs` when idle using an abortable timer.
  - `stop(): Promise<void>`: sets `running = false`, clears any pending sleep timer immediately, and awaits the active loop promise so any in-flight handler completes gracefully before `stop()` resolves.
  - `isRunning(): boolean`.

---

### 2.9 `tests/jobs/lease.test.ts` — Test Matrix (AC-4.2)

1. **Success path**: Enqueues review + job → `worker.runOnce()` → handler runs once → job `status === "done"`, `attempts === 1`, `lease_until === null`, `error === null`.
2. **Retry limit (exact 3 attempts)**: Handler always throws `"permanent failure"` → 1st & 2nd `runOnce()` leave `status === "queued"` with `attempts` 1 & 2 and `error === "permanent failure"`; 3rd `runOnce()` sets `status === "failed"`, `attempts === 3`, `error === "permanent failure"`, `lease_until === null`, and marks `reviews.status === "failed"`; 4th `runOnce()` returns `null` (handler called **exactly 3 times**).
3. **Transient failure then success**: Handler fails on attempt 1, succeeds on attempt 2 → `status === "done"`, `attempts === 2`, `error === null`.
4. **Stale lease recovery (injectable clock)**:
   - Claim job at `t = 1000` with `leaseMs = 50` (`lease_until = 1050`), simulate crash (do not complete/fail).
   - At `t = 1020`, second worker's `runOnce()` returns `null`.
   - At `t = 1060`, second worker's `runOnce()` reclaims the job, runs handler, and marks `status === "done"`, `attempts === 2`.
   - Also verify a stale lease at `attempts === 3` transitions to `status === "failed"` without running a 4th time.
5. **Two concurrent workers never double-execute**:
   - Temp file-backed SQLite DB (`mkdtempSync`) opened via **two separate `Database` connections** (`createRepos(dbPath)` × 2).
   - Enqueue 10 jobs; start two `JobWorker`s (`pollIntervalMs: 5`) concurrently with a 10ms async handler tracking `inFlightPerJob` and `executedJobIds`.
   - Assert zero overlap (`maxInFlightPerJob === 1`), `executedJobIds.length === 10`, `new Set(executedJobIds).size === 10`, all 10 jobs `status === "done"` with `attempts === 1`.
   - Graceful `await Promise.all([w1.stop(), w2.stop()])` + cleanup in `finally`.

---

## 3. Gotchas & Invariants to Watch During Implementation

1. **Table name is `processing_playbooks`** (not `playbooks`), matching `src/db/processing_schema.sql` and coexisting with `playbooks_v2`.
2. **Never modify `shared/processing_types.ts` or `src/db/processing_schema.sql`** — both are M1 frozen contracts.
3. **Use `tx.immediate()`** in `JobsRepo.claimNext` so multi-connection WAL access never hits read-to-write upgrade races.
4. **Always normalize BLOB reads** to `new Uint8Array(row.bytes)` in `BlobsRepo.get()`.
5. **Deterministic tie-breaking**: `ORDER BY created_at DESC, rowid DESC` for `ReviewsRepo.list()` and `ORDER BY created_at ASC, rowid ASC` for `JobsRepo.claimNext()`.
6. **TypeScript strictness**: zero `: any`, explicit return types and DB row interfaces, run `bun run typecheck` (`bun x tsc --noEmit`).
