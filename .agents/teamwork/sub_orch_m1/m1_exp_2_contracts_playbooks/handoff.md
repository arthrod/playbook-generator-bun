# M1 Explorer 2 Handoff — Shared Contracts, SQLite Schema & 10+1 Playbook Catalog

**Target Deliverables Covered:**
1. `shared/processing_types.ts`
2. `src/db/processing_schema.sql`
3. `playbooks/catalog.ts` + `playbooks/*.json` (10 specific ACC playbooks + 1 universal playbook)

---

## 1. `shared/processing_types.ts` Blueprint

### 1.1 Architectural Constraints
- **Pure TypeScript, zero runtime imports:** `shared/` files are served directly to the browser via `/shared/*` (`backend/bun_shim.ts:74-98`), so `shared/processing_types.ts` must contain **only `type`/`interface` declarations and `import type`** — no `Deno.*`, no `node:*`, no `bun:*`, and no runtime values.
- **Strict TypeScript compatibility:** Must compile cleanly under `bunx tsc --noEmit` with `strict: true` and zero `: any`.
- **Exact compatibility with `shared/types.ts`:**
  - Verified exact fields of `PlaybookRecord` (`shared/types.ts:95-109`):
    - Required: `name: string`, `brief: PlaybookBrief`, `rules: PlaybookRule[]`, `summary: string`, `ai_notes: string`, `source_excerpt: string`, `source_filename: string | null`
    - Optional: `agreement_type?: string`, `party_vocabulary?: string`, `links?: RuleLink[]`, `vault_only?: boolean`
  - Verified exact fields of `PlaybookBrief` (`shared/types.ts:73-93`):
    - `intent: Intent` (`"full_playbook" | "format_only" | "single_clause" | "counter_paper" | "unsure"`)
    - `focus: string`, `name: string`, `audience: Audience` (`"legal" | "procurement" | "sales" | "business" | "external_counsel" | "mixed"`), `our_side: OurSide` (`string`), `contract_type: string`, `granularity: Granularity` (`"low" | "default" | "high"`), `notes: string`, `governing_law: string`
  - Verified exact fields of `PlaybookRule` (`shared/types.ts:51-70`):
    - `id: string`, `topic: string`, `preferred: string`, `alternates: AlternatePosition[]` (`{ rank: number; text: string; risk: RiskLevel }`), `avoid: string`, `risk: RiskLevel` (`"green" | "yellow" | "red"`), `sample_language: string`, `escalate_when: string`, `source_quote: string`, `raise_mode: RaiseMode` (`"proactive" | "reactive" | "either"`), `confidence: number`, `rationale: string`, `source_quote_verification?: QuoteVerification`

### 1.2 Exact Types to Export in `shared/processing_types.ts`

All contracts from `PROJECT.md § Interface Contracts` (lines 74–208) verbatim, plus the companion helper types (`DecisionCatalogSummary`, `RedlineRule`, `SkippedOp`, `ReviewPipeline`, `ReviewPipelineResult`, `CreateReviewResponse`) needed by M1–M5:

```ts
import type {
  AlternatePosition,
  PlaybookRecord,
  RaiseMode,
  RiskLevel,
} from "./types.ts";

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

export interface DecisionCatalogSummary {
  id: string;
  title: string;
  description: string;
}

export interface RedlineRule {
  id: string;
  title: string;                 // mapped from PlaybookRule.topic
  guidance: string;              // formatted ACC guidance (preferred, alternates, avoid, escalate_when, sample_language)
  severity: "must" | "should";   // "must" when risk === "red", else "should"
  risk: RiskLevel;
  preferred: string;
  alternates: AlternatePosition[];
  avoid: string;
  escalate_when: string;
  sample_language: string;
  raise_mode: RaiseMode;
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

export interface SkippedOp {
  op: EditOp;
  reason: string;
}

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
  skipped_ops: SkippedOp[];
  error: string | null;
  created_at: string;
  updated_at: string;
}

export interface ReviewPipelineResult {
  generalComment: string;
  docx: Uint8Array | null;
  ops: EditOp[];
  skipped: SkippedOp[];
  warnings: string[];
  outcome: ReviewOutcome;
  classification: ClassificationResult | null;
  priorDraft: PriorDraftAssessment | null;
}

export interface ReviewPipeline {
  run(reviewId: string): Promise<ReviewPipelineResult>;
}

export interface CreateReviewResponse {
  reviewId: string;
  status: "queued";
}
```

---

## 2. `src/db/processing_schema.sql` Blueprint

