# Survey Explorer 3 Handoff — Requirements, Domain Reconciliation & Recycling Spec

**Core Finding**: `playbook-generator` already runs on Bun (`backend/server.bun.ts` + `backend/index.http.tsx` Hono app + `bun:sqlite` shim) with an ACC-style `PlaybookRecord` domain model (`shared/types.ts`, `shared/catalog.ts`), while `playbook_process.txt` provides a proven 6-part architecture for DOCX/PDF chunked redlining via `jubarte`, SQLite job leasing, strict JSON-schema LLM calls, and a reviews dashboard. Integrating them requires adapting the LLM client to OpenRouter (`OPENROUTER_API_KEY` + free model), seeding 10 domain-diverse ACC playbooks + 1 universal playbook, replacing `playbook_process.txt`'s "out of scope" manual-only selection with a 13-way Decision/Classification Model, inserting a deterministic pre-LLM Prior-Draft/Counterparty-Response assessment script, and reconciling the playbook schema and `bun_shim.ts` SQLite wrapper.

---

## 1. Observation

### 1.1 Explicit User Requirements (`ORIGINAL_REQUEST.md`, lines 4–14)
Verbatim requirements from `/home/antigravity/jandira-tech/playbook-generator/.agents/teamwork/ORIGINAL_REQUEST.md`:
- **Goal**: Add the next step after playbook creation — the **document processing step** — using `OPENROUTER_API_KEY` in the environment and a free model, recycling and adapting `playbook_process.txt` (`playbook_process.md`).
- **Req (1) OpenRouter + OpenAI SDK**: *"openrouter accepts openai sdk, but you need tro adapt the endpoint. plz do it."*
- **Req (2) 10 Dummy Playbooks + Universal Rules + Decision Model**: *"create 10 dummy playbooks for different agreements and also universal rules (for the 'other'). when an agreement arrives to be processed, use a decision model that has the 10 agreements (breief description and title), plus 'other agreements', 'other type of legal document' and 'not a legal document'."*
- **Req (3) Prior-Draft / Counterparty-Response Assessment Script**: *"then, using script, assess if the file is actually a draft in response to comments we made prior, if no (i.e., no track changes, no comments), send for processing, if yes, send for processing as well but indicate that any comments or changes in the document were made by the other party, to assess the changes globally so we dont stay in a loop."*

### 1.2 Existing `playbook-generator` Codebase Observations
- **Runtime & Server**:
  - `package.json:1-9`: `hono` (`^4.13.23`), `openai` (`^7.65.0`), `"start": "bun run backend/server.bun.ts"`.
  - `backend/server.bun.ts:1-11`: Starts `Bun.serve({ port, fetch: appFetch })` using `backend/index.http.tsx`.
  - `backend/bun_shim.ts:21-48, 102-122`: Preload plugin shimming `npm:hono`, `https://esm.town/v/std/sqlite/main.ts` (`bun:sqlite`), `https://esm.town/v/std/openai` (`openai`), `https://esm.town/v/std/utils/index.ts`, and `Deno.env`.
  - **Defect observed in `backend/bun_shim.ts:26-27` vs `backend/db.ts:50-53`**: `backend/db.ts` calls `sqlite.execute({ sql: "...", args: [...] })` (object signature used by Val Town SQLite), whereas `backend/bun_shim.ts:26` defines `execute(sql: string, args: any[] = [])` and immediately runs `sql.trim()`. Passing `{ sql, args }` throws `TypeError: sql.trim is not a function` at runtime on Bun.
- **LLM Integration**:
  - `backend/llm.ts:29-30`: Hardcodes `const MODEL = "gpt-5-nano"; const openai = new OpenAI();`. It does not configure `baseURL` or `OPENROUTER_API_KEY`.
  - Uses strict `response_format: { type: "json_schema", json_schema: ... }` for `elicitBrief`, `extractPlaybook`, and `reviewCounter`, with `repair*` + `assert*` + 1 retry (`backend/llm.ts:55-256`).
- **Domain Model & Rules (`AGENTS.md:23-50`, `shared/types.ts:45-109`, `shared/catalog.ts:231-311`)**:
  - Canonical rule shape (`PlaybookRule`): `{ id, topic, preferred, alternates: { rank, text, risk }[], avoid, risk: "green"|"yellow"|"red", sample_language, escalate_when, source_quote, raise_mode: "proactive"|"reactive"|"either", confidence, rationale }`.
  - Canonical playbook shape (`PlaybookRecord`): `{ name, brief, rules, summary, ai_notes, source_excerpt, source_filename, agreement_type?, party_vocabulary?, links?, vault_only? }`.
  - `AGENTS.md:42-50`: Strict rule against SaaS defaults — every playbook/prompt must respect the agreement's actual `agreement_type` and `party_vocabulary`.
