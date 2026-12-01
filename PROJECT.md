# Project: Playbook Generator — Document Processing & Counterparty-Turn Redlining Pipeline

## Architecture

`playbook-generator` (`/home/antigravity/jandira-tech/playbook-generator`, branch `feat/bun-server-setup`) is a Bun + Hono + `bun:sqlite` + React 18.2.0 application that creates ACC-style contracts playbooks and now adds the **document processing step**:

1. **OpenRouter-Adapted OpenAI SDK (`src/llm/client.ts`)**: Shared client factory using the `openai` SDK pointed at `https://openrouter.ai/api/v1` with `OPENROUTER_API_KEY` from the environment and a configurable free model (`OPENROUTER_MODEL`, default `openrouter/free`, fallbacks `baidu/ernie-5.5-flash-preview:free`, `nvidia/nemotron-3.5-super-vl:free`, `particle-ai/particle-1:free`). Used by both existing playbook-generation routes (`backend/llm.ts`) and the new processing pipeline (`src/llm/openai.ts`).
2. **10 Dummy Agreement Playbooks + Universal Rules (`playbooks/`)**: 10 distinct, domain-accurate ACC-style playbooks (with titles, brief descriptions, party vocabularies, and 6–8 substantive rules each) plus 1 universal fallback playbook (`pb-universal-other`, aliased to `default-best-practices`), seeded idempotently into SQLite.
3. **13-Way Decision / Classification Model (`src/review/classifier.ts`)**: When a document arrives without an explicit `playbookId`, classifies it via strict JSON schema into one of the 10 specific playbooks (`matched_playbook`), `"other_agreement"` (routes to universal rules), `"other_legal_document"` (non-agreement legal doc — completes without contract redlining and explains why), or `"not_a_legal_document"` (rejects/completes without redlining and warns).
4. **Deterministic Prior-Draft / Counterparty-Response Script (`src/review/prior-draft.ts`, `scripts/assess-prior-draft.ts`)**: Inspects incoming DOCX files via `DocxEngine` (`jubarte-wasm/node` `listChanges` + `listComments`) before LLM processing:
   - If **no** tracked changes and **no** comments → standard playbook processing.
   - If **yes** (tracked changes and/or comments exist) → still sends for processing, injects counterparty-turn metadata and global-assessment anti-ping-pong instructions into chunk & summary prompts, and preserves counterparty tracked changes via `jubarte`'s `existing_revisions: "keep"`.
5. **DOCX/PDF Redlining & Async Processing Pipeline (`src/docx/`, `src/pdf/`, `src/review/`, `src/db/repo/`, `src/jobs/`, `src/pipeline/`)**: Recycled and adapted from `playbook_process.txt`:
   - DOCX via `jubarte-wasm@0.20.0` (`jubarte-wasm/node` full build): `readJson`, `listChanges`, `listComments`, `applyEditPlan`, `markdownToDocx`, `docxToPdf`, `validateDocument`.
   - PDF via `@alexstep/doc-extract` (fallback `unpdf`) → `markdownToDocx` with `'reconstructed'` warning; scanned/empty PDFs throw `PDF_NO_TEXT`.
   - Lossless ~3k-token paragraph chunker, concurrency limit 4, exact-once anchor validation with 1 retry then skip with reason, atomic `applyEditPlan` + general reviewer comment as the first DOCX comment.
   - SQLite WAL-mode persistence (`processing_playbooks`, `reviews`, `jobs`, `blobs`) + in-process job worker (leases, max 3 attempts, stale-lease recovery).
   - Mounted on the existing Hono app (`backend/index.http.tsx` + `backend/server.bun.ts`) without breaking existing routes or `ADMIN_TOKEN` auth, plus a Processing & Reviews UI (`frontend/processor.tsx`) adhering to React 18.2.0 pin, no `: any`, and `DESIGN.md` tokens.

## Code Layout