### 2.1 Exact DDL (from `PROJECT.md § SQLite Schema`, lines 210–216)

Coexists cleanly with `playbooks_v2` in `playbook.sqlite` — **zero `ALTER TABLE`** (satisfies `AGENTS.md` Rule 5).

```sql
-- Playbook Processing Pipeline SQLite Schema
-- Coexists with playbooks_v2 in playbook.sqlite (no ALTER TABLE).
-- Connections MUST execute:
--   PRAGMA foreign_keys = ON;
--   PRAGMA journal_mode = WAL;

CREATE TABLE IF NOT EXISTS processing_playbooks (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  is_universal INTEGER NOT NULL DEFAULT 0 CHECK(is_universal IN (0, 1)),
  version INTEGER NOT NULL DEFAULT 1,
  json TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS reviews (
  id TEXT PRIMARY KEY,
  file_name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('docx', 'pdf')),
  playbook_id TEXT,
  selection_mode TEXT NOT NULL CHECK(selection_mode IN ('manual', 'auto')),
  status TEXT NOT NULL CHECK(status IN ('queued', 'running', 'done', 'failed')),
  outcome TEXT CHECK(outcome IS NULL OR outcome IN ('redlined', 'skipped_non_agreement', 'rejected_not_legal', 'failed')),
  classification_json TEXT,
  prior_draft_json TEXT,
  general_comment TEXT,
  warnings_json TEXT NOT NULL DEFAULT '[]',
  skipped_ops_json TEXT NOT NULL DEFAULT '[]',
  error TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS jobs (
  id TEXT PRIMARY KEY,
  review_id TEXT NOT NULL REFERENCES reviews(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK(status IN ('queued', 'running', 'done', 'failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  lease_until INTEGER,
  error TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS blobs (
  review_id TEXT NOT NULL REFERENCES reviews(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK(role IN ('input', 'output')),
  bytes BLOB NOT NULL,
  PRIMARY KEY (review_id, role)
);

CREATE INDEX IF NOT EXISTS idx_jobs_status_lease ON jobs(status, lease_until);
CREATE INDEX IF NOT EXISTS idx_jobs_review_id ON jobs(review_id);
CREATE INDEX IF NOT EXISTS idx_reviews_created_at ON reviews(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_reviews_status ON reviews(status);
CREATE INDEX IF NOT EXISTS idx_processing_playbooks_universal ON processing_playbooks(is_universal);
```

### 2.2 `bun:sqlite` Gotchas & Edge Cases
1. **`db.exec(sql)` vs `db.query(sql).run()`:** In `bun:sqlite`, `db.query(sql).run()` only executes the **first** SQL statement in a multi-statement string. Schema initialization MUST use `db.exec(sql)` (which runs every statement in `processing_schema.sql`).
2. **`PRAGMA foreign_keys = ON;` is per-connection and OFF by default:** SQLite disables foreign-key enforcement unless enabled on every newly opened `Database` instance. M4's DB helper and M1's `tests/shared/schema.test.ts` MUST run `db.exec("PRAGMA foreign_keys = ON;")` on open so FK violations on `jobs.review_id` and `blobs.review_id` are actually enforced.
3. **`PRAGMA journal_mode = WAL;` on `:memory:` DBs:** Safe to execute; SQLite returns `'memory'` without throwing. For file-backed `playbook.sqlite`, also set `PRAGMA busy_timeout = 5000;` in M4 so concurrent HTTP + worker writes do not fail with `SQLITE_BUSY`.
4. **No `AUTOINCREMENT` → clean `sqlite_master`:** Because all 4 tables use `TEXT PRIMARY KEY` (or composite PK), loading `processing_schema.sql` into a fresh `:memory:` DB produces **exact** table list `["blobs", "jobs", "processing_playbooks", "reviews"]` with no `sqlite_sequence` table.
5. **5,000+ playbook lookup performance:** `processing_playbooks.id TEXT PRIMARY KEY` creates an automatic B-tree index in SQLite; point lookups by `id` are O(log N) (< 1 ms, well under the 50 ms p95 target).

---

## 3. `playbooks/` Catalog & 10+1 ACC Playbooks Blueprint

### 3.1 File Organization
- Place each playbook as a validated JSON file matching `CatalogPlaybook`:
  - `playbooks/pb-mutual-nda.json`
  - `playbooks/pb-saas-msa.json`
  - `playbooks/pb-commercial-lease.json`
  - `playbooks/pb-employment.json`
  - `playbooks/pb-loan-credit.json`
  - `playbooks/pb-dpa.json`
  - `playbooks/pb-software-license.json`
  - `playbooks/pb-consulting-ica.json`
  - `playbooks/pb-vendor-supply.json`
  - `playbooks/pb-ma-apa.json`
  - `playbooks/pb-universal-other.json`