- **Persistence & Auth**:
  - `backend/db.ts:7, 13-29`: Stores playbooks in `playbooks_v2` (versioned by `family_id` + `version`).
  - `backend/auth.ts:7, 22-41`: `protectReads` gates `/api/playbooks` and `/api/playbooks/*` with `ADMIN_TOKEN` (returns 503 if unset).
- **Environment check**:
  - `OPENROUTER_API_KEY` is set in the environment (`yes`); `bun` is installed at `/usr/local/bun/bin/bun`; `jubarte` CLI is not currently on `PATH` or prebuilt in `/home/antigravity/arthrod/jubarte/target/`.

### 1.3 `playbook_process.txt` Spec Observations
- **Architecture (lines 1–85)**: Bun + `bun:sqlite` service accepting DOCX or text-based PDF, chunked LLM review (~3k tokens, whole paragraphs, concurrency limit 4) with strict `json_schema` `EditOp[]`, anchor validation (exact-once in paragraph, 1 retry, skip with reason), `jubarte` `EditPlan` application (all-or-nothing tracked changes + comments + general comment as first comment), PDF reconstruction via `@alexstep/doc-extract` + `jubarte` (with `'reconstructed'` warning and `PDF_NO_TEXT` error for scanned PDFs), SQLite `jobs` worker (WAL mode, leases, 3 attempts, stale-lease recovery), and a reviews dashboard with preview + DOCX download.
- **Explicitly Out of Scope in `playbook_process.txt:47-55`**: *"Automatic playbook matching or classification."* — **directly superseded by Req (2) in `ORIGINAL_REQUEST.md`**.
- **6-Session Split in `playbook_process.txt:80-85`**: S1 (contracts/scaffold/spike) → S2 (DOCX/PDF engine), S3 (chunker/playbooks/LLM), S4 (DB/jobs/HTTP), S5 (dashboard) → S6 (pipeline wiring + E2E).

---

## 2. Logic Chain

### 2.1 Requirement (1): OpenRouter + OpenAI SDK + Free Model
1. **Observation**: `backend/llm.ts:29-30` instantiates `new OpenAI()` with hardcoded `gpt-5-nano`, while `ORIGINAL_REQUEST.md:4` requires adapting the OpenAI SDK endpoint to OpenRouter using `OPENROUTER_API_KEY` and a free model.
2. **Design**: Create a single shared client/config factory (e.g., `src/llm/client.ts`) used by BOTH `backend/llm.ts` (existing generator routes) and `src/llm/openai.ts` (new classification/redlining/summary provider):
   - `baseURL`: `process.env.OPENROUTER_BASE_URL || process.env.OPENAI_BASE_URL || "https://openrouter.ai/api/v1"`
   - `apiKey`: `process.env.OPENROUTER_API_KEY || process.env.OPENAI_API_KEY`
   - `model`: `process.env.OPENROUTER_MODEL || "openrouter/free"` (or a verified free model supporting `json_schema`, configurable via env so callers can pin a specific `:free` model without code changes)
   - `defaultHeaders`: `{ "HTTP-Referer": process.env.OPENROUTER_SITE_URL || "http://localhost:3000", "X-Title": "Playbook Generator & Processor" }`
   - **Strict JSON-Schema resilience for free models**: Always send `response_format: { type: "json_schema", json_schema: { ..., strict: true } }` per `AGENTS.md` and `playbook_process.txt` AC-3.4. Add clean error typing (`LlmApiError`, `LlmParseError`) and strip accidental markdown code fences only if a free model wraps valid JSON (or retry once with explicit schema error feedback, matching `backend/llm.ts:126-141`).
3. **Testing Strategy**:
   - **Offline unit + E2E (gating)**: `FakeLlmProvider` (`LLM=fake`) drives deterministic chunking, classification, prior-draft branching, and pipeline tests; a local mock OpenRouter/OpenAI HTTP server (`tests/e2e/mock-openai-server.ts`) with `OPENROUTER_BASE_URL=http://127.0.0.1:<port>/v1` and `OPENROUTER_API_KEY=test` verifies the real `openai` SDK sends `Authorization: Bearer test`, `response_format.type === "json_schema"`, and strict schema payloads to the adapted endpoint.
   - **Optional live smoke test (non-gating)**: `tests/e2e/openrouter-live.test.ts` (excluded from default `bun test`, run explicitly when `RUN_LIVE_OPENROUTER=1` and `OPENROUTER_API_KEY` is present) verifies real classification + redline on `fixtures/small.docx`.

