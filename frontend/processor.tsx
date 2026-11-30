import { Fragment, h, type TargetedSubmitEvent } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { Card, ErrorBox, GhostButton, PrimaryButton } from "./ui.tsx";
import type {
  CatalogPlaybook,
  CreateReviewResponse,
  DocumentCategory,
  ReviewOutcome,
  ReviewRecord,
} from "../shared/processing_types.ts";

interface ProcessorScreenProps {
  onBack: () => void;
}

const POLL_INTERVAL_MS = 1200;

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
      return "bg-emerald-100 text-emerald-900 border-emerald-200";
    case "other_agreement":
      return "bg-sky-100 text-sky-900 border-sky-200";
    case "other_legal_document":
      return "bg-amber-100 text-amber-900 border-amber-200";
    case "not_a_legal_document":
      return "bg-rose-100 text-rose-900 border-rose-200";
  }
}

function statusBadgeClass(status: ReviewRecord["status"], outcome: ReviewOutcome | null): string {
  if (status === "queued" || status === "running") {
    return "bg-indigo-100 text-indigo-900 border-indigo-200";
  }
  if (status === "failed" || outcome === "failed") {
    return "bg-rose-100 text-rose-900 border-rose-200";
  }
  if (outcome === "rejected_not_legal") {
    return "bg-rose-100 text-rose-900 border-rose-200";
  }
  if (outcome === "skipped_non_agreement") {
    return "bg-amber-100 text-amber-900 border-amber-200";
  }
  return "bg-emerald-100 text-emerald-900 border-emerald-200";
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

export function ProcessorScreen({ onBack }: ProcessorScreenProps) {
  const [playbooks, setPlaybooks] = useState<CatalogPlaybook[]>([]);
  const [reviews, setReviews] = useState<ReviewRecord[]>([]);
  const [selectedReviewId, setSelectedReviewId] = useState<string | null>(null);
  const [selectedPlaybookId, setSelectedPlaybookId] = useState<string>("");
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [showPdfPreview, setShowPdfPreview] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  async function fetchPlaybooks(): Promise<void> {
    try {
      const res = await fetch("/api/processing/playbooks");
      if (!res.ok) return;
      const data = (await res.json()) as CatalogPlaybook[];
      if (Array.isArray(data)) {
        setPlaybooks(data);
      }
    } catch {
      // ignore transient load error
    }
  }

  async function fetchReviews(): Promise<void> {
    try {
      const res = await fetch("/api/reviews");
      if (!res.ok) return;
      const data = (await res.json()) as ReviewRecord[];
      if (Array.isArray(data)) {
        setReviews(data);
        setSelectedReviewId((prev) => {
          if (prev && data.some((r) => r.id === prev)) return prev;
          return data.length > 0 ? data[0]!.id : null;
        });
      }
    } catch {
      // ignore transient poll error
    }
  }

  useEffect(() => {
    void fetchPlaybooks();
    void fetchReviews();
  }, []);

  const hasActiveJobs = reviews.some(
    (r) => r.status === "queued" || r.status === "running",
  );

  useEffect(() => {
    if (!hasActiveJobs) return;
    const timer = window.setInterval(() => {
      void fetchReviews();
    }, POLL_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [hasActiveJobs]);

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
      await fetchReviews();
      setSelectedReviewId(created.reviewId);
    } catch (err: unknown) {
      setErrorMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setUploading(false);
    }
  }

  const selectedReview =
    reviews.find((r) => r.id === selectedReviewId) ?? null;

  const playbookTitleById = new Map<string, string>();
  for (const pb of playbooks) {
    playbookTitleById.set(pb.id, pb.title);
  }

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <div className="mx-auto max-w-5xl px-4 py-8 space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wide text-indigo-700">
              Playbook Processing Pipeline
            </p>
            <h1 className="text-2xl font-bold text-slate-900">
              Process &amp; Redline Agreement
            </h1>
            <p className="text-sm text-slate-600 mt-1">
              Upload a DOCX or PDF. Auto-Detect routes across 10 agreement playbooks + universal rules and detects counterparty redlines/comments.
            </p>
          </div>
          <GhostButton onClick={onBack}>Back to Playbook Builder</GhostButton>
        </div>

        <Card>
          <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label
                  htmlFor="processor-file"
                  className="block text-sm font-medium text-slate-800 mb-1"
                >
                  Agreement File (.docx or .pdf)
                </label>
                <input
                  id="processor-file"
                  ref={fileInputRef}
                  type="file"
                  accept=".docx,.pdf"
                  onChange={(e) => {
                    const files = e.currentTarget.files;
                    setSelectedFile(files && files.length > 0 ? files[0]! : null);
                  }}
                  className="block w-full text-sm text-slate-700 file:mr-3 file:rounded file:border file:border-slate-300 file:bg-white file:px-3 file:py-1.5 file:text-sm file:font-medium hover:file:bg-slate-50"
                />
              </div>

              <div>
                <label
                  htmlFor="processor-playbook"
                  className="block text-sm font-medium text-slate-800 mb-1"
                >
                  Playbook Selection
                </label>
                <select
                  id="processor-playbook"
                  value={selectedPlaybookId}
                  onChange={(e) => setSelectedPlaybookId(e.currentTarget.value)}
                  className="block w-full rounded border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
                >
                  <option value="">Auto-Detect (13-Way Decision Model)</option>
                  {playbooks.map((pb) => (
                    <option key={pb.id} value={pb.id}>
                      {pb.title}
                      {pb.isUniversal ? " (Universal Fallback)" : ""}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {errorMessage && <ErrorBox message={errorMessage} />}

            <div className="flex items-center justify-between gap-3">
              <span className="text-xs text-slate-500">
                {playbooks.length} playbooks loaded in catalog
              </span>
              <PrimaryButton type="submit" disabled={uploading || !selectedFile}>
                {uploading ? "Uploading…" : "Submit for Processing"}
              </PrimaryButton>
            </div>
          </form>
        </Card>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <Card>
            <div className="flex items-center justify-between mb-3">
              <h2 className="text-base font-semibold text-slate-900">
                Recent Reviews ({reviews.length})
              </h2>
              <button
                type="button"
                onClick={() => void fetchReviews()}
                className="text-xs text-indigo-700 hover:underline"
              >
                Refresh
              </button>
            </div>

            {reviews.length === 0 ? (
              <p className="text-sm text-slate-500">
                No documents processed yet. Upload a DOCX or PDF above to begin.
              </p>
            ) : (
              <ul className="space-y-2">
                {reviews.map((rev) => {
                  const isSelected = rev.id === selectedReviewId;
                  return (
                    <li key={rev.id}>
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedReviewId(rev.id);
                          setShowPdfPreview(false);
                        }}
                        className={`w-full text-left rounded border px-3 py-2 transition ${
                          isSelected
                            ? "border-indigo-500 bg-indigo-50"
                            : "border-slate-200 bg-white hover:bg-slate-50"
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-sm font-medium text-slate-900 truncate">
                            {rev.file_name}
                          </span>
                          <span
                            className={`shrink-0 rounded-full border px-2 py-0.5 text-[11px] font-medium ${statusBadgeClass(
                              rev.status,
                              rev.outcome,
                            )}`}
                          >
                            {formatStatusLabel(rev)}
                          </span>
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-slate-600">
                          <span className="uppercase">{rev.kind}</span>
                          <span>·</span>
                          <span>
                            {rev.playbook_id
                              ? playbookTitleById.get(rev.playbook_id) ?? rev.playbook_id
                              : rev.selection_mode === "auto"
                              ? "Auto"
                              : "Unassigned"}
                          </span>
                          {rev.prior_draft?.isCounterpartyResponse && (
                            <span className="rounded bg-amber-100 px-1.5 py-0.5 text-amber-900 font-medium">
                              Counterparty Turn
                            </span>
                          )}
                        </div>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </Card>

          <div className="lg:col-span-2">
            {!selectedReview ? (
              <Card>
                <p className="text-sm text-slate-500">
                  Select a review from the list to inspect its classification, counterparty assessment, summary, and redlined outputs.
                </p>
              </Card>
            ) : (
              <Card>
                <div className="space-y-4">
                  <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 pb-3">
                    <div>
                      <h2 className="text-lg font-semibold text-slate-900">
                        {selectedReview.file_name}
                      </h2>
                      <p className="text-xs text-slate-500 mt-0.5">
                        ID: {selectedReview.id} · Mode: {selectedReview.selection_mode} · Created: {selectedReview.created_at}
                      </p>
                    </div>
                    <span
                      className={`rounded-full border px-2.5 py-1 text-xs font-semibold ${statusBadgeClass(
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

                  {selectedReview.classification && (
                    <div className="rounded border border-slate-200 bg-slate-50 p-3 space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-xs font-semibold uppercase tracking-wide text-slate-600">
                          Decision Model
                        </span>
                        <span
                          className={`rounded-full border px-2 py-0.5 text-xs font-medium ${categoryBadgeClass(
                            selectedReview.classification.category,
                          )}`}
                        >
                          {formatCategoryLabel(selectedReview.classification.category)}
                        </span>
                        <span className="text-xs text-slate-600">
                          Type: <strong>{selectedReview.classification.detected_document_type}</strong>
                        </span>
                        <span className="text-xs text-slate-500">
                          ({Math.round(selectedReview.classification.confidence * 100)}% confidence)
                        </span>
                      </div>
                      <p className="text-xs text-slate-700">
                        {selectedReview.classification.rationale}
                      </p>
                    </div>
                  )}

                  {selectedReview.prior_draft && (
                    <div
                      className={`rounded border p-3 space-y-1 ${
                        selectedReview.prior_draft.isCounterpartyResponse
                          ? "border-amber-300 bg-amber-50"
                          : "border-slate-200 bg-slate-50"
                      }`}
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-xs font-semibold uppercase tracking-wide text-slate-700">
                          Prior-Draft Assessment
                        </span>
                        <span
                          className={`rounded-full px-2 py-0.5 text-xs font-medium ${
                            selectedReview.prior_draft.isCounterpartyResponse
                              ? "bg-amber-200 text-amber-950"
                              : "bg-slate-200 text-slate-800"
                          }`}
                        >
                          {selectedReview.prior_draft.isCounterpartyResponse
                            ? "Counterparty Response (Global Assessment)"
                            : "Clean Initial Draft"}
                        </span>
                      </div>
                      <p className="text-xs text-slate-700">
                        Tracked changes: {selectedReview.prior_draft.changeCount} (
                        {selectedReview.prior_draft.insertionCount} ins /{" "}
                        {selectedReview.prior_draft.deletionCount} del) · Comments:{" "}
                        {selectedReview.prior_draft.commentCount}
                        {selectedReview.prior_draft.authors.length > 0
                          ? ` · Authors: ${selectedReview.prior_draft.authors.join(", ")}`
                          : ""}
                      </p>
                      <p className="text-xs text-slate-600">
                        {selectedReview.prior_draft.assessmentNote}
                      </p>
                    </div>
                  )}

                  {selectedReview.warnings.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-xs font-medium text-slate-600">Warnings:</span>
                      {selectedReview.warnings.map((w) => (
                        <span
                          key={w}
                          className="rounded border border-amber-200 bg-amber-50 px-2 py-0.5 text-xs text-amber-900"
                        >
                          {w}
                        </span>
                      ))}
                    </div>
                  )}

                  {selectedReview.general_comment && (
                    <div className="space-y-1">
                      <h3 className="text-sm font-semibold text-slate-900">
                        Reviewer Summary Comment
                      </h3>
                      <div className="rounded border border-slate-200 bg-white p-3 text-sm text-slate-800 whitespace-pre-wrap">
                        {selectedReview.general_comment}
                      </div>
                    </div>
                  )}

                  {selectedReview.applied_ops && selectedReview.applied_ops.length > 0 && (
                    <div className="space-y-2" data-testid="attorney-skim-sections">
                      <div className="flex items-center justify-between">
                        <h3 className="text-sm font-semibold text-slate-900">
                          Attorney Skim View — Changes by Section ({selectedReview.applied_ops.length})
                        </h3>
                        <span className="text-[11px] text-slate-500">
                          Internal notes stay here; only external redline comments enter the DOCX
                        </span>
                      </div>
                      <ul className="space-y-2">
                        {selectedReview.applied_ops.map((op, idx) => {
                          const sectionLabel =
                            op.sectionPath && op.sectionPath.length > 0
                              ? op.sectionPath.join(" › ")
                              : `Paragraph ${op.paragraphId}`;
                          return (
                            <li
                              key={`${op.paragraphId}-${idx}`}
                              className="rounded border border-slate-200 bg-white p-3 space-y-1.5"
                            >
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span className="rounded bg-slate-900 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-white">
                                    {op.op}
                                  </span>
                                  <span className="text-xs font-semibold text-slate-900">
                                    {sectionLabel}
                                  </span>
                                  <span className="font-mono text-[11px] text-slate-500">
                                    ({op.paragraphId})
                                  </span>
                                </div>
                                {op.ruleId && (
                                  <span className="rounded border border-indigo-200 bg-indigo-50 px-1.5 py-0.5 font-mono text-[10px] text-indigo-800">
                                    {op.ruleId}
                                  </span>
                                )}
                              </div>

                              <div className="rounded bg-slate-50 px-2.5 py-1.5 text-xs font-mono text-slate-800">
                                {op.op === "replace" && (
                                  <div>
                                    <span className="line-through text-rose-700">{op.anchor}</span>
                                    {" → "}
                                    <span className="text-emerald-800 font-semibold">{op.newText}</span>
                                  </div>
                                )}
                                {op.op === "insert" && (
                                  <div>
                                    <span className="text-slate-600">After &ldquo;{op.anchor}&rdquo;: </span>
                                    <span className="text-emerald-800 font-semibold">{op.newText}</span>
                                  </div>
                                )}
                                {op.op === "delete" && (
                                  <span className="line-through text-rose-700">{op.anchor}</span>
                                )}
                                {op.op === "comment" && (
                                  <span className="text-slate-700">On &ldquo;{op.anchor}&rdquo;</span>
                                )}
                              </div>

                              <div className="rounded border border-amber-200 bg-amber-50/70 px-2.5 py-1.5 text-xs text-amber-950">
                                <span className="font-semibold uppercase tracking-wide text-[10px] text-amber-800 mr-1.5">
                                  Internal Attorney Note:
                                </span>
                                {op.internal_comment}
                              </div>

                              {op.comment_in_redline ? (
                                <div className="rounded border border-emerald-200 bg-emerald-50/70 px-2.5 py-1.5 text-xs text-emerald-950">
                                  <span className="font-semibold uppercase tracking-wide text-[10px] text-emerald-800 mr-1.5">
                                    In Deliverable Redline DOCX:
                                  </span>
                                  {op.comment_in_redline}
                                </div>
                              ) : (
                                <div className="text-[11px] text-slate-500 italic">
                                  Clean redline edit — no external margin comment added to deliverable DOCX.
                                </div>
                              )}
                            </li>
                          );
                        })}
                      </ul>
                    </div>
                  )}

                  {selectedReview.skipped_ops.length > 0 && (
                    <div className="space-y-1">
                      <h3 className="text-sm font-semibold text-slate-900">
                        Skipped Operations ({selectedReview.skipped_ops.length})
                      </h3>
                      <ul className="space-y-1 text-xs text-slate-700">
                        {selectedReview.skipped_ops.map((item, idx) => (
                          <li
                            key={`${item.op.paragraphId}-${idx}`}
                            className="rounded border border-slate-200 bg-slate-50 px-2.5 py-1.5"
                          >
                            <span className="font-mono">{item.op.paragraphId}</span> (
                            {item.op.op}): {item.reason}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {selectedReview.status === "done" &&
                    selectedReview.outcome === "redlined" && (
                      <div className="space-y-3 pt-2 border-t border-slate-200">
                        <div className="flex flex-wrap items-center gap-3">
                          <a
                            href={`/api/reviews/${encodeURIComponent(selectedReview.id)}/docx`}
                            className="inline-flex items-center rounded bg-indigo-700 px-3.5 py-2 text-sm font-medium text-white hover:bg-indigo-800"
                          >
                            Download Redlined DOCX
                          </a>
                          <a
                            href={`/api/reviews/${encodeURIComponent(selectedReview.id)}/preview.pdf`}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center rounded border border-slate-300 bg-white px-3.5 py-2 text-sm font-medium text-slate-800 hover:bg-slate-50"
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
                            className="w-full h-[560px] rounded border border-slate-300 bg-white"
                          />
                        )}
                      </div>
                    )}
                </div>
              </Card>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