- `playbooks/catalog.ts` statically imports all 11 JSON files (requires `"resolveJsonModule": true` in `tsconfig.json`; works natively in Bun with zero CWD-relative `fs.readFileSync` fragility).

### 3.2 Exact Exported Helpers in `playbooks/catalog.ts`

```ts
import type { PlaybookRecord, PlaybookRule } from "../shared/types.ts";
import type {
  CatalogPlaybook,
  DecisionCatalogSummary,
  RedlineRule,
} from "../shared/processing_types.ts";

export const UNIVERSAL_PLAYBOOK_ID = "pb-universal-other" as const;
export const UNIVERSAL_PLAYBOOK_ALIAS = "default-best-practices" as const;

/** Returns all 11 catalog playbooks (10 specific + 1 universal). */
export function getCatalogPlaybooks(): CatalogPlaybook[];

/**
 * Resolves a catalog playbook by ID.
 * Maps alias "default-best-practices" -> "pb-universal-other".
 * Returns null if not found.
 */
export function getCatalogPlaybookById(id: string): CatalogPlaybook | null;

/**
 * Returns ONLY the 10 specific (non-universal) playbooks as compact
 * { id, title, description } entries for the 13-way Decision Model.
 * (The universal playbook corresponds to category "other_agreement".)
 */
export function getDecisionCatalogSummaries(): DecisionCatalogSummary[];

/**
 * Converts a CatalogPlaybook or PlaybookRecord's ACC rules into RedlineRule[]
 * for chunked redlining prompts.
 */
export function playbookRecordToRedlineRules(
  pb: CatalogPlaybook | PlaybookRecord,
): RedlineRule[];
```