### 2.2 Requirement (2): 10 Dummy Playbooks + Universal Rules + Decision Model
1. **Observation**: `AGENTS.md:23-50` mandates ACC-style `PlaybookRule` rows and diverse non-SaaS party vocabularies; `ORIGINAL_REQUEST.md:4` requires 10 dummy playbooks for different agreements, universal rules for `"other"`, and a decision model covering the 10 agreements (brief description + title) plus `"other_agreement"`, `"other_legal_document"`, and `"not_a_legal_document"`.
2. **Schema Reconciliation**:
   - Keep `PlaybookRecord` (`shared/types.ts`) as the canonical playbook shape so playbooks created by the generator UI and the 10+1 seeded playbooks share one domain model.
   - Add a `CatalogPlaybook` wrapper (or fields on `PlaybookCatalogEntry`): `{ slug: string; title: string; description: string; is_universal: boolean; version: number; record: PlaybookRecord }`.
   - Provide a pure adapter `playbookRecordToRedlineRules(entry)` that formats each ACC `PlaybookRule` into rich redlining guidance (`topic`, `preferred`, ranked `alternates`, `avoid`, `risk` → `severity: risk === "red" ? "must" : "should"`, `sample_language`, `escalate_when`) so the redlining LLM enforces the exact ACC positions rather than a lossy summary.
3. **The 10 Dummy Playbooks + 1 Universal Playbook** (each with 6–8 substantive ACC rules, grounded `agreement_type`, `party_vocabulary`, `our_side`, `governing_law`, and a 1–2 sentence `description` for the classifier):

| # | Slug ID | Title | Agreement Type | Party Vocabulary (`our_side`) | Key ACC Rules Covered |
|---|---|---|---|---|---|
| 1 | `pb-mutual-nda` | Mutual Non-Disclosure Agreement | `mutual NDA` | Disclosing Party / Receiving Party (`disclosing party`) | Definition of Confidential Info, Term & Survival (3y/5y, trade secrets), Purpose & Permitted Use, Compelled Disclosure, Residuals (avoid), Return/Destruction, Injunctive Relief |
| 2 | `pb-saas-msa` | SaaS Subscription & Master Services Agreement | `SaaS / MSA` | Customer / Provider (`buyer / customer / licensee`) | Fees & Auto-Renewal Caps, SLA & Service Credits, Limitation of Liability (12-mo cap + supercap), Indemnification (IP + data breach), Customer Data Ownership, Termination for Cause/Convenience, Governing Law |
| 3 | `pb-commercial-lease` | Commercial Office Lease Agreement | `commercial lease` | Landlord / Tenant (`tenant / lessee`) | Rent & Escalation Caps, Operating Expenses (CAM audit/cap), Maintenance & Structural Repairs, Assignment & Subletting, Default & Cure Periods, Holdover Penalty Cap, Quiet Enjoyment & Surrender |
| 4 | `pb-employment` | Employment Agreement | `employment agreement` | Employer / Employee (`employer`) | At-Will / Cause Definition, Compensation & Bonus Discretion, IP Assignment & Work-for-Hire, Confidentiality & Non-Solicitation, Non-Compete (jurisdiction-compliant), Severance & Release, Governing Law |
| 5 | `pb-loan-credit` | Commercial Loan & Credit Facility Agreement | `senior credit facility` | Lender / Borrower (`borrower / obligor`) | Conditions Precedent, Interest & Prepayment Without Penalty, Financial Covenants (headroom/equity cure), Negative Covenants (baskets/carve-outs), Reporting & Notice Thresholds, Events of Default & Cure Grace Periods, Assignment Restrictions |
| 6 | `pb-dpa` | Data Processing Agreement (DPA) | `data processing agreement` | Controller / Processor (`controller / customer`) | Processing Scope & Instructions, Sub-processor Authorization & Notice, Security Measures (TOMs), Breach Notification (≤48h), Data Subject Rights Assistance, Cross-Border Transfers (SCCs), Audit Rights & Deletion on Termination |
| 7 | `pb-software-license` | Enterprise Software License Agreement | `software license` | Licensor / Licensee (`licensee / customer`) | License Grant & Scope (perpetual/term, affiliates), Usage Audit Limits, Warranties & Conformity, IP Infringement Indemnity, Liability Cap, Source Code Escrow, Maintenance & Support Renewal Caps |
| 8 | `pb-consulting-ica` | Independent Contractor / Consulting Agreement | `consulting agreement` | Company / Consultant (`company / client`) | Independent Contractor Status & Tax Indemnity, Deliverables & Acceptance Testing, Work-for-Hire IP Ownership, Fees & Expense Approval, Confidentiality & Conflict of Interest, Termination for Convenience (15-day notice), Insurance |
| 9 | `pb-vendor-supply` | Vendor Master Supply & Procurement Agreement | `supply agreement` | Buyer / Supplier (`buyer / purchaser`) | Purchase Orders & Forecasting, Pricing & Most-Favored/Cap, Delivery & Risk of Loss (FOB Dest.), Inspection & Warranty Remedies, Product Liability Indemnity, Supply Continuity / Force Majeure, Payment Terms (Net 45/60) |
| 10 | `pb-ma-apa` | M&A Asset Purchase Agreement (APA) | `asset purchase agreement` | Buyer / Seller (`buyer`) | Purchased vs. Excluded Assets/Liabilities, Purchase Price Adjustment & Escrow, Representations & Warranties (Knowledge/Materiality), Indemnification Baskets & Caps, Interim Operating Covenants, Non-Compete & Transition Services, Closing Conditions |
| U | `pb-universal-other` | Universal Commercial Contract Best Practices | `other_agreement` (universal fallback) | Party A / Party B (`either / neutral`) | Ambiguous Definitions & Obligations, One-Sided Unlimited Liability, Uncapped/Asymmetric Indemnification, Unilateral Amendment or Auto-Renewal, Missing Cure Periods on Termination, Unclear IP Ownership, Missing Confidentiality Baseline, Unfair Governing Law / Jury Waiver / Fee-Shifting |

