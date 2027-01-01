import type {
  CatalogPlaybook,
  ClassificationResult,
  DocxEngine,
  EditOp,
  LlmProvider,
  Paragraph,
  PdfIngest,
  PriorDraftAssessment,
  SkippedOp,
} from "../../shared/processing_types.ts";
import { UNIVERSAL_PLAYBOOK_ID } from "../../playbooks/catalog.ts";
import type { ProcessingRepos } from "../db/repo/index.ts";
import { createDocxEngine } from "../docx/engine.ts";
import { createPdfIngest } from "../pdf/ingest.ts";
import { chunkParagraphs, DEFAULT_CHUNK_TOKEN_BUDGET } from "../review/chunker.ts";
import {
  assertClassification,
  classificationParts,
  combineClassifications,
  repairClassification,
} from "../review/classifier.ts";
import { assessPriorDraft } from "../review/prior-draft.ts";
import { reviewChunkWithRetry } from "../review/validate.ts";
import { createOpenRouterLlmProvider } from "../llm/openai.ts";
import {
  clearReviewRuntimeContext,
  getReviewRuntimeContext,
} from "../server/runtime-context.ts";
import { recordSessionLog } from "../server/session-logs.ts";

export interface ReviewPipelineDeps {
  repos: ProcessingRepos;
  llm: LlmProvider;
  docxEngine?: DocxEngine;
  pdfIngest?: PdfIngest;
  maxConcurrency?: number;
  maxChunkTokens?: number;
  reviewerAuthor?: string;
}

/**
 * Runs an async mapper over `items` with at most `limit` promises in flight,
 * preserving output order matching `items`.
 */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) return [];
  const cap = Math.max(1, Math.floor(limit));
  const results = new Array<R>(items.length);
  let nextIndex = 0;

  async function runLane(): Promise<void> {
    while (true) {
      const idx = nextIndex++;
      if (idx >= items.length) return;
      results[idx] = await worker(items[idx]!, idx);
    }
  }

  const laneCount = Math.min(cap, items.length);
  const lanes: Promise<void>[] = [];
  for (let i = 0; i < laneCount; i++) {
    lanes.push(runLane());
  }
  await Promise.all(lanes);
  return results;
}