| Path | Owner Milestone | Purpose |
|------|-----------------|---------|
| `package.json`, `tsconfig.json` | M1 | Dependencies (`jubarte-wasm`, `@alexstep/doc-extract`, `unpdf`, `happy-dom`, `hono`, `openai`) and strict TS config |
| `backend/bun_shim.ts` | M1 | Fix `sqliteShim.execute` to accept both `(sql, args)` and `({ sql, args })` |
| `src/llm/client.ts`, `backend/llm.ts` | M1 | Shared OpenRouter-adapted OpenAI SDK factory + wire `backend/llm.ts` |
| `shared/processing_types.ts` | M1 | Pure TS shared contracts for processing pipeline |
| `src/db/processing_schema.sql` | M1 | SQLite schema for `processing_playbooks`, `reviews`, `jobs`, `blobs` |
| `playbooks/catalog.ts`, `playbooks/*.json` | M1 | 10 domain-diverse ACC dummy playbooks + 1 universal playbook (`pb-universal-other`) |
| `fixtures/` | M1 | `small.docx`, `counterparty-redlined.docx`, `text.pdf`, `scanned.pdf`, `non-agreement-legal.docx`, `not-legal.docx`, `expected-ops.json` |
| `src/docx/`, `src/pdf/`, `src/review/prior-draft.ts`, `scripts/assess-prior-draft.ts` | M2 | `DocxEngine` (`jubarte-wasm/node`), `PdfIngest`, deterministic prior-draft detector & CLI |
| `src/review/classifier.ts`, `src/review/chunker.ts`, `src/review/prompt.ts`, `src/review/validate.ts`, `src/llm/schema.ts`, `src/llm/openai.ts`, `src/llm/fake.ts` | M3 | 13-way classifier, chunker, standard + counterparty-turn prompt builder, anchor validator, strict schemas, OpenRouter & Fake LLM providers |
| `src/db/repo/`, `src/jobs/worker.ts`, `src/server/processing-routes.ts`, `backend/index.http.tsx`, `scripts/seed-playbooks.ts` | M4 | SQLite repos, async lease worker, Hono API routes mounted into `backend/index.http.tsx`, idempotent playbook seeder |
| `src/pipeline/review-pipeline.ts`, `backend/server.bun.ts`, `frontend/processor.tsx`, `frontend/index.tsx` | M5 | Full pipeline wiring, server worker startup (`LLM=fake\|openrouter`), Processing & Reviews Dashboard UI |
| `tests/shared/`, `tests/docx/`, `tests/pdf/`, `tests/review/`, `tests/llm/`, `tests/server/`, `tests/jobs/` | M1–M4 | Module unit & integration tests (per owning milestone) |
| `tests/e2e/` | E2E Testing Track | Requirement-driven opaque-box E2E test suite (Tiers 1–4) + Tier 5 adversarial tests |

## Feature Inventory

Every Survey feature is assigned a milestone (none unassigned):