4. **13-Way Decision / Classification Model (`classifyDocument`)**:
   - **Input**: Document title/filename + extracted headings + opening/representative text (~6,000–8,000 chars) + compact catalog array of the 10 playbooks (`{ slug, title, description }`).
   - **Output (strict `json_schema`)**:
     ```ts
     export type DocumentCategory =
       | "matched_playbook"      // matches one of the 10 catalog playbooks
       | "other_agreement"       // valid contract/agreement, none of the 10
       | "other_legal_document"  // legal doc, NOT a bilateral/multilateral agreement (brief, statute, memo, policy, filing)
       | "not_a_legal_document"; // non-legal text (resume, recipe, brochure, code, invoice)

     export interface ClassificationResult {
       category: DocumentCategory;
       matched_playbook_id: string | null; // non-null iff category === "matched_playbook"
       detected_document_type: string;     // concise grounded label
       confidence: number;                 // 0..1
       rationale: string;                  // 1-2 sentences grounded in text
     }
     ```
   - **Routing Logic**:
     - If user passed an explicit `playbookId` at upload: skip auto-routing (or record `selection_mode: "manual"`) and use that playbook (preserving `playbook_process.txt` AC-4.1 / AC-4.4 compatibility).
     - If `playbookId` is omitted (default auto-mode): run `classifyDocument`:
       - `matched_playbook` → resolve `matched_playbook_id` (validate it exists; fallback to `pb-universal-other` if invalid) → run prior-draft check → run redlining pipeline.
       - `other_agreement` → select `pb-universal-other` → run prior-draft check → run redlining pipeline (note in `general_comment` that universal rules were applied).
       - `other_legal_document` → **do NOT redline as a contract**; mark review `status = "done"` (with `outcome = "skipped_non_agreement"`), populate `general_comment` and `warnings` explaining it is a non-agreement legal document (`detected_document_type`) and why contract redlining was not applied.
       - `not_a_legal_document` → **do NOT redline**; mark review `status = "done"` (with `outcome = "rejected_not_legal"`), populate `general_comment` and `warnings` explaining the uploaded file is not a legal document.