export function createReviewPipeline(
  deps: ReviewPipelineDeps,
): (reviewId: string) => Promise<void> {
  const docxEngine = deps.docxEngine ?? createDocxEngine();
  const pdfIngest = deps.pdfIngest ?? createPdfIngest(docxEngine);
  const maxConcurrency = Math.max(1, deps.maxConcurrency ?? 4);
  const maxChunkTokens = deps.maxChunkTokens ?? DEFAULT_CHUNK_TOKEN_BUDGET;
  const reviewerAuthor = deps.reviewerAuthor ?? "Playbook Reviewer";

  return async function processReview(reviewId: string): Promise<void> {
    const runtimeCtx = getReviewRuntimeContext(reviewId);
    const sessionId = runtimeCtx?.sessionId;
    const activeLlm: LlmProvider =
      runtimeCtx?.apiKey || runtimeCtx?.model
        ? createOpenRouterLlmProvider({
            apiKey: runtimeCtx.apiKey,
            model: runtimeCtx.model,
          })
        : deps.llm;

    try {
      await runReviewBody(reviewId, activeLlm, sessionId);
    } catch (err) {
      recordSessionLog(sessionId, "error", "review.failed", {
        reviewId,
        error: err instanceof Error ? err.message : String(err),
      });
      throw err;
    } finally {
      clearReviewRuntimeContext(reviewId);
    }
  };

  async function runReviewBody(
    reviewId: string,
    llm: LlmProvider,
    sessionId?: string,
  ): Promise<void> {
    const review = deps.repos.reviews.getById(reviewId);
    if (!review) {
      throw new Error(`Review not found: ${reviewId}`);
    }

    const inputBytes = deps.repos.blobs.get(reviewId, "input");
    if (!inputBytes || inputBytes.byteLength === 0) {
      throw new Error(`Input blob missing for review ${reviewId}`);
    }

    deps.repos.reviews.markRunning(reviewId);
    recordSessionLog(sessionId, "info", "review.started", {
      reviewId,
      fileName: review.file_name,
      kind: review.kind,
      selectionMode: review.selection_mode,
    });

    const warnings: string[] = [...review.warnings];

    // 1. Ingest: PDF -> reconstructed DOCX, or use original DOCX directly
    let workingDocx: Uint8Array;
    if (review.kind === "pdf") {
      const converted = await pdfIngest.pdfToDocx(inputBytes);
      workingDocx = converted.docx;
      for (const w of converted.warnings) {
        if (!warnings.includes(w)) warnings.push(w);
      }
    } else {
      workingDocx = inputBytes;
    }

    // 2. Deterministic prior-draft / counterparty-response assessment
    const priorDraft: PriorDraftAssessment = await assessPriorDraft(
      inputBytes,
      review.kind,
      docxEngine,
    );

    if (priorDraft.isCounterpartyResponse && !warnings.includes("counterparty_response")) {
      warnings.push("counterparty_response");
    }

    // Persist priorDraft immediately so callers can observe it even if downstream steps fail
    deps.repos.reviews.updateStatus(reviewId, {
      prior_draft: priorDraft,
      warnings,
    });

    // 3. Extract paragraphs for classification & chunked review
    const paragraphs: Paragraph[] = await docxEngine.readParagraphs(workingDocx);

    // 4. Resolve playbook: 13-way auto classification vs manual selection
    let classification: ClassificationResult | null = null;
    let selectedPlaybook: CatalogPlaybook | null = null;

    if (review.selection_mode === "auto") {
      const allPlaybooks = deps.repos.playbooks.list();
      const specificCatalog = allPlaybooks
        .filter((p) => !p.isUniversal)
        .map((p) => ({
          id: p.id,
          title: p.title,
          description: p.description,
        }));
      const validSpecificIds = specificCatalog.map((p) => p.id);

      const rawClassifications = await mapWithConcurrency(
        classificationParts(paragraphs),
        maxConcurrency,
        (part) => llm.classifyDocument(part, review.file_name, specificCatalog),
      );
      classification = combineClassifications(
        rawClassifications.map((raw) => repairClassification(raw, validSpecificIds)),
      );
      assertClassification(classification, validSpecificIds);
      recordSessionLog(sessionId, "info", "review.classified", {
        reviewId,
        category: classification.category,
        detectedType: classification.detected_document_type,
        matchedPlaybookId: classification.matched_playbook_id,
        confidence: classification.confidence,
      });

      if (classification.category === "not_a_legal_document") {
        if (!warnings.includes("not_a_legal_document")) {
          warnings.push("not_a_legal_document");
        }
        const generalComment =
          `Document rejected without redlining: classified as not a legal document ` +
          `(${classification.detected_document_type}). ${classification.rationale}`;
        deps.repos.reviews.markDone(reviewId, {
          outcome: "rejected_not_legal",
          playbook_id: null,
          classification,
          prior_draft: priorDraft,
          general_comment: generalComment,
          warnings,
          skipped_ops: [],
        });
        recordSessionLog(sessionId, "info", "review.completed", {
          reviewId,
          outcome: "rejected_not_legal",
        });
        return;
      }

      if (classification.category === "other_legal_document") {
        if (!warnings.includes("other_legal_document")) {
          warnings.push("other_legal_document");
        }
        const generalComment =
          `Document skipped without contract redlining: classified as a non-agreement legal document ` +
          `(${classification.detected_document_type}). ${classification.rationale}`;
        deps.repos.reviews.markDone(reviewId, {
          outcome: "skipped_non_agreement",
          playbook_id: null,
          classification,
          prior_draft: priorDraft,
          general_comment: generalComment,
          warnings,
          skipped_ops: [],
        });
        recordSessionLog(sessionId, "info", "review.completed", {
          reviewId,
          outcome: "skipped_non_agreement",
        });
        return;
      }

      if (
        classification.category === "matched_playbook" &&
        classification.matched_playbook_id
      ) {
        selectedPlaybook = deps.repos.playbooks.getById(
          classification.matched_playbook_id,
        );
      }

      if (!selectedPlaybook) {
        selectedPlaybook =
          deps.repos.playbooks.getUniversal() ??
          deps.repos.playbooks.getById(UNIVERSAL_PLAYBOOK_ID);
      }
    } else {
      if (!review.playbook_id) {
        throw new Error(`Manual review ${reviewId} is missing playbook_id`);
      }
      selectedPlaybook = deps.repos.playbooks.getById(review.playbook_id);
    }

    if (!selectedPlaybook) {
      throw new Error(
        `Unable to resolve playbook for review ${reviewId} (playbook_id=${String(review.playbook_id)})`,
      );
    }

    // Persist resolved playbook & classification before chunk review
    deps.repos.reviews.updateStatus(reviewId, {
      playbook_id: selectedPlaybook.id,
      classification,
      prior_draft: priorDraft,
      warnings,
    });

    // 5. Lossless paragraph chunking + bounded-concurrency LLM review with 1 retry
    const chunks = chunkParagraphs(paragraphs, maxChunkTokens);
    interface ChunkOutcome {
      valid: EditOp[];
      skipped: SkippedOp[];
      error?: string;
      fatalAuth?: boolean;
    }
    const chunkResults = await mapWithConcurrency<Paragraph[], ChunkOutcome>(
      chunks,
      maxConcurrency,
      async (chunk) => {
        try {
          const res = await reviewChunkWithRetry(
            llm,
            chunk,
            selectedPlaybook!,
            priorDraft,
          );
          return { valid: res.valid, skipped: res.skipped };
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          const status =
            typeof (err as { status?: unknown })?.status === "number"
              ? (err as { status: number }).status
              : undefined;
          const fatalAuth =
            status === 401 || status === 403 || /\b(401|403)\b/.test(msg);
          return { valid: [], skipped: [], error: msg, fatalAuth };
        }
      },
    );

    const validOps: EditOp[] = [];
    const skippedOps: SkippedOp[] = [];
    let failedChunks = 0;
    let firstChunkError: string | null = null;

    for (let i = 0; i < chunkResults.length; i++) {
      const res = chunkResults[i]!;
      if (res.error) {
        if (res.fatalAuth) {
          throw new Error(res.error);
        }
        failedChunks += 1;
        if (firstChunkError === null) firstChunkError = res.error;
        warnings.push(
          `Chunk ${i + 1}/${chunkResults.length} review failed and was skipped: ${res.error}`,
        );
      } else {
        for (const op of res.valid) validOps.push(op);
        for (const sk of res.skipped) skippedOps.push(sk);
      }
    }

    if (chunkResults.length > 0 && failedChunks === chunkResults.length) {
      throw new Error(
        firstChunkError ?? "All document chunks failed during LLM review",
      );
    }

    const sectionByParagraphId = new Map<string, string[]>();
    for (const p of paragraphs) {
      sectionByParagraphId.set(p.id, p.sectionPath);
    }
    const enrichedValidOps: EditOp[] = validOps.map((op) => ({
      ...op,
      sectionPath: op.sectionPath ?? sectionByParagraphId.get(op.paragraphId) ?? [],
    }));

    // 6. Generate general reviewer summary comment
    const summaryClassification: ClassificationResult = classification ?? {
      category: selectedPlaybook.isUniversal
        ? "other_agreement"
        : "matched_playbook",
      matched_playbook_id: selectedPlaybook.isUniversal
        ? null
        : selectedPlaybook.id,
      detected_document_type:
        selectedPlaybook.record.agreement_type || selectedPlaybook.title,
      confidence: 1,
      rationale: `Manually selected playbook ${selectedPlaybook.title} (${selectedPlaybook.id}).`,
    };

    const generalComment = await llm.summarize(
      enrichedValidOps,
      selectedPlaybook,
      priorDraft,
      summaryClassification,
    );

    // 7. Apply edit plan atomically via DocxEngine (preserving counterparty revisions when present)
    const outputDocx = await docxEngine.applyPlan(workingDocx, enrichedValidOps, {
      author: reviewerAuthor,
      existingRevisions: priorDraft.isCounterpartyResponse ? "keep" : undefined,
      generalComment,
    });

    deps.repos.blobs.put(reviewId, "output", outputDocx);

    deps.repos.reviews.markDone(reviewId, {
      outcome: "redlined",
      playbook_id: selectedPlaybook.id,
      classification,
      prior_draft: priorDraft,
      general_comment: generalComment,
      warnings,
      applied_ops: enrichedValidOps,
      skipped_ops: skippedOps,
    });
    recordSessionLog(sessionId, "info", "review.completed", {
      reviewId,
      outcome: "redlined",
      playbookId: selectedPlaybook.id,
      chunks: chunks.length,
      appliedOps: enrichedValidOps.length,
      skippedOps: skippedOps.length,
      isCounterpartyResponse: priorDraft.isCounterpartyResponse,
    });
  }
}