| # | Feature | Description | Milestone | Source |
|---|---------|-------------|-----------|--------|
| F1 | OpenRouter OpenAI SDK adaptation | Shared client factory pointing OpenAI SDK to `https://openrouter.ai/api/v1` with `OPENROUTER_API_KEY` and free model (`OPENROUTER_MODEL`, default `openrouter/free`), wired into both `backend/llm.ts` and `src/llm/openai.ts` | M1 (client + `backend/llm.ts`), M3 (`src/llm/openai.ts`) | ORIGINAL_REQUEST (1) |
| F2 | Bun SQLite shim bug fix | Support Val Town object overload `sqlite.execute({ sql, args })` in `backend/bun_shim.ts` so `backend/db.ts` works on Bun | M1 | Survey Explorer 1 & 3 |
| F3 | 10 dummy playbooks + universal rules | 10 realistic ACC playbooks (`pb-mutual-nda`, `pb-saas-msa`, `pb-commercial-lease`, `pb-employment`, `pb-loan-credit`, `pb-dpa`, `pb-software-license`, `pb-consulting-ica`, `pb-vendor-supply`, `pb-ma-apa`) + `pb-universal-other` (aliased `default-best-practices`) with title, brief description, party vocabulary, and 6–8 rules each | M1 (definitions), M4 (SQLite seeding) | ORIGINAL_REQUEST (2) |
| F4 | 13-way Decision / Classification Model | Strict JSON-schema classifier routing incoming documents to one of the 10 playbooks, `other_agreement` (universal rules), `other_legal_document` (halt + explain), or `not_a_legal_document` (reject + warn) | M3 (classifier + schema), M5 (pipeline routing) | ORIGINAL_REQUEST (2) |
| F5 | Prior-Draft / Counterparty-Response Script | Deterministic analyzer + CLI script (`scripts/assess-prior-draft.ts`) inspecting DOCX tracked changes (`listChanges`) and comments (`listComments`) via `jubarte-wasm`; handles PDF cleanly | M2 | ORIGINAL_REQUEST (3) |
| F6 | Global Counterparty-Turn Prompting | When `isCounterpartyResponse === true`, inject counterparty changes/comments context and anti-ping-pong global-assessment instructions into chunk and summary prompts; preserve counterparty edits via `existing_revisions: "keep"` | M2 (`keep` support), M3 (prompts), M5 (wiring) | ORIGINAL_REQUEST (3) |
| F7 | DOCX Engine & PDF Ingest | `DocxEngine` on `jubarte-wasm/node` (`readParagraphs`, atomic `applyPlan`, `listChanges`, `listComments`, `renderPreviewPdf`, `validateDocument`) + `PdfIngest` (`@alexstep/doc-extract` / `unpdf` + `markdownToDocx`, `'reconstructed'` warning, `PDF_NO_TEXT` error) | M2 | playbook_process.txt S2 |
| F8 | Chunker, Anchor Validator & FakeLlmProvider | Lossless ~3k-token whole-paragraph chunker, exact-once anchor validator with 1 retry + skip reasons, instrumented `FakeLlmProvider` (`calls[]`, `maxInFlight`, delay/failure injection) | M3 | playbook_process.txt S3 |
| F9 | SQLite Persistence & Async Job Worker | WAL-mode `bun:sqlite` repos (`processing_playbooks`, `reviews`, `jobs`, `blobs`), idempotent seeder (10+1 + optional N-scale), worker with leasing, max 3 attempts, stale-lease recovery | M4 | playbook_process.txt S4 |
| F10 | Unified Hono HTTP API | `/api/reviews` (multipart DOCX/PDF upload, optional `playbookId`), `/api/reviews/:id`, `/api/reviews/:id/docx`, `/api/reviews/:id/preview.pdf`, `/api/processing/playbooks`, `/api/processing/playbooks/:id`, mounted on `backend/index.http.tsx` preserving existing routes & `ADMIN_TOKEN` auth | M4 | playbook_process.txt S4 + Survey |
| F11 | Review Pipeline & Server Wiring | Full async pipeline (ingest → classify → route/halt → prior-draft assess → chunked LLM concurrency 4 → validate → `applyPlan` + general comment as first comment) wired into `backend/server.bun.ts` with `LLM=fake\|openrouter` | M5 | playbook_process.txt S6 + Req 2 & 3 |
| F12 | Processing & Reviews Dashboard UI | Upload form (DOCX/PDF + Auto-Detect or manual playbook), reviews list with polling, detail view showing classification badge, counterparty-turn badge, general comment, warnings, PDF preview, and DOCX download (`frontend/processor.tsx`) | M5 | playbook_process.txt S5 + Survey |
| F13 | E2E Testing Track (Tiers 1–4) & Final Hardening (Tier 5) | Independent opaque-box E2E test suite covering F1–F12 + `TEST_READY.md` + Final Milestone E2E pass and Tier 5 adversarial hardening | E2E Track + Final Milestone | Project Pattern Dual Track |

## Milestones

| # | Name | Scope | Dependencies | Status |
|---|------|-------|--------------|--------|
| M1 | Contracts, OpenRouter Client, 10+1 Playbooks & Shim Fix | Freeze `shared/processing_types.ts`, `src/db/processing_schema.sql`, `package.json`/`tsconfig.json` (install `jubarte-wasm`, `@alexstep/doc-extract`, `unpdf`, `happy-dom`), fix `backend/bun_shim.ts` SQLite object overload, implement `src/llm/client.ts` & wire `backend/llm.ts`, author 10+1 ACC playbooks in `playbooks/`, generate test fixtures in `fixtures/`, verify `jubarte-wasm/node` loads in Bun | none | DONE (22/22 tests, Auditor CLEAN) |
| M2 | DOCX Engine, PDF Ingest & Prior-Draft Script | Implement `src/docx/engine.ts` (`jubarte-wasm/node`), `src/pdf/ingest.ts` (`@alexstep/doc-extract` with `unpdf` fallback + `markdownToDocx`), `src/review/prior-draft.ts`, `scripts/assess-prior-draft.ts` CLI, and unit tests in `tests/docx/`, `tests/pdf/`, `tests/review/prior-draft.test.ts` | M1 | IN_PROGRESS (`647c8cbc6bace2c37cab7ba4bc89a184`) |
| M3 | Decision Model, Chunker, Prompting, Validator & LLM Providers | Implement `src/review/classifier.ts` (13-way), `src/review/chunker.ts`, `src/review/prompt.ts` (standard + counterparty-turn global mode), `src/review/validate.ts`, `src/llm/schema.ts`, `src/llm/openai.ts` (OpenRouter), `src/llm/fake.ts`, and unit tests in `tests/review/`, `tests/llm/` | M1 | IN_PROGRESS (`97911fe4497aee20a6058cf861638a91`) |
| M4 | Persistence, Job Worker & Unified Hono HTTP API | Implement `src/db/repo/` (playbooks, reviews, jobs, blobs), `src/jobs/worker.ts` (lease, 3 retries, stale recovery), `src/server/processing-routes.ts` mounted in `backend/index.http.tsx`, `scripts/seed-playbooks.ts`, and tests in `tests/server/`, `tests/jobs/` | M1 | IN_PROGRESS (`a8d3a9b566d1f85379bd0c410a31bbaf`) |
| M5 | Pipeline Wiring & Processing Dashboard UI | Implement `src/pipeline/review-pipeline.ts`, wire worker + `LLM=fake\|openrouter` in `backend/server.bun.ts`, build `frontend/processor.tsx` integrated into `frontend/index.tsx` (React 18.2.0 pin, no `: any`, `DESIGN.md` tokens), and integration tests | M2, M3, M4 | PLANNED |
| E2E | E2E Testing Track (Parallel) | Build independent requirement-driven opaque-box E2E test suite (Tiers 1–4) under `tests/e2e/` + `TEST_INFRA.md` + `TEST_READY.md` | none (reads `PROJECT.md` contracts) | DONE (`TEST_READY.md` published, 14/14 self-tests, Auditor CLEAN) |
| Final | Final Milestone (E2E Tiers 1–4 Pass + Tier 5 Hardening) | Phase 1: pass 100% of E2E tests (Tiers 1–4) sequentially; Phase 2: Tier 5 adversarial coverage hardening | M5, E2E (`TEST_READY.md`) | PLANNED |

