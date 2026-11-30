import { Fragment, h, type TargetedSubmitEvent } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { AppHeader, Card, ErrorBox, GhostButton, PrimaryButton } from "./ui.tsx";
import type {
  CatalogPlaybook,
  CreateReviewResponse,
  DocumentCategory,
  ReviewOutcome,
  ReviewRecord,
} from "../shared/processing_types.ts";

interface ProcessorScreenProps {
  onBack: () => void;
  onOpenLibrary?: () => void;
}

const POLL_INTERVAL_MS = 1200;
const MAX_POLL_INTERVAL_MS = 9600;

function formatCategoryLabel(category: DocumentCategory): string {
  switch (category) {
    case "matched_playbook":
      return "Matched Playbook";
    case "other_agreement":
      return "Other Agreement (Universal Rules)";
    case "other_legal_document":
      return "Other Legal Document";
    case "not_a_legal_document":
      return "Not a Legal Document";
  }
}

function categoryBadgeClass(category: DocumentCategory): string {
  switch (category) {
    case "matched_playbook":
      return "pb-badge pb-badge-ok";
    case "other_agreement":
      return "pb-badge pb-badge-mark";
    case "other_legal_document":
      return "pb-badge pb-badge-warn";
    case "not_a_legal_document":
      return "pb-badge pb-badge-err";
  }
}

function statusBadgeClass(
  status: ReviewRecord["status"],
  outcome: ReviewOutcome | null,
): string {
  if (status === "queued" || status === "running") {
    return "pb-badge pb-badge-mark";
  }
  if (status === "failed" || outcome === "failed" || outcome === "rejected_not_legal") {
    return "pb-badge pb-badge-err";
  }
  if (outcome === "skipped_non_agreement") {
    return "pb-badge pb-badge-warn";
  }
  return "pb-badge pb-badge-ok";
}

function formatStatusLabel(review: ReviewRecord): string {
  if (review.status === "queued") return "Queued";
  if (review.status === "running") return "Processing…";
  if (review.status === "failed") return "Failed";
  switch (review.outcome) {
    case "redlined":
      return "Redlined";
    case "skipped_non_agreement":
      return "Skipped (Non-Agreement)";
    case "rejected_not_legal":
      return "Rejected (Not Legal)";
    case "failed":
      return "Failed";
    default:
      return "Done";
  }
}