**`playbookRecordToRedlineRules` mapping details:**
- Unwraps `const record = "record" in pb ? pb.record : pb;`
- For each `rule: PlaybookRule` in `record.rules`:
  - `id`: `rule.id`
  - `title`: `rule.topic`
  - `severity`: `rule.risk === "red" ? "must" : "should"`
  - `risk`: `rule.risk`
  - `preferred`, `alternates`, `avoid`, `escalate_when`, `sample_language`, `raise_mode`: copied directly
  - `guidance`: structured multi-line string combining:
    - `Preferred (${rule.risk}): ${rule.preferred}`
    - `Alternates: ${rule.alternates.map(a => `[#${a.rank} ${a.risk}] ${a.text}`).join(" | ")}` (when non-empty)
    - `Avoid (deal-breaker): ${rule.avoid}` (when non-empty)
    - `Escalate when: ${rule.escalate_when}` (when non-empty)
    - `Sample language: "${rule.sample_language}"` (when non-empty)

### 3.3 The 10 Specific Dummy Playbooks + 1 Universal Playbook

Every playbook MUST:
1. Pass `assertPlaybookRecord(pb.record)` (`shared/catalog.ts:1216-1232`): non-empty `name`, `brief.intent = "full_playbook"`, valid `brief.audience`, non-empty `brief.our_side`, `rules.length` between 6 and 8, every rule having unique `id`, non-empty `topic`, substantive `preferred` (never starting with `N/A`, `Maintain`, `Keep the clause`, etc.), 1–2 ranked `alternates` (`rank: 1`, `rank: 2`), concrete `avoid`, valid `risk` (`"green" | "yellow" | "red"` — include at least 1–2 `"red"` rules per playbook so `severity: "must"` is exercised!), concrete `sample_language`, domain-appropriate `escalate_when`, non-empty `source_quote`, valid `raise_mode`, `confidence: 1`, and `rationale`.
2. Respect `AGENTS.md § Varied customers — no SaaS default`: **ONLY `pb-saas-msa` may mention SaaS/subscription/uptime/SLA**. All other 10 playbooks MUST strictly use their own `agreement_type` and `party_vocabulary` (verified by a unit test asserting `!/\bSaaS\b/i.test(JSON.stringify(pb))` for every playbook with `id !== "pb-saas-msa"`).

| # | `id` | `title` | `isUniversal` | `agreement_type` | `party_vocabulary` | `brief.our_side` | `brief.governing_law` | 6–8 Substantive ACC Rule Topics |
|---|---|---|---|---|---|---|---|---|
| 1 | `pb-mutual-nda` | Mutual Non-Disclosure Agreement | `false` | `mutual NDA` | `Disclosing Party / Receiving Party` | `disclosing party` | `Delaware` | 1. Definition of Confidential Information (`green`)<br>2. Term & Confidentiality Survival (`green`)<br>3. Permitted Purpose & Restricted Use (`red`)<br>4. Compelled Legal Disclosure (`yellow`)<br>5. Residuals Clause Prohibition (`red`)<br>6. Return or Destruction of Materials (`green`)<br>7. Equitable / Injunctive Relief (`yellow`) |
| 2 | `pb-saas-msa` | SaaS Subscription & Master Services Agreement | `false` | `SaaS subscription & master services agreement` | `Customer / Provider` | `buyer / customer / licensee` | `Delaware` | 1. Fees, Price Caps & Auto-Renewal (`yellow`)<br>2. Service Level Agreement & Uptime Credits (`yellow`)<br>3. Limitation of Liability & Supercap (`red`)<br>4. IP & Data Breach Indemnification (`red`)<br>5. Customer Data Ownership & Export (`green`)<br>6. Termination for Cause & Transition (`yellow`)<br>7. Data Security & SOC 2 Compliance (`green`) |
| 3 | `pb-commercial-lease` | Commercial Office Lease Agreement | `false` | `commercial office lease` | `Landlord / Tenant` | `tenant / lessee` | `New York` | 1. Base Rent & Annual Escalation Cap (`yellow`)<br>2. Operating Expenses (CAM) Cap & Audit Rights (`yellow`)<br>3. Structural vs. Interior Maintenance (`green`)<br>4. Assignment, Subletting & Permitted Transfers (`red`)<br>5. Default Notice & Cure Periods (`red`)<br>6. Holdover Rent Penalty Cap (`yellow`)<br>7. Quiet Enjoyment & Surrender Condition (`green`) |
| 4 | `pb-employment` | Employment Agreement | `false` | `employment agreement` | `Employer / Employee` | `employer` | `Delaware` | 1. At-Will Employment & Cause Definition (`green`)<br>2. Compensation, Bonus Discretion & Clawback (`yellow`)<br>3. IP Assignment & Work-Made-for-Hire (`red`)<br>4. Confidentiality & Return of Company Property (`red`)<br>5. Non-Solicitation of Employees & Clients (`yellow`)<br>6. Post-Employment Non-Compete Enforceability (`red`)<br>7. Severance Conditioned on General Release (`yellow`) |
| 5 | `pb-loan-credit` | Commercial Loan & Credit Facility Agreement | `false` | `senior credit facility` | `Lender / Borrower` | `borrower / obligor` | `New York` | 1. Conditions Precedent to Closing & Borrowing (`yellow`)<br>2. Interest Margin & Voluntary Prepayment Without Penalty (`green`)<br>3. Financial Covenants, Headroom & Equity Cure (`red`)<br>4. Negative Covenants & Permitted Baskets (`yellow`)<br>5. Financial Reporting & Material Adverse Effect Threshold (`green`)<br>6. Events of Default & Cure Grace Periods (`red`)<br>7. Lender Assignment & Disqualified Institutions (`yellow`) |
| 6 | `pb-dpa` | Data Processing Agreement (DPA) | `false` | `data processing agreement` | `Controller / Processor` | `controller / customer` | `England & Wales` | 1. Processing Scope & Documented Instructions (`red`)<br>2. Sub-processor Prior Notice & Objection Right (`yellow`)<br>3. Technical & Organizational Security Measures (TOMs) (`green`)<br>4. Personal Data Breach Notification (≤48 Hours) (`red`)<br>5. Data Subject Rights & DPIA Assistance (`green`)<br>6. International Transfers & SCCs (`red`)<br>7. Audit Rights & Post-Termination Deletion (`yellow`) |
| 7 | `pb-software-license` | Enterprise Software License Agreement | `false` | `enterprise software license` | `Licensor / Licensee` | `licensee / customer` | `California` | 1. License Grant, Scope & Affiliate Use (`green`)<br>2. Usage Audit Frequency & Over-Deployment Cure (`yellow`)<br>3. Performance Warranties & Non-Conformity Remedy (`green`)<br>4. Third-Party IP Infringement Indemnification (`red`)<br>5. Limitation of Liability & Consequential Damages (`red`)<br>6. Source Code Escrow Release Triggers (`yellow`)<br>7. Maintenance & Support Renewal Fee Caps (`yellow`) |
| 8 | `pb-consulting-ica` | Independent Contractor & Consulting Agreement | `false` | `independent contractor / consulting agreement` | `Company / Consultant` | `company / client` | `California` | 1. Independent Contractor Status & Tax Indemnity (`red`)<br>2. Deliverables, Milestones & Acceptance Testing (`green`)<br>3. Work-Made-for-Hire & Background IP License (`red`)<br>4. Fees, Invoicing & Pre-Approved Expenses (`green`)<br>5. Confidentiality & Conflict of Interest (`yellow`)<br>6. Termination for Convenience & Wind-Down (`yellow`)<br>7. Commercial General Liability & E&O Insurance (`yellow`) |
| 9 | `pb-vendor-supply` | Vendor Master Supply & Procurement Agreement | `false` | `master supply & procurement agreement` | `Buyer / Supplier` | `buyer / purchaser` | `Delaware` | 1. Purchase Orders, Binding Forecasts & Order Precedence (`green`)<br>2. Pricing Firmness & Cost Increase Cap (`yellow`)<br>3. Delivery, Title & Risk of Loss (FOB Destination) (`yellow`)<br>4. Inspection, Rejection & Warranty Remedies (`green`)<br>5. Product Liability & Recall Indemnification (`red`)<br>6. Supply Continuity, Allocation & Force Majeure (`red`)<br>7. Payment Terms (Net 45/60) & Invoice Disputes (`green`) |
| 10 | `pb-ma-apa` | M&A Asset Purchase Agreement (APA) | `false` | `asset purchase agreement` | `Buyer / Seller` | `buyer` | `Delaware` | 1. Purchased Assets vs. Excluded Liabilities Ring-Fence (`red`)<br>2. Purchase Price Working Capital Adjustment & Escrow (`yellow`)<br>3. Representations & Warranties (Knowledge & Materiality Scrape) (`yellow`)<br>4. Indemnification Deductible Basket, Cap & Fraud Carve-Out (`red`)<br>5. Interim Operating Covenants Before Closing (`green`)<br>6. Seller Non-Compete & Transition Services (`yellow`)<br>7. Closing Conditions & Outside Drop-Dead Date (`green`) |
| U | `pb-universal-other` (alias: `default-best-practices`) | Universal Commercial Contract Best Practices | `true` | `other commercial agreement` | `Party A / Party B` | `either / neutral` | `""` | 1. Ambiguous Definitions & Undefined Obligations (`yellow`)<br>2. Uncapped or One-Sided Unlimited Liability (`red`)<br>3. Asymmetric or Uncapped Indemnification (`red`)<br>4. Unilateral Amendment & Silent Auto-Renewal (`red`)<br>5. Termination Without Notice or Cure Period (`yellow`)<br>6. Unclear Intellectual Property Ownership (`red`)<br>7. Baseline Confidentiality Obligations (`green`)<br>8. Governing Law, Venue & Asymmetric Fee-Shifting (`yellow`) |

### 3.4 Recommended Unit Tests (`tests/shared/`)
1. `tests/shared/schema.test.ts`:
   - Loads `src/db/processing_schema.sql` into `new Database(":memory:")` via `db.exec(sql)` with `PRAGMA foreign_keys = ON;`.
   - Asserts `sqlite_master` tables are exactly `["blobs", "jobs", "processing_playbooks", "reviews"]`.
   - Asserts `jobs` columns include `status`, `attempts`, `lease_until`, `error`.
   - Asserts CHECK constraints reject invalid `reviews.kind`, `reviews.selection_mode`, `reviews.status`, `reviews.outcome`, `jobs.status`, `blobs.role`.
   - Asserts FK constraints reject `jobs` / `blobs` referencing a non-existent `review_id`.
2. `tests/shared/playbooks.test.ts`:
   - `getCatalogPlaybooks()` returns 11 playbooks: 10 with `isUniversal === false`, 1 with `isUniversal === true` (`pb-universal-other`).
   - `getDecisionCatalogSummaries()` returns 10 summaries (none is `pb-universal-other`), each with non-empty `id`, `title`, `description`.
   - `getCatalogPlaybookById("default-best-practices")?.id === "pb-universal-other"` and `getCatalogPlaybookById("unknown") === null`.
   - Every playbook passes `assertPlaybookRecord(pb.record)` and has 6–8 rules.
   - Non-SaaS hygiene: for every playbook where `pb.id !== "pb-saas-msa"`, `JSON.stringify(pb)` does NOT match `/\bSaaS\b/i`.
   - `playbookRecordToRedlineRules(pb)` returns 1 `RedlineRule` per `PlaybookRule` with `severity === "must"` iff `risk === "red"` and non-empty `guidance`.