## Interface Contracts

### `shared/processing_types.ts`

```ts
import type { PlaybookRecord } from "./types.ts";

export interface Paragraph {
  id: string;
  index: number;
  text: string;
  sectionPath: string[];
}

export interface EditOp {
  op: "replace" | "insert" | "delete" | "comment";
  paragraphId: string;
  anchor: string;
  newText?: string;
  comment: string;
  ruleId?: string;
}

export interface CatalogPlaybook {
  id: string;            // e.g. "pb-mutual-nda", "pb-universal-other"
  title: string;
  description: string;   // 1-2 sentences used by Decision Model
  isUniversal: boolean;
  version: number;
  record: PlaybookRecord;
}

export type DocumentCategory =
  | "matched_playbook"
  | "other_agreement"
  | "other_legal_document"
  | "not_a_legal_document";

export interface ClassificationResult {
  category: DocumentCategory;
  matched_playbook_id: string | null; // non-null iff category === "matched_playbook"
  detected_document_type: string;
  confidence: number;                 // 0..1
  rationale: string;
}

export interface ExistingChangeSummary {
  id?: string;
  type: "insert" | "delete" | "replace" | "move" | "other";
  author: string;
  text: string;
  paragraphId?: string;
}

export interface ExistingCommentSummary {
  id: string;
  author: string;
  text: string;
  paragraphId?: string;
}

export interface PriorDraftAssessment {
  sourceKind: "docx" | "pdf";
  isCounterpartyResponse: boolean;
  hasTrackChanges: boolean;
  changeCount: number;
  insertionCount: number;
  deletionCount: number;
  hasComments: boolean;
  commentCount: number;
  authors: string[];
  existingChangesSummary: ExistingChangeSummary[];
  existingCommentsSummary: ExistingCommentSummary[];
  assessmentNote: string;
}

export interface ApplyPlanOptions {
  author: string;
  existingRevisions?: "keep" | "accept" | "reject";
  generalComment?: string;
}

export interface DocxEngine {
  readParagraphs(bytes: Uint8Array): Promise<Paragraph[]>;
  applyPlan(bytes: Uint8Array, ops: EditOp[], opts: ApplyPlanOptions): Promise<Uint8Array>;
  listChanges(bytes: Uint8Array): Promise<ExistingChangeSummary[]>;
  listComments(bytes: Uint8Array): Promise<ExistingCommentSummary[]>;
  renderPreviewPdf(bytes: Uint8Array): Promise<Uint8Array>;
  markdownToDocx(markdown: string): Promise<Uint8Array>;
}

export interface PdfIngest {
  pdfToDocx(bytes: Uint8Array): Promise<{ docx: Uint8Array; warnings: string[] }>;
}

export interface LlmProvider {
  classifyDocument(
    docSample: string,
    filename: string,
    catalog: Array<{ id: string; title: string; description: string }>,
  ): Promise<ClassificationResult>;
  reviewChunk(
    paragraphs: Paragraph[],
    playbook: CatalogPlaybook,
    priorDraft: PriorDraftAssessment,
  ): Promise<EditOp[]>;
  summarize(
    ops: EditOp[],
    playbook: CatalogPlaybook,
    priorDraft: PriorDraftAssessment,
    classification: ClassificationResult,
  ): Promise<string>;
}

export type ReviewStatus = "queued" | "running" | "done" | "failed";
export type ReviewOutcome =
  | "redlined"
  | "skipped_non_agreement"
  | "rejected_not_legal"
  | "failed";

export interface ReviewRecord {
  id: string;
  file_name: string;
  kind: "docx" | "pdf";
  playbook_id: string | null;
  selection_mode: "manual" | "auto";
  status: ReviewStatus;
  outcome: ReviewOutcome | null;
  classification: ClassificationResult | null;
  prior_draft: PriorDraftAssessment | null;
  general_comment: string | null;
  warnings: string[];
  skipped_ops: Array<{ op: EditOp; reason: string }>;
  error: string | null;
  created_at: string;
  updated_at: string;
}
```