### 2.3 Requirement (3): Prior-Draft / Counterparty-Response Assessment Script
1. **Observation**: `ORIGINAL_REQUEST.md:4` requires a deterministic script before LLM processing that inspects whether the incoming file has tracked changes or comments; if NO → normal processing; if YES → still process, but instruct the LLM that existing comments and tracked changes were made by the **other party**, to assess them **globally** so we don't stay in a ping-pong loop.
2. **Design**:
   - Module `src/review/prior-draft.ts` + standalone CLI `scripts/assess-prior-draft.ts <file.docx|file.pdf>` (outputs JSON to stdout, exits 0).
   - **DOCX inspection**:
     - Calls `DocxEngine.listChanges(bytes)` and `DocxEngine.listComments(bytes)` (using `jubarte`, matching `playbook_process.txt`'s no-hand-rolled-OOXML rule; if `jubarte` does not expose authors/text in a needed detail, read-only zip/XML metadata inspection can supplement without modifying OOXML).
     - Computes `PriorDraftAssessment`:
       ```ts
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
         existingChangesSummary: Array<{
           type: "insert" | "delete" | "replace" | "move" | "other";
           author: string;
           text: string;
           paragraphId?: string;
         }>;
         existingCommentsSummary: Array<{
           id: string;
           author: string;
           text: string;
           paragraphId?: string;
         }>;
         assessmentNote: string;
       }
       ```
     - `isCounterpartyResponse = changeCount > 0 || commentCount > 0`.
   - **PDF inspection**:
     - Returns `isCounterpartyResponse: false`, `hasTrackChanges: false`, `hasComments: false`, with `assessmentNote: "PDF input has no native OOXML track changes; processed as clean draft."`
   - **Prompt Adaptation when `isCounterpartyResponse === true`**:
     - In `buildChunkPrompt(chunk, playbook, priorDraft)`: inject a dedicated `# COUNTERPARTY-TURN CONTEXT (GLOBAL ASSESSMENT MODE)` block containing:
       - Counts and authors of existing tracked changes and comments.
       - Relevant existing comments/changes on paragraphs in this chunk (plus a compact global tally).
       - Explicit instructions:
         1. Treat ALL existing tracked changes and comments in the document as **made by the counterparty** in response to our prior draft/comments.
         2. **Assess the counterparty's changes globally** across the deal rather than fighting over minor stylistic edits.
         3. **Avoid ping-pong loops**: if a counterparty change or comment achieves our `preferred` position OR lands within an acceptable `yellow` `alternate`, do **not** revert it — optionally add a brief acknowledgment comment only if needed.
         4. Push back with tracked changes/comments ONLY where the counterparty's edit introduces a `red` deal-breaker (`avoid`), materially degrades a `must` protection, or leaves a critical open issue unresolved.
     - In `summarize(ops, playbook, priorDraft)`: instruct the model to include a **Global Counterparty-Turn Assessment** section in the `generalComment` summarizing which counterparty edits are acceptable as a package, which material issues remain, and recommended next-turn posture to close the deal without ping-ponging.

### 2.4 Requirement (4): Recycling vs. Adapting `playbook_process.txt`

| Component from `playbook_process.txt` | Decision | Rationale & Adaptation Details |
|---|---|---|
| Shared types (`Paragraph`, `EditOp`, `DocxEngine`, `PdfIngest`, `LlmProvider`, `ReviewPipeline`) | **Recycle & Extend** | Keep exact core contracts; add `ClassificationResult`, `PriorDraftAssessment`, `CatalogPlaybook`, and `outcome` status on `Review`. |
| `DocxEngine` via `jubarte` (`readParagraphs`, `applyPlan`, `listChanges`, `listComments`, `renderPreview`) | **Recycle** | Run spike first (WASM vs CLI sidecar). Keep `DocxEngine` interface identical regardless of backend. |
| `PdfIngest` (`@alexstep/doc-extract` + `jubarte` reconstruction, `'reconstructed'` warning, `PDF_NO_TEXT`) | **Recycle** | Direct fit for PDF upload requirement. |
| `chunker.ts` (~3k token budget, whole paragraphs, `sectionPath`, oversize paragraph alone) | **Recycle** | Lossless, ordered, handles 1–200 page documents cleanly. |
| `validate.ts` (anchor exact-once check, 1 retry, skip with reason) | **Recycle** | Prevents `jubarte` plan rejection from hallucinated anchors. |
| `FakeLlmProvider` (`calls[]`, `maxInFlight`, delay/failure injection) | **Recycle & Extend** | Add deterministic `classifyDocument` + prior-draft-aware `reviewChunk`/`summarize` stubs. |
| `openai.ts` (`OpenAI` SDK, strict `json_schema`, configurable `baseURL`) | **Adapt** | Point default `baseURL` to `https://openrouter.ai/api/v1`, read `OPENROUTER_API_KEY` + `OPENROUTER_MODEL` (free model), share client with `backend/llm.ts`. |
| `playbooks/default-best-practices.json` | **Adapt / Expand** | Replace single file with 10 domain playbooks (`pb-*`) + `pb-universal-other` (aliased to `default-best-practices`), conforming to `PlaybookRecord` ACC schema. |
| SQLite schema (`playbooks`, `reviews`, `jobs`, `blobs`) + WAL mode + `worker.ts` (leases, 3 retries, stale recovery) | **Recycle & Adapt** | Coexist cleanly with `playbooks_v2` in `playbook.sqlite` (or dedicated processing tables in same DB); fix `backend/bun_shim.ts` `sqlite.execute({ sql, args })` bug; add `classification_json`, `prior_draft_json`, `outcome` columns to `reviews`. |
| HTTP API (`POST/GET /api/reviews`, `/docx`, `/preview/:page.png`, `/api/playbooks`) | **Adapt** | Mount on existing Hono app in `backend/index.http.tsx` (started by `backend/server.bun.ts` alongside worker). Preserve existing `/api/elicit-brief`, `/api/extract`, `/api/review-counter`, `/api/submit`, `/api/help`. Keep `ADMIN_TOKEN` guard compatibility while exposing catalog playbooks (`/api/processing/playbooks` or unguarded read for seeded catalog). |
| Dashboard UI (reviews list + polling + detail view + preview + download) | **Adapt** | Serve at `/reviews` (or integrated tab in `playbook-generator` UI) showing: upload form (DOCX/PDF, optional playbook override or Auto-Detect), classification badge (matched playbook / universal / non-agreement / not-legal), counterparty-turn badge (track changes & comments detected), general comment, warnings, preview (PNG/WASM), and DOCX download. |
| "Out of scope: Automatic playbook matching" | **Remove / Replace** | Replaced by 13-way Decision Model (Req 2). |
| `bunview` browser test gate | **Adapt** | Use Bun HTTP + `happy-dom` (or `bunview` only if verified working in this Linux VM) so CI/automated tests remain reliable and headless. |

---

## 3. Feature Inventory & Cross-Module Interface Contracts

### 3.1 Complete Feature Inventory

| ID | Feature | Source | Priority | Verification |
|---|---|---|---|---|
| F1 | OpenRouter-adapted OpenAI SDK client (`OPENROUTER_API_KEY`, `OPENROUTER_MODEL`, `baseURL`) shared by generator + processor | Req (1) | P0 | Mock HTTP test + optional live smoke |
| F2 | Fix `backend/bun_shim.ts` `sqlite.execute({ sql, args })` compatibility | Codebase Audit | P0 | Unit test against `backend/db.ts` on Bun |
| F3 | 10 realistic ACC dummy playbooks + 1 universal playbook (`pb-universal-other`) seeded idempotently | Req (2) | P0 | Schema validation + seed idempotency test |
| F4 | 13-way Decision/Classification Model (`matched_playbook` [10], `other_agreement`, `other_legal_document`, `not_a_legal_document`) | Req (2) | P0 | Strict schema test + classification routing tests |
| F5 | Deterministic Prior-Draft / Counterparty-Response Assessment module + CLI script (`w:ins`/`w:del` + `w:comment` detection) | Req (3) | P0 | Unit + CLI tests on clean DOCX, redlined/commented DOCX, and PDF |
| F6 | Global Counterparty-Turn Prompting (anti-ping-pong instructions + existing changes/comments context) | Req (3) | P0 | Prompt assertions + fake LLM E2E test |
| F7 | `DocxEngine` (jubarte) + `PdfIngest` (`@alexstep/doc-extract` + jubarte reconstruction + `PDF_NO_TEXT`) | Recycled S2 | P0 | Apply, atomic, ids, preview, PDF ingest tests |
| F8 | Paragraph Chunker (~3k tokens), Anchor Validator (1 retry + skip), `FakeLlmProvider` | Recycled S3 | P0 | Chunker, prompt, validator, fake instrumentation tests |
| F9 | SQLite Persistence (`processing_playbooks`, `reviews`, `jobs`, `blobs`) + Async Worker (leases, 3 attempts, stale recovery) | Recycled S4 | P0 | Schema, lease/retry, perf tests |
| F10 | Unified Hono HTTP API (`/api/reviews/*`, `/api/processing/playbooks*`, integrated with existing routes) | Recycled S4 + Adapted | P0 | API integration tests (upload, status, docx, preview, errors) |
| F11 | Review Pipeline Wiring (ingest → classify → prior-draft assess → chunked LLM [concurrency 4] → validate → applyPlan + general comment) | Recycled S6 + Req 2 & 3 | P0 | Full E2E tests (clean DOCX, counterparty-turn DOCX, PDF, other_agreement, non-legal, mock OpenRouter) |
| F12 | Processing & Reviews Dashboard UI (upload, auto-classify display, counterparty-turn badge, polling, general comment, preview, download) | Recycled S5 + Adapted | P1 | UI build + DOM/API render tests |

### 3.2 Key Cross-Module Interface Contracts (Freeze in M1)

```ts
// shared/processing_types.ts (pure TS, no runtime imports)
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
  id: string;              // e.g. "pb-mutual-nda", "pb-universal-other"
  title: string;
  description: string;     // 1-2 sentences used by Decision Model
  isUniversal: boolean;
  version: number;
  record: PlaybookRecord;  // canonical ACC model from shared/types.ts
}

export type DocumentCategory =
  | "matched_playbook"
  | "other_agreement"
  | "other_legal_document"
  | "not_a_legal_document";

export interface ClassificationResult {
  category: DocumentCategory;
  matched_playbook_id: string | null;
  detected_document_type: string;
  confidence: number;
  rationale: string;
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
  existingChangesSummary: Array<{
    type: "insert" | "delete" | "replace" | "move" | "other";
    author: string;
    text: string;
    paragraphId?: string;
  }>;
  existingCommentsSummary: Array<{
    id: string;
    author: string;
    text: string;
    paragraphId?: string;
  }>;
  assessmentNote: string;
}

export interface DocxEngine {
  readParagraphs(bytes: Uint8Array): Promise<Paragraph[]>;
  applyPlan(bytes: Uint8Array, ops: EditOp[], author: string): Promise<Uint8Array>;
  listChanges(bytes: Uint8Array): Promise<Array<{ id?: string; type: string; author: string; text: string; paragraphId?: string }>>;
  listComments(bytes: Uint8Array): Promise<Array<{ id: string; author: string; text: string; paragraphId?: string }>>;
  renderPreview(bytes: Uint8Array): Promise<Uint8Array[]>;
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
```

---

## 4. Recommended 5-Milestone Decomposition

| Milestone | Scope & Deliverables | File Ownership | Dependencies |
|---|---|---|---|
| **M1 · Contracts, OpenRouter Client, 10+1 Playbooks & Shim Fix** | Freeze `shared/processing_types.ts` + `src/db/processing_schema.sql`; fix `backend/bun_shim.ts` `sqlite.execute` object signature; create OpenRouter-adapted OpenAI SDK factory (`src/llm/client.ts`) and wire `backend/llm.ts` to use it; author the 10 ACC dummy playbooks + 1 universal playbook (`playbooks/catalog.ts` or JSON files); create test fixtures (`fixtures/small.docx`, `fixtures/counterparty-redlined.docx`, `fixtures/text.pdf`, `fixtures/scanned.pdf`). | `shared/processing_types.ts`, `src/db/processing_schema.sql`, `src/llm/client.ts`, `backend/bun_shim.ts`, `backend/llm.ts`, `playbooks/`, `fixtures/`, `tests/shared/` | None |
| **M2 · DOCX Engine, PDF Ingest & Prior-Draft Assessment Script** | Implement `DocxEngine` via `jubarte` (using verified WASM or CLI sidecar from Survey Explorer 1/2); implement `PdfIngest` (`@alexstep/doc-extract` + jubarte reconstruction + `PDF_NO_TEXT`); implement deterministic `src/review/prior-draft.ts` + CLI `scripts/assess-prior-draft.ts` detecting tracked changes & comments. | `src/docx/`, `src/pdf/`, `src/review/prior-draft.ts`, `scripts/assess-prior-draft.ts`, `tests/docx/`, `tests/pdf/`, `tests/review/prior-draft.test.ts` | M1 |
| **M3 · Decision Model, Chunker, Prompting, Validator & LLM Providers** | Implement 13-way `classifyDocument` schema + prompt + repair (`src/review/classifier.ts`); implement lossless `chunker.ts` (~3k tokens); implement `prompt.ts` (standard mode + global counterparty-turn anti-ping-pong mode); implement `validate.ts` (exact-once anchor check + 1 retry + skip); implement `OpenRouterLlmProvider` (`src/llm/openai.ts`) and instrumented `FakeLlmProvider` (`src/llm/fake.ts`). | `src/review/chunker.ts`, `src/review/prompt.ts`, `src/review/classifier.ts`, `src/review/validate.ts`, `src/llm/schema.ts`, `src/llm/openai.ts`, `src/llm/fake.ts`, `tests/review/`, `tests/llm/` | M1 (can run parallel with M2) |
| **M4 · Persistence, Job Worker & Unified Hono HTTP API** | Implement SQLite repos (`processing_playbooks`, `reviews`, `jobs`, `blobs`) in WAL mode + idempotent seeder for the 10+1 playbooks (plus optional N-scale seed); implement `src/jobs/worker.ts` (lease, 3 attempts, stale-lease recovery); mount `/api/reviews*` and `/api/processing/playbooks*` on Hono in `backend/index.http.tsx` without breaking existing routes or `ADMIN_TOKEN` auth. | `src/db/repo/`, `src/jobs/`, `backend/index.http.tsx`, `backend/server.bun.ts`, `scripts/seed-playbooks.ts`, `tests/server/`, `tests/jobs/` | M1 (can run parallel with M2 & M3) |
| **M5 · Pipeline Wiring, Processing Dashboard UI & Full E2E Verification** | Implement `src/pipeline/review-pipeline.ts` (ingest → classify → route/halt for non-agreement/not-legal → prior-draft assess → chunked LLM concurrency 4 → validate → `applyPlan` + general comment as first comment); wire worker + `LLM=fake|openrouter` in `backend/server.bun.ts`; build Processing & Reviews Dashboard UI (`frontend/processor.tsx` or `/reviews` route); run full offline E2E suite (clean DOCX, counterparty-turn DOCX, PDF, `other_agreement`, `other_legal_document`, `not_a_legal_document`, mock OpenRouter server) + optional live OpenRouter smoke test. | `src/pipeline/`, `frontend/processor.tsx` (or `web/`), `tests/e2e/` | M2, M3, M4 |

---

## 5. Caveats

1. **`jubarte` runtime availability not tested by this explorer**: We checked `PATH` and `/home/antigravity/arthrod/jubarte/target/` and confirmed no prebuilt `jubarte` binary is currently there; we did NOT install `jubarte-wasm` or build the Rust CLI (read-only exploration; Survey Explorers 1/2 are expected to confirm the exact `jubarte` integration path). The `DocxEngine` contract cleanly isolates WASM vs. CLI sidecar.
2. **OpenRouter free-model `json_schema` support varies by model**: Not every `:free` model on OpenRouter strictly honors OpenAI's `response_format: { type: "json_schema", strict: true }`. Defaulting `OPENROUTER_MODEL` to a verified structured-output-capable free model (and allowing override via env + 1 repair retry) mitigates this risk.
3. **Existing `ADMIN_TOKEN` gate in `backend/auth.ts`**: `/api/playbooks` and `/api/playbooks/*` fail closed with 503 when `ADMIN_TOKEN` is unset. M4 must decide whether the processing dashboard reads seeded/catalog playbooks via `/api/processing/playbooks` (open in demo/local mode) to avoid breaking existing `auth_test.ts` invariants on `/api/playbooks`.
4. **PDF tracked changes**: PDFs do not natively contain OOXML `w:ins`/`w:del` tracked changes. Our design explicitly treats PDFs as `isCounterpartyResponse: false` with a clear `assessmentNote`, while DOCX files get full change + comment inspection.

---

## 6. Verification Method

To independently verify the findings in this report:
1. Confirm `ORIGINAL_REQUEST.md` requirements: `cat /home/antigravity/jandira-tech/playbook-generator/.agents/teamwork/ORIGINAL_REQUEST.md`
2. Confirm `backend/bun_shim.ts` vs `backend/db.ts` SQLite mismatch: inspect `backend/bun_shim.ts:25-48` and `backend/db.ts:50-53`.
3. Confirm `backend/llm.ts` hardcoded OpenAI setup: inspect `backend/llm.ts:28-31`.
4. Confirm existing ACC domain model: inspect `shared/types.ts:45-109` and `shared/catalog.ts:231-311`.
5. Confirm `playbook_process.txt` out-of-scope and contracts: inspect `/home/antigravity/playbook_process.txt:47-85`.
6. Once M1–M5 are implemented, run:
   - `bunx tsc --noEmit` (strict typecheck)
   - `bun test` (all offline unit, server, worker, prior-draft, classifier, and E2E tests including mock OpenRouter server)
   - `bun run scripts/assess-prior-draft.ts fixtures/small.docx` and `bun run scripts/assess-prior-draft.ts fixtures/counterparty-redlined.docx` (verify deterministic `isCounterpartyResponse: false` vs `true`)
   - Optional live check: `RUN_LIVE_OPENROUTER=1 bun test tests/e2e/openrouter-live.test.ts`