export function ProcessorScreen({ onBack, onOpenLibrary }: ProcessorScreenProps) {
  const [playbooks, setPlaybooks] = useState<CatalogPlaybook[]>([]);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [reviews, setReviews] = useState<ReviewRecord[]>([]);
  const [reviewsError, setReviewsError] = useState<string | null>(null);
  const [reviewSelection, setReviewSelection] = useState<{
    id: string | null;
    pendingIds: string[];
  }>({ id: null, pendingIds: [] });
  const [selectedPlaybookId, setSelectedPlaybookId] = useState<string>("");
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [showPdfPreview, setShowPdfPreview] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const latestReviewsRequest = useRef(0);

  async function fetchPlaybooks(): Promise<void> {
    setCatalogError(null);
    try {
      const res = await fetch("/api/processing/playbooks");
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as CatalogPlaybook[];
      if (!Array.isArray(data)) throw new Error("Invalid response");
      setPlaybooks(data);
    } catch (err: unknown) {
      const detail = err instanceof Error ? err.message : String(err);
      setCatalogError(`Could not load playbook catalog. ${detail}`);
    }
  }

  async function fetchReviews(): Promise<boolean | undefined> {
    const request = ++latestReviewsRequest.current;
    try {
      const res = await fetch("/api/reviews");
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as ReviewRecord[];
      if (request !== latestReviewsRequest.current) return;
      if (!Array.isArray(data)) throw new Error("Invalid response");
      const listedIds = new Set(data.map((review) => review.id));
      setReviews(data);
      setReviewSelection((prev) => {
        const pendingIds = prev.pendingIds.filter((id) => !listedIds.has(id));
        const keepSelection = prev.id !== null && (listedIds.has(prev.id) || pendingIds.includes(prev.id));
        return { id: keepSelection ? prev.id : data[0]?.id ?? null, pendingIds };
      });
      setReviewsError(null);
      return true;
    } catch (err: unknown) {
      if (request !== latestReviewsRequest.current) return;
      const detail = err instanceof Error ? err.message : String(err);
      setReviewsError(`Could not refresh reviews. ${detail}`);
      return false;
    }
  }

  useEffect(() => {
    void fetchPlaybooks();
    void fetchReviews();
  }, []);

  const shouldPoll = reviewSelection.pendingIds.length > 0 || reviews.some(
    (r) => r.status === "queued" || r.status === "running",
  );

  useEffect(() => {
    if (!shouldPoll) return;
    let stopped = false;
    let delay = POLL_INTERVAL_MS;
    async function poll() {
      const refreshed = await fetchReviews();
      if (stopped) return;
      if (refreshed === true) delay = POLL_INTERVAL_MS;
      if (refreshed === false) delay = Math.min(delay * 2, MAX_POLL_INTERVAL_MS);
      timer = window.setTimeout(poll, delay);
    }
    let timer = window.setTimeout(poll, delay);
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [shouldPoll]);

  async function handleSubmit(e: TargetedSubmitEvent<HTMLFormElement>): Promise<void> {
    e.preventDefault();
    setErrorMessage(null);
    if (!selectedFile) {
      setErrorMessage("Please select a .docx or .pdf file to process.");
      return;
    }

    setUploading(true);
    try {
      const form = new FormData();
      form.append("file", selectedFile);
      if (selectedPlaybookId.trim() !== "") {
        form.append("playbookId", selectedPlaybookId.trim());
      }

      const res = await fetch("/api/reviews", {
        method: "POST",
        body: form,
      });

      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: string } | null;
        throw new Error(body?.error || `Upload failed (${res.status})`);
      }

      const created = (await res.json()) as CreateReviewResponse;
      setSelectedFile(null);
      if (fileInputRef.current) {
        fileInputRef.current.value = "";
      }
      setShowPdfPreview(false);
      setReviewSelection((prev) => ({
        id: created.reviewId,
        pendingIds: [...prev.pendingIds, created.reviewId],
      }));
      void fetchReviews();
    } catch (err: unknown) {
      setErrorMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setUploading(false);
    }
  }

  const selectedReview =
    reviews.find((r) => r.id === reviewSelection.id) ?? null;

  const playbookTitleById = new Map<string, string>();
  for (const pb of playbooks) {
    playbookTitleById.set(pb.id, pb.title);
  }

  return (
    <div className="playbook-theme" data-testid="processor-screen">
      <AppHeader
        activeView="processor"
        onOpenBuilder={onBack}
        onOpenProcessor={() => {}}
        onOpenLibrary={onOpenLibrary}
      />

      <main className="app-content-wide space-y-6">
        <section className="app-hero">
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div className="flex-1 min-w-[280px]">
              <p className="app-eyebrow">
                / Playbook processing pipeline <span>·</span> 13-way auto-detect <span>·</span> Deliverable redlines
              </p>
              <h1>
                Process &amp; <mark>Redline Agreement</mark>.
              </h1>
              <p>
                Upload a DOCX or PDF. Auto-Detect routes across 10 agreement playbooks plus universal rules, detects counterparty redlines and comments, and separates internal attorney notes from deliverable DOCX comments.
              </p>
            </div>
            <div className="shrink-0">
              <GhostButton onClick={onBack}>← Back to Playbook Builder</GhostButton>
            </div>
          </div>
        </section>

        <Card>
          <form onSubmit={(e) => void handleSubmit(e)} className="space-y-5">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
              <div>
                <label
                  htmlFor="processor-file"
                  className="pb-mono-label block text-[11px] text-[var(--ink)] mb-2"
                >
                  Agreement File (.docx or .pdf)
                </label>
                <div className="pb-file-picker">
                  <input
                    id="processor-file"
                    ref={fileInputRef}
                    type="file"
                    accept=".docx,.pdf"
                    disabled={uploading}
                    onChange={(e) => {
                      const files = e.currentTarget.files;
                      setSelectedFile(files?.[0] ?? null);
                    }}
                    className="sr-only"
                  />
                  <label
                    htmlFor="processor-file"
                    className="demo-button !py-2 !px-3.5 shrink-0 cursor-pointer"
                  >
                    Choose File
                  </label>
                  <span
                    className={`pb-file-name${selectedFile ? " has-file" : ""}`}
                    title={selectedFile ? selectedFile.name : "No file chosen"}
                  >
                    {selectedFile ? selectedFile.name : "No file chosen"}
                  </span>
                </div>
              </div>

              <div>
                <label
                  htmlFor="processor-playbook"
                  className="pb-mono-label block text-[11px] text-[var(--ink)] mb-2"
                >
                  Playbook Selection
                </label>
                <select
                  id="processor-playbook"
                  value={selectedPlaybookId}
                  onChange={(e) => setSelectedPlaybookId(e.currentTarget.value)}
                  className="block w-full min-h-[44px] px-3 py-2 text-sm text-[var(--ink)]"
                >
                  <option value="">Auto-Detect (13-Way Decision Model)</option>
                  {playbooks.map((pb) => (
                    <option key={pb.id} value={pb.id}>
                      {pb.title}
                      {pb.isUniversal ? " (Universal Fallback)" : ""}
                    </option>
                  ))}
                </select>
                {catalogError && (
                  <div className="mt-2 space-y-2">
                    <ErrorBox message={catalogError} />
                    <GhostButton onClick={() => void fetchPlaybooks()}>Retry catalog</GhostButton>
                  </div>
                )}
              </div>
            </div>

            {errorMessage && <ErrorBox message={errorMessage} />}

            <div className="flex flex-wrap items-center justify-between gap-3 pt-4 pb-rule-top">
              <span className="pb-mono-label text-[11px] text-[var(--muted)]">
                {playbooks.length} playbooks loaded in catalog
              </span>
              <PrimaryButton type="submit" disabled={uploading || !selectedFile}>
                {uploading ? "Uploading…" : "Submit for Processing"}
              </PrimaryButton>
            </div>
          </form>
        </Card>

        <div className="grid grid-cols-1 lg:grid-cols-[330px_minmax(0,1fr)] gap-6 items-start">
          <Card className="!p-5">
            <div className="flex items-center justify-between gap-2 pb-3 mb-4 pb-rule-bottom">
              <h2 className="!text-base !tracking-tight m-0">
                Recent Reviews ({reviews.length})
              </h2>
              <button
                type="button"
                onClick={() => void fetchReviews()}
                className="pb-mono-label text-[11px] text-[var(--ink)] pb-inline-link bg-transparent border-0 p-0"
              >
                Refresh
              </button>
            </div>

            {reviewsError && <ErrorBox message={reviewsError} />}
            {reviewSelection.pendingIds.length > 0 && (
              <p role="status" className="text-sm text-[var(--muted)]">Upload accepted. Waiting for the review to appear.</p>
            )}

            {reviews.length === 0 && reviewSelection.pendingIds.length === 0 && (
              <div className="border border-dashed border-[var(--faint)] bg-[var(--paper)] p-4">
                <p className="text-sm text-[var(--muted)] m-0 leading-relaxed">
                  No documents processed yet. Upload a DOCX or PDF above to begin automated classification and redlining.
                </p>
              </div>
            )}
            {reviews.length > 0 && (
              <ul className="space-y-2.5 m-0 p-0 list-none" aria-live="polite">
                {reviews.map((rev) => {
                  const isSelected = rev.id === reviewSelection.id;
                  return (
                    <li key={rev.id}>
                      <button
                        type="button"
                        onClick={() => {
                          setReviewSelection((prev) => ({ ...prev, id: rev.id }));
                          setShowPdfPreview(false);
                        }}
                        aria-current={isSelected ? "true" : undefined}
                        className={`pb-review-row${isSelected ? " is-selected" : ""}`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <span className="text-sm font-semibold text-[var(--ink)] truncate">
                            {rev.file_name}
                          </span>
                          <span
                            className={`shrink-0 ${statusBadgeClass(rev.status, rev.outcome)}`}
                          >
                            {formatStatusLabel(rev)}
                          </span>
                        </div>
                        <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[11px] text-[var(--muted)]">
                          <span className="pb-mono-label text-[10px] text-[var(--ink)]">
                            {rev.kind}
                          </span>
                          <span>·</span>
                          <span className="truncate">
                            {rev.playbook_id
                              ? playbookTitleById.get(rev.playbook_id) ?? rev.playbook_id
                              : rev.selection_mode === "auto"
                              ? "Auto"
                              : "Unassigned"}
                          </span>
                        </div>
                        {rev.prior_draft?.isCounterpartyResponse && (
                          <div className="mt-2">
                            <span className="pb-badge pb-badge-warn">
                              Counterparty Turn
                            </span>
                          </div>
                        )}
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </Card>

          <div>
            {!selectedReview ? (
              <Card>
                <p className="pb-mono-label text-[11px] text-[var(--muted)] m-0 mb-2">
                  Review Inspector
                </p>
                <p className="text-sm text-[var(--body-ink)] m-0 leading-relaxed max-w-[60ch]">
                  Select a review from the queue to inspect its 13-way classification, prior-draft counterparty assessment, reviewer summary, Attorney Skim View, and deliverable redlined outputs.
                </p>
              </Card>
            ) : (
              <Card>
                <div className="space-y-5">
                  <div className="flex flex-wrap items-start justify-between gap-3 pb-rule-bottom-ink pb-4">
                    <div className="flex-1 min-w-[220px]">
                      <h2 className="!text-xl m-0 text-[var(--ink)] break-words">
                        {selectedReview.file_name}
                      </h2>
                      <p className="font-mono text-[11px] text-[var(--muted)] mt-1.5 m-0">
                        ID: {selectedReview.id} · Mode: {selectedReview.selection_mode} · Created: {selectedReview.created_at}
                      </p>
                    </div>
                    <span
                      className={`shrink-0 ${statusBadgeClass(
                        selectedReview.status,
                        selectedReview.outcome,
                      )}`}
                    >
                      {formatStatusLabel(selectedReview)}
                    </span>
                  </div>

                  {selectedReview.error && (
                    <ErrorBox message={selectedReview.error} />
                  )}

                  {(selectedReview.classification || selectedReview.prior_draft) && (
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      {selectedReview.classification && (
                        <div className="pb-meta-panel space-y-2">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="pb-mono-label text-[10px] text-[var(--muted)]">
                              Decision Model
                            </span>
                            <span
                              className={categoryBadgeClass(
                                selectedReview.classification.category,
                              )}
                            >
                              {formatCategoryLabel(selectedReview.classification.category)}
                            </span>
                          </div>
                          <div className="text-sm text-[var(--ink)]">
                            <strong>{selectedReview.classification.detected_document_type}</strong>{" "}
                            <span className="font-mono text-[11px] text-[var(--muted)]">
                              ({Math.round(selectedReview.classification.confidence * 100)}% confidence)
                            </span>
                          </div>
                          <p className="text-xs text-[var(--body-ink)] leading-relaxed m-0">
                            {selectedReview.classification.rationale}
                          </p>
                        </div>
                      )}

                      {selectedReview.prior_draft && (
                        <div
                          className={
                            selectedReview.prior_draft.isCounterpartyResponse
                              ? "pb-meta-panel-warn space-y-2"
                              : "pb-meta-panel space-y-2"
                          }
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="pb-mono-label text-[10px] text-[var(--muted)]">
                              Prior-Draft Assessment
                            </span>
                            <span
                              className={
                                selectedReview.prior_draft.isCounterpartyResponse
                                  ? "pb-badge pb-badge-warn"
                                  : "pb-badge"
                              }
                            >
                              {selectedReview.prior_draft.isCounterpartyResponse
                                ? "Counterparty Response (Global Assessment)"
                                : "Clean Initial Draft"}
                            </span>
                          </div>
                          <p className="font-mono text-[11px] text-[var(--ink)] m-0">
                            Tracked changes: {selectedReview.prior_draft.changeCount} (
                            {selectedReview.prior_draft.insertionCount} ins /{" "}
                            {selectedReview.prior_draft.deletionCount} del) · Comments:{" "}
                            {selectedReview.prior_draft.commentCount}
                            {selectedReview.prior_draft.authors.length > 0
                              ? ` · Authors: ${selectedReview.prior_draft.authors.join(", ")}`
                              : ""}
                          </p>
                          <p className="text-xs text-[var(--body-ink)] leading-relaxed m-0">
                            {selectedReview.prior_draft.assessmentNote}
                          </p>
                        </div>
                      )}
                    </div>
                  )}

                  {selectedReview.warnings.length > 0 && (
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="pb-mono-label text-[10px] text-[var(--muted)]">
                        Warnings:
                      </span>
                      {selectedReview.warnings.map((w) => (
                        <span key={w} className="pb-badge pb-badge-warn">
                          {w}
                        </span>
                      ))}
                    </div>
                  )}

                  {selectedReview.general_comment && (
                    <section className="space-y-2">
                      <h3 className="pb-mono-label text-[11px] text-[var(--ink)] m-0">
                        Reviewer Summary Comment
                      </h3>
                      <div className="border border-[var(--faint)] bg-[var(--paper)] p-4 text-sm text-[var(--body-ink)] leading-relaxed whitespace-pre-wrap">
                        {selectedReview.general_comment}
                      </div>
                    </section>
                  )}

                  {selectedReview.applied_ops && selectedReview.applied_ops.length > 0 && (
                    <section className="space-y-3" data-testid="attorney-skim-sections">
                      <div className="flex flex-wrap items-baseline justify-between gap-2 pb-rule-bottom pb-2">
                        <h3 className="pb-mono-label text-[11px] text-[var(--ink)] m-0">
                          Attorney Skim View — Changes by Section ({selectedReview.applied_ops.length})
                        </h3>
                        <span className="font-mono text-[10px] text-[var(--muted)]">
                          Internal notes stay here · External comments enter DOCX
                        </span>
                      </div>
                      <ul className="space-y-3 m-0 p-0 list-none">
                        {selectedReview.applied_ops.map((op, idx) => {
                          const sectionLabel =
                            op.sectionPath && op.sectionPath.length > 0
                              ? op.sectionPath.join(" › ")
                              : `Paragraph ${op.paragraphId}`;
                          return (
                            <li
                              key={`${op.paragraphId}-${idx}`}
                              className="pb-skim-card space-y-2.5"
                            >
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="flex flex-wrap items-center gap-2">
                                  <span className="pb-badge pb-badge-ink">
                                    {op.op}
                                  </span>
                                  <span className="text-sm font-semibold text-[var(--ink)]">
                                    {sectionLabel}
                                  </span>
                                  <span className="font-mono text-[11px] text-[var(--muted)]">
                                    ({op.paragraphId})
                                  </span>
                                </div>
                                {op.ruleId && (
                                  <span className="pb-badge">
                                    {op.ruleId}
                                  </span>
                                )}
                              </div>

                              <div className="pb-diff-box">
                                {op.op === "replace" && (
                                  <div>
                                    <span className="line-through text-[var(--status-err-fg)]">
                                      {op.anchor}
                                    </span>
                                    {" → "}
                                    <span className="text-[var(--status-ok-fg)] font-semibold">
                                      {op.newText}
                                    </span>
                                  </div>
                                )}
                                {op.op === "insert" && (
                                  <div>
                                    <span className="text-[var(--muted)]">
                                      After &ldquo;{op.anchor}&rdquo;:{" "}
                                    </span>
                                    <span className="text-[var(--status-ok-fg)] font-semibold">
                                      {op.newText}
                                    </span>
                                  </div>
                                )}
                                {op.op === "delete" && (
                                  <span className="line-through text-[var(--status-err-fg)]">
                                    {op.anchor}
                                  </span>
                                )}
                                {op.op === "comment" && (
                                  <span className="text-[var(--ink)]">
                                    On &ldquo;{op.anchor}&rdquo;
                                  </span>
                                )}
                              </div>

                              <div className="pb-note-internal">
                                <span className="pb-mono-label text-[10px] mr-2">
                                  Internal Attorney Note:
                                </span>
                                {op.internal_comment}
                              </div>

                              {op.comment_in_redline ? (
                                <div className="pb-note-external">
                                  <span className="pb-mono-label text-[10px] mr-2">
                                    In Deliverable Redline DOCX:
                                  </span>
                                  {op.comment_in_redline}
                                </div>
                              ) : (
                                <div className="font-mono text-[11px] text-[var(--muted)]">
                                  Clean redline edit — no external margin comment added to deliverable DOCX.
                                </div>
                              )}
                            </li>
                          );
                        })}
                      </ul>
                    </section>
                  )}

                  {selectedReview.skipped_ops.length > 0 && (
                    <section className="space-y-2">
                      <h3 className="pb-mono-label text-[11px] text-[var(--ink)] m-0">
                        Skipped Operations ({selectedReview.skipped_ops.length})
                      </h3>
                      <ul className="space-y-1.5 m-0 p-0 list-none text-xs text-[var(--body-ink)]">
                        {selectedReview.skipped_ops.map((item, idx) => (
                          <li
                            key={`${item.op.paragraphId}-${idx}`}
                            className="border border-[var(--faint)] bg-[var(--paper)] px-3 py-2"
                          >
                            <span className="font-mono font-semibold text-[var(--ink)]">
                              {item.op.paragraphId}
                            </span>{" "}
                            ({item.op.op}): {item.reason}
                          </li>
                        ))}
                      </ul>
                    </section>
                  )}

                  {selectedReview.status === "done" &&
                    selectedReview.outcome === "redlined" && (
                      <div className="space-y-4 pt-4 pb-rule-top-ink">
                        <div className="flex flex-wrap items-center gap-3">
                          <a
                            href={`/api/reviews/${encodeURIComponent(selectedReview.id)}/docx`}
                            className="demo-button demo-button-primary"
                          >
                            Download Redlined DOCX
                          </a>
                          <a
                            href={`/api/reviews/${encodeURIComponent(selectedReview.id)}/preview.pdf`}
                            target="_blank"
                            rel="noreferrer"
                            className="demo-button"
                          >
                            Open PDF Preview
                          </a>
                          <GhostButton
                            onClick={() => setShowPdfPreview((prev) => !prev)}
                          >
                            {showPdfPreview ? "Hide Inline Preview" : "Show Inline PDF"}
                          </GhostButton>
                        </div>

                        {showPdfPreview && (
                          <iframe
                            title={`PDF Preview for ${selectedReview.file_name}`}
                            src={`/api/reviews/${encodeURIComponent(selectedReview.id)}/preview.pdf`}
                            className="w-full h-[560px] border border-[var(--ink)] bg-[var(--surface)]"
                          />
                        )}
                      </div>
                    )}
                </div>
              </Card>
            )}
          </div>
        </div>
      </main>
    </div>
  );
}
