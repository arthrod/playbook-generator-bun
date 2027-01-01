import { extractPdfText } from "./fileextract";
import type { CounterReviewResponse } from "../shared/counter";
import { DocumentExport } from "./document_export";
import { Fragment, h, type TargetedSubmitEvent } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { AppHeader, Card, ErrorBox, GhostButton, PrimaryButton } from "./ui.tsx";
import { buildSessionHeaders } from "./session_config.ts";
import { logClientEvent } from "./session_logs.ts";
import { openModelTranscript } from "./transcript.tsx";
import type { DemoFixtureName } from "./demo_hub.tsx";
import type {
  CatalogPlaybook,
  CreateReviewResponse,
  DocumentCategory,
  ReviewOutcome,
  ReviewRecord,
} from "../shared/processing_types.ts";

interface ProcessorScreenProps {
  onBack: () => void;
  onOpenHub?: () => void;
  onOpenLibrary?: () => void;
  onOpenObfuscation?: () => void;
  onOpenSettings?: () => void;
  initialFixture?: DemoFixtureName | null;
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

export function ProcessorScreen({
  onBack,
  onOpenHub,
  onOpenLibrary,
  onOpenObfuscation,
  onOpenSettings,
  initialFixture,
}: ProcessorScreenProps) {
  const [playbooks, setPlaybooks] = useState<CatalogPlaybook[]>([]);
  const [reviews, setReviews] = useState<ReviewRecord[]>([]);
  const [selectedReviewId, setSelectedReviewId] = useState<string | null>(null);
  const [selectedPlaybookId, setSelectedPlaybookId] = useState<string>("");
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [loadingFixture, setLoadingFixture] = useState<string | null>(null);
  const [report, setReport] = useState<{file: File; playbook: string; tokens:number; review:CounterReviewResponse} | null>(null);
  const [uploading, setUploading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [showPdfPreview, setShowPdfPreview] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  async function loadSampleFixture(name: DemoFixtureName): Promise<void> {
    setErrorMessage(null);
    setLoadingFixture(name);
    try {
      const res = await fetch(`/api/demo/fixtures/${encodeURIComponent(name)}`, {
        headers: buildSessionHeaders(),
      });
      if (!res.ok) {
        throw new Error(`Could not load sample fixture ${name} (${res.status})`);
      }
      const blob = await res.blob();
      const file = new File([blob], name, {
        type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      });
      setSelectedFile(file);
      logClientEvent("info", "processor.sample_loaded", { fixture: name, bytes: file.size });
    } catch (err: unknown) {
      setErrorMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setLoadingFixture(null);
    }
  }

  async function fetchPlaybooks(): Promise<void> {
    try {
      const res = await fetch("/api/processing/playbooks", {
        headers: buildSessionHeaders(),
      });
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
      const res = await fetch("/api/reviews", {
        headers: buildSessionHeaders(),
      });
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

  useEffect(() => {
    if (initialFixture) {
      void loadSampleFixture(initialFixture);
    }
  }, [initialFixture]);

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
      if (import.meta.env?.PROD) {
        const file = selectedFile;
        setReport(null);
        const agreement = /\.pdf$/i.test(file.name)
          ? await extractPdfText(file)
          : (await (await (await import("./document_engine")).loadDocumentEngine()).readParagraphs(new Uint8Array(await file.arrayBuffer()))).map(p => p.text).join("\n\n");
        const res = await fetch("/api/agreement/review", {
          method:"POST", headers:buildSessionHeaders({"Content-Type":"application/json"}),
          body:JSON.stringify({agreement, playbookId:selectedPlaybookId || undefined}),
        });
        const data = await res.json();
        if (!res.ok) throw Error(data.error || "Agreement review failed.");
        setReport({file, playbook:data.playbook, tokens:data.tokens, review:data.review});
        return;
      }
      const form = new FormData();
      form.append("file", selectedFile);
      if (selectedPlaybookId.trim() !== "") {
        form.append("playbookId", selectedPlaybookId.trim());
      }

      logClientEvent("info", "processor.upload.start", {
        fileName: selectedFile.name,
        bytes: selectedFile.size,
        playbookId: selectedPlaybookId.trim() || "auto",
      });

      const res = await fetch("/api/reviews", {
        method: "POST",
        headers: buildSessionHeaders(),
        body: form,
      });

      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: string } | null;
        const msg = body?.error || `Upload failed (${res.status})`;
        logClientEvent("error", "processor.upload.error", { status: res.status, error: msg });
        throw new Error(msg);
      }

      const created = (await res.json()) as CreateReviewResponse;
      logClientEvent("info", "processor.upload.queued", { reviewId: created.reviewId });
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
    <div className="playbook-theme" data-testid="processor-screen">
      <AppHeader
        activeView="processor"
        onOpenHub={onOpenHub}
        onOpenBuilder={onBack}
        onOpenProcessor={() => {}}
        onOpenLibrary={onOpenLibrary}
        onOpenObfuscation={onOpenObfuscation}
        onOpenSettings={onOpenSettings}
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
                Choose a sample agreement. Auto-Detect routes across 10 agreement playbooks plus universal rules, detects counterparty redlines and comments, and separates internal attorney notes from deliverable DOCX comments.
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
                <p>{selectedFile?.name ?? "Choose a sample agreement below."}</p>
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
              </div>
            </div>

            {errorMessage && <ErrorBox message={errorMessage} />}

            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="pb-mono-label text-[10px] text-[var(--muted)]">
                Quick demo files:
              </span>
              <button
                type="button"
                disabled={loadingFixture !== null}
                onClick={() => void loadSampleFixture("lp-side-letter.docx")}
                className="pb-badge pb-badge-warn hover:bg-[var(--mark)] cursor-pointer"
              >
                {loadingFixture === "lp-side-letter.docx" ? "Loading…" : "LP Side Letter"}
              </button>
              <button
                type="button"
                disabled={loadingFixture !== null}
                onClick={() => void loadSampleFixture("vendor-ai-terms.docx")}
                className="pb-badge pb-badge-warn hover:bg-[var(--mark)] cursor-pointer"
              >
                {loadingFixture === "vendor-ai-terms.docx" ? "Loading…" : "AI Vendor Terms"}
              </button>
              <button
                type="button"
                disabled={loadingFixture !== null}
                onClick={() => void loadSampleFixture("small.docx")}
                className="pb-badge hover:bg-[var(--mark)] cursor-pointer"
              >
                {loadingFixture === "small.docx" ? "Loading…" : "Clean NDA (small.docx)"}
              </button>
              <button
                type="button"
                disabled={loadingFixture !== null}
                onClick={() => void loadSampleFixture("counterparty-redlined.docx")}
                className="pb-badge pb-badge-warn hover:bg-[var(--mark)] cursor-pointer"
              >
                {loadingFixture === "counterparty-redlined.docx"
                  ? "Loading…"
                  : "Counterparty Turn"}
              </button>
              <button
                type="button"
                disabled={loadingFixture !== null}
                onClick={() => void loadSampleFixture("not-legal.docx")}
                className="pb-badge pb-badge-err hover:bg-[var(--mark)] cursor-pointer"
              >
                {loadingFixture === "not-legal.docx" ? "Loading…" : "Non-Legal Recipe"}
              </button>
            </div>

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

        {report && selectedFile === report.file && <Card className="space-y-3"><h2>{report.playbook}</h2>
          <button type="button" className="app-reset" onClick={() => openModelTranscript()} data-testid="review-open-transcript">Model transcript</button>
          <p>{report.tokens.toLocaleString()} agreement tokens</p><p>{report.review.summary}</p>
          {report.review.assessments.map(a => <details key={a.rule_id}><summary>{a.topic} · {a.status}</summary>
            <blockquote>{a.evidence_quote}</blockquote><p>{a.deviation_note}</p><p>{a.escalate_when}</p></details>)}
        </Card>}
        {selectedFile && /\.docx$/i.test(selectedFile.name) && <DocumentExport key={selectedFile.name + selectedFile.lastModified} file={selectedFile} assessments={report?.file === selectedFile ? report.review.assessments : undefined}/>}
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

            {reviews.length === 0 ? (
              <div className="border border-dashed border-[var(--faint)] bg-[var(--paper)] p-4">
                <p className="text-sm text-[var(--muted)] m-0 leading-relaxed">
                  No documents processed yet. Upload a DOCX or PDF above to begin automated classification and redlining.
                </p>
              </div>
            ) : (
              <ul className="space-y-2.5 m-0 p-0 list-none" aria-live="polite">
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
                    <div className="flex shrink-0 items-center gap-2">
                      <span
                        className={statusBadgeClass(
                          selectedReview.status,
                          selectedReview.outcome,
                        )}
                      >
                        {formatStatusLabel(selectedReview)}
                      </span>
                      <button
                        type="button"
                        className="app-reset"
                        onClick={() => openModelTranscript(selectedReview.id)}
                        data-testid="review-open-transcript"
                      >
                        Model transcript
                      </button>
                    </div>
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
