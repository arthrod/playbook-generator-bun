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
  /** Internal explanation for the reviewing attorney (never embedded in the deliverable DOCX). */
  internal_comment: string;
  /** Counterparty-facing comment placed in the redlined DOCX (null/omitted when a clean edit speaks for itself). */
  comment_in_redline?: string | null;
  /** Resolved document section path so the attorney can skim changes by section. */
  sectionPath?: string[];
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
    documentText: string,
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
  applied_ops: EditOp[];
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