### SQLite Schema (`src/db/processing_schema.sql`)
Coexists cleanly with `playbooks_v2` in `playbook.sqlite` (no `ALTER TABLE`):
- `processing_playbooks(id TEXT PRIMARY KEY, title TEXT NOT NULL, description TEXT NOT NULL, is_universal INTEGER NOT NULL DEFAULT 0, version INTEGER NOT NULL DEFAULT 1, json TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')))`
- `reviews(id TEXT PRIMARY KEY, file_name TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('docx','pdf')), playbook_id TEXT, selection_mode TEXT NOT NULL CHECK(selection_mode IN ('manual','auto')), status TEXT NOT NULL CHECK(status IN ('queued','running','done','failed')), outcome TEXT, classification_json TEXT, prior_draft_json TEXT, general_comment TEXT, warnings_json TEXT NOT NULL DEFAULT '[]', skipped_ops_json TEXT NOT NULL DEFAULT '[]', error TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')))`
- `jobs(id TEXT PRIMARY KEY, review_id TEXT NOT NULL REFERENCES reviews(id), status TEXT NOT NULL CHECK(status IN ('queued','running','done','failed')), attempts INTEGER NOT NULL DEFAULT 0, lease_until INTEGER, error TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')))`
- `blobs(review_id TEXT NOT NULL REFERENCES reviews(id), role TEXT NOT NULL CHECK(role IN ('input','output')), bytes BLOB NOT NULL, PRIMARY KEY (review_id, role))`

### HTTP API Contracts (mounted on Hono in `backend/index.http.tsx`)
- `POST /api/reviews` — `multipart/form-data` with `file` (`.docx` or `.pdf`) and optional `playbookId` → `202 { reviewId, status: "queued" }` (`400` on missing file, unsupported extension, or unknown `playbookId`)
- `GET /api/reviews` — returns `200 ReviewRecord[]` (newest first)
- `GET /api/reviews/:id` — returns `200 ReviewRecord` (`404` if not found)
- `GET /api/reviews/:id/docx` — returns `200` `application/vnd.openxmlformats-officedocument.wordprocessingml.document` bytes (`409` if not done or no output DOCX, `404` if unknown)
- `GET /api/reviews/:id/preview.pdf` — returns `200` `application/pdf` rendered via `DocxEngine.renderPreviewPdf` (`409` if not done or no output DOCX, `404` if unknown)
- `GET /api/processing/playbooks` — returns `200 CatalogPlaybook[]` (seeded 10+1 catalog + any custom playbooks; public/local read so existing `ADMIN_TOKEN` guard on `/api/playbooks` stays intact)
- `GET /api/processing/playbooks/:id` — returns `200 CatalogPlaybook` (`404` if unknown)
- `POST /api/processing/playbooks` — creates/upserts a `CatalogPlaybook` (`201`, `400` on invalid body)
- Existing routes (`/`, `/frontend/*`, `/shared/*`, `/api/mode`, `/api/demo-playbook`, `/api/elicit-brief`, `/api/extract`, `/api/review-counter`, `/api/submit`, `/api/help`, `/api/playbooks*`) remain fully functional.

### CLI Script Contract (Requirement 3)
- `bun run scripts/assess-prior-draft.ts <path/to/file.docx|file.pdf>`
  - Prints JSON `PriorDraftAssessment` to stdout and exits `0` (exits non-zero with error message on stderr if file missing or unreadable).
