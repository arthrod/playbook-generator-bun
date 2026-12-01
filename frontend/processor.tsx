import { Fragment, h, type TargetedSubmitEvent } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { AppHeader, Card, ErrorBox, GhostButton, PrimaryButton } from "./ui.tsx";
import { buildSessionHeaders } from "./session_config.ts";
import { logClientEvent } from "./session_logs.ts";
import { type DemoFixtureName, SAMPLE_DOCUMENTS } from "./demo_hub.tsx";
import { openModelTranscript } from "./transcript.tsx";
import type {
  CatalogPlaybook,
  CreateReviewResponse,
  DocumentCategory,
  ReviewOutcome,
  ReviewRecord,
} from "../shared/processing_types.ts";

interface ProcessorScreenProps {
  token: string;
  onTokenChange: (token: string) => void;
  onBack: () => void;
  onOpenHub?: () => void;
  onOpenLibrary?: () => void;
  onOpenObfuscation?: () => void;
  onOpenSettings?: () => void;
  initialFixture?: DemoFixtureName | null;
}

const POLL_INTERVAL_MS = 1200;
const MAX_POLL_INTERVAL_MS = 9600;

async function fetchReviewResponse(path: string, token: string, init?: RequestInit): Promise<Response> {
  const res = await fetch(path, {
    ...init,
    headers: buildSessionHeaders(
      token ? { Authorization: `Bearer ${token}` } : undefined,
      { withLlmCredentials: path === "/api/reviews" && init?.method === "POST" },
    ),
  });
  const isUpload = init?.method === "POST";
  if (res.ok || (!isUpload && res.status !== 401 && res.status !== 503)) return res;

  let message: string;
  if (res.status === 401) {
    message = "Admin access token was rejected. Forget it and enter the token for this deployment.";
  } else {
    const body = (await res.json().catch(() => null)) as { error?: string } | null;
    message = body?.error === "preview renderer unavailable"
      ? "The PDF preview renderer is unavailable."
      : body?.error || (isUpload ? `Upload failed (${res.status})` : `HTTP ${res.status}`);
  }
  if (isUpload) {
    logClientEvent("error", "processor.upload.error", { status: res.status, error: message });
  }
  throw new Error(message);
}

function isProcessing(review: ReviewRecord): boolean {
  return review.status === "queued" || review.status === "running";
}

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
  token,
  onTokenChange,
  onBack,
  onOpenHub,
  onOpenLibrary,
  onOpenObfuscation,
  onOpenSettings,
  initialFixture,
}: ProcessorScreenProps) {
  const [enteredToken, setEnteredToken] = useState("");
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [loadingFixture, setLoadingFixture] = useState<DemoFixtureName | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const fixtureRequest = useRef<AbortController | null>(null);

  async function loadSampleFixture(name: DemoFixtureName): Promise<void> {
    fixtureRequest.current?.abort();
    const controller = new AbortController();
    fixtureRequest.current = controller;
    const { signal } = controller;
    setErrorMessage(null);
    setLoadingFixture(name);
    try {
      const res = await fetch(`/api/demo/fixtures/${encodeURIComponent(name)}`, {
        headers: buildSessionHeaders(),
        signal,
      });
      if (!res.ok) {
        throw new Error(`Could not load sample fixture ${name} (${res.status})`);
      }
      const blob = await res.blob();
      if (signal.aborted) return;
      const file = new File([blob], name, {
        type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      });
      setSelectedFile(file);
      logClientEvent("info", "processor.sample_loaded", { fixture: name, bytes: file.size });
    } catch (err: unknown) {
      if (!signal.aborted) setErrorMessage(err instanceof Error ? err.message : String(err));
    } finally {
      if (!signal.aborted) setLoadingFixture(null);
    }
  }

  useEffect(() => {
    if (initialFixture) {
      void loadSampleFixture(initialFixture);
    } else {
      setLoadingFixture(null);
    }
    return () => fixtureRequest.current?.abort();
  }, [initialFixture]);

  function forgetToken() {
    fixtureRequest.current?.abort();
    setSelectedFile(null);
    setLoadingFixture(null);
    setErrorMessage(null);
    onTokenChange("");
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
                / Process &amp; redline <span>·</span> Auto-detect <span>·</span> Deliverable redlines
              </p>
              <h1>
                Process &amp; <mark>Redline Agreement</mark>.
              </h1>
              <p>
                Upload a DOCX or PDF. Auto-detect matches it to a playbook in the catalog (or the universal rules), reads any counterparty redlines and comments already in the draft, and keeps internal attorney notes out of the comments that reach the other side.
              </p>
            </div>
          </div>
        </section>

        <ProcessorWorkspace
          key={token}
          token={token}
          selectedFile={selectedFile}
          onFileChange={setSelectedFile}
          loadingFixture={loadingFixture}
          onLoadFixture={loadSampleFixture}
          errorMessage={errorMessage}
          onError={setErrorMessage}
          autoRunFixture={initialFixture ?? null}
        />
        <details className="pb-admin-access">
          <summary>{token ? "Admin: all reviews" : "Showing your uploads only. Admin access"}</summary>
          {token ? (
            <button type="button" onClick={forgetToken} className="pb-inline-link">Forget access token</button>
          ) : (
            <form onSubmit={(e) => {
              e.preventDefault();
              if (enteredToken.trim()) {
                onTokenChange(enteredToken.trim());
                setEnteredToken("");
              }
            }}>
              <label htmlFor="processor-token">Admin token. Visitors do not need one: without it this page shows only the reviews from this browser.</label>
              <input id="processor-token" type="password" autoComplete="off" value={enteredToken} onInput={(e) => setEnteredToken(e.currentTarget.value)} />
              <GhostButton type="submit" disabled={!enteredToken.trim()}>Show all reviews</GhostButton>
            </form>
          )}
        </details>
      </main>
    </div>
  );
}

interface ProcessorWorkspaceProps {
  token: string;
  selectedFile: File | null;
  onFileChange: (file: File | null) => void;
  loadingFixture: DemoFixtureName | null;
  onLoadFixture: (name: DemoFixtureName) => Promise<void>;
  errorMessage: string | null;
  onError: (message: string | null) => void;
  /** Sample chosen on the Demo Hub: run it on arrival instead of waiting for Submit. */
  autoRunFixture: DemoFixtureName | null;
}

function ProcessorWorkspace({
  token,
  selectedFile,
  onFileChange,
  loadingFixture,
  onLoadFixture,
  errorMessage,
  onError,
  autoRunFixture,
}: ProcessorWorkspaceProps) {
  const [playbooks, setPlaybooks] = useState<CatalogPlaybook[]>([]);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [reviews, setReviews] = useState<ReviewRecord[]>([]);
  const [reviewsError, setReviewsError] = useState<string | null>(null);
  const [reviewSelection, setReviewSelection] = useState<{
    id: string | null;
    pendingIds: string[];
  }>({ id: null, pendingIds: [] });
  const [selectedPlaybookId, setSelectedPlaybookId] = useState<string>("");
  const [uploading, setUploading] = useState(false);
  const [visitorSessionReady, setVisitorSessionReady] = useState(Boolean(token));
  const [requestController] = useState(() => new AbortController());
  const { signal } = requestController;
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const inspectorRef = useRef<HTMLDivElement | null>(null);
  const [reviewsLoaded, setReviewsLoaded] = useState(false);
  const autoRan = useRef<DemoFixtureName | null>(null);
  const latestReviewsRequest = useRef(0);

  async function fetchPlaybooks(): Promise<void> {
    setCatalogError(null);
    try {
      const res = await fetch("/api/processing/playbooks", {
        headers: buildSessionHeaders(),
        signal,
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as CatalogPlaybook[];
      if (signal.aborted) return;
      if (!Array.isArray(data)) throw new Error("Invalid response");
      setPlaybooks(data);
    } catch (err: unknown) {
      if (signal.aborted) return;
      const detail = err instanceof Error ? err.message : String(err);
      setCatalogError(`Could not load playbook catalog. ${detail}`);
    }
  }

  async function fetchReviews(detailId?: string): Promise<boolean | undefined> {
    const request = ++latestReviewsRequest.current;
    const isCurrent = () => !signal.aborted && request === latestReviewsRequest.current;
    try {
      const res = await fetchReviewResponse("/api/reviews", token, { signal });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as ReviewRecord[];
      if (!isCurrent()) return;
      if (!Array.isArray(data)) throw new Error("Invalid response");
      const listedIds = new Set(data.map((review) => review.id));
      setReviews(data);
      setReviewSelection((prev) => {
        const pendingIds = prev.pendingIds.filter((id) => !listedIds.has(id));
        const keepSelection = prev.id !== null && (listedIds.has(prev.id) || pendingIds.includes(prev.id));
        return { id: keepSelection ? prev.id : data[0]?.id ?? null, pendingIds };
      });
      if (detailId && data.some((review) => review.id === detailId && isProcessing(review))) {
        const detailRes = await fetchReviewResponse(`/api/reviews/${encodeURIComponent(detailId)}`, token, { signal });
        if (!detailRes.ok) throw new Error(`HTTP ${detailRes.status}`);
        const detail = (await detailRes.json()) as ReviewRecord;
        if (!isCurrent()) return;
        setReviews((prev) => prev.map((review) => review.id === detailId ? detail : review));
      }
      setReviewsError(null);
      setReviewsLoaded(true);
      return true;
    } catch (err: unknown) {
      if (!isCurrent()) return;
      const detail = err instanceof Error ? err.message : String(err);
      setReviewsError(`Could not refresh reviews. ${detail}`);
      setReviewsLoaded(true);
      return false;
    }
  }

  useEffect(() => {
    void fetchPlaybooks();
    // Let the initial response establish the cookie before another visitor request.
    void fetchReviews().then(() => {
      if (!signal.aborted) setVisitorSessionReady(true);
    });
    return () => requestController.abort();
  }, []);

  const selectedReview = reviews.find((r) => r.id === reviewSelection.id) ?? null;
  const activeReviewId = selectedReview && isProcessing(selectedReview) ? selectedReview.id : undefined;
  const shouldPoll = reviewSelection.pendingIds.length > 0 || reviews.some(isProcessing);

  useEffect(() => {
    if (!shouldPoll) return;
    let stopped = false;
    let delay = POLL_INTERVAL_MS;
    async function poll() {
      const refreshed = await fetchReviews(activeReviewId);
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
  }, [shouldPoll, activeReviewId]);

  function showInspector(): void {
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    inspectorRef.current?.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" });
    inspectorRef.current?.focus({ preventScroll: true });
  }

  // Arriving from a Demo Hub sample: the visitor asked for a review, so give
  // them one. Reuse this browser's earlier run of the same sample if there is
  // one; otherwise submit it without a second click.
  useEffect(() => {
    if (!autoRunFixture || autoRan.current === autoRunFixture) return;
    if (!visitorSessionReady || !reviewsLoaded || uploading || loadingFixture !== null) return;
    const earlier = reviews.find((review) => review.file_name === autoRunFixture && review.status !== "failed");
    if (earlier) {
      autoRan.current = autoRunFixture;
      onFileChange(null);
      setReviewSelection((prev) => ({ ...prev, id: earlier.id }));
      showInspector();
      return;
    }
    if (selectedFile?.name !== autoRunFixture) return;
    autoRan.current = autoRunFixture;
    void submitSelectedFile();
  }, [autoRunFixture, visitorSessionReady, reviewsLoaded, uploading, loadingFixture, selectedFile, reviews]);

  async function handleSubmit(e: TargetedSubmitEvent<HTMLFormElement>): Promise<void> {
    e.preventDefault();
    await submitSelectedFile();
  }

  async function submitSelectedFile(): Promise<void> {
    if (!visitorSessionReady || uploading || loadingFixture !== null) return;
    onError(null);
    if (!selectedFile) {
      onError("Please select a .docx or .pdf file to process.");
      return;
    }

    setUploading(true);
    try {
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

      const res = await fetchReviewResponse("/api/reviews", token, {
        method: "POST",
        body: form,
        signal,
      });

      const created = (await res.json()) as CreateReviewResponse;
      if (signal.aborted) return;
      logClientEvent("info", "processor.upload.queued", { reviewId: created.reviewId });
      onFileChange(null);
      if (fileInputRef.current) {
        fileInputRef.current.value = "";
      }
      setReviewSelection((prev) => ({
        id: created.reviewId,
        pendingIds: [...prev.pendingIds, created.reviewId],
      }));
      void fetchReviews();
      showInspector();
    } catch (err: unknown) {
      if (!signal.aborted) onError(err instanceof Error ? err.message : String(err));
    } finally {
      if (!signal.aborted) setUploading(false);
    }
  }

  const playbookTitleById = new Map<string, string>();
  for (const pb of playbooks) {
    playbookTitleById.set(pb.id, pb.title);
  }

  return (
    <>
        <Card>
          <form onSubmit={(e) => void handleSubmit(e)} className="space-y-5">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
              <div>
                <label
                  htmlFor="processor-file"
                  className="pb-mono-label block text-[11px] tk-text-ink mb-2"
                >
                  Agreement File (.docx or .pdf)
                </label>
                <div className="pb-file-picker">
                  <input
                    id="processor-file"
                    ref={fileInputRef}
                    type="file"
                    accept=".docx,.pdf"
                    disabled={uploading || loadingFixture !== null}
                    onChange={(e) => {
                      const files = e.currentTarget.files;
                      onFileChange(files?.[0] ?? null);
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
                  className="pb-mono-label block text-[11px] tk-text-ink mb-2"
                >
                  Playbook Selection
                </label>
                <select
                  id="processor-playbook"
                  value={selectedPlaybookId}
                  onChange={(e) => setSelectedPlaybookId(e.currentTarget.value)}
                  className="block w-full min-h-[44px] px-3 py-2 text-sm tk-text-ink"
                >
                  <option value="">Auto-detect the playbook</option>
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

            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="pb-mono-label text-[11px] tk-text-muted">
                Quick demo files:
              </span>
              {SAMPLE_DOCUMENTS.map((sample) => (
                <button
                  key={sample.file}
                  type="button"
                  disabled={uploading || loadingFixture !== null}
                  onClick={() => void onLoadFixture(sample.file)}
                  className={`pb-badge${sample.badge === "ok" ? "" : ` pb-badge-${sample.badge}`} tk-hover-bg-mark cursor-pointer`}
                >
                  {loadingFixture === sample.file ? "Loading…" : sample.label}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-4 pb-rule-top">
              <span className="pb-mono-label text-[11px] tk-text-muted">
                {playbooks.length} playbooks loaded in catalog
              </span>
              <PrimaryButton type="submit" disabled={!visitorSessionReady || uploading || loadingFixture !== null || !selectedFile}>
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
                disabled={!visitorSessionReady}
                onClick={() => void fetchReviews()}
                className="pb-mono-label text-[11px] tk-text-ink pb-inline-link bg-transparent border-0 p-0"
              >
                Refresh
              </button>
            </div>

            {reviewsError && <ErrorBox message={reviewsError} />}
            {reviewSelection.pendingIds.length > 0 && (
              <p role="status" className="text-sm tk-text-muted">Upload accepted. Waiting for the review to appear.</p>
            )}

            {reviews.length === 0 && reviewSelection.pendingIds.length === 0 && (
              <div className="border border-dashed tk-border-faint tk-bg-paper p-4">
                <p className="text-sm tk-text-muted m-0 leading-relaxed">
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
                        onClick={() => setReviewSelection((prev) => ({ ...prev, id: rev.id }))}
                        aria-current={isSelected ? "true" : undefined}
                        className={`pb-review-row${isSelected ? " is-selected" : ""}`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <span className="text-sm font-semibold tk-text-ink truncate">
                            {rev.file_name}
                          </span>
                          <span
                            className={`shrink-0 ${statusBadgeClass(rev.status, rev.outcome)}`}
                          >
                            {formatStatusLabel(rev)}
                          </span>
                        </div>
                        <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[11px] tk-text-muted">
                          <span className="pb-mono-label text-[11px] tk-text-ink">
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

          <div ref={inspectorRef} tabIndex={-1} className="pb-inspector" aria-label="Review inspector">
            {!selectedReview ? (
              <Card>
                <p className="pb-mono-label text-[11px] tk-text-muted m-0 mb-2">
                  Review Inspector
                </p>
                <p className="text-sm tk-text-body-ink m-0 leading-relaxed max-w-[60ch]">
                  Select a review from the queue to inspect its classification, prior-draft counterparty assessment, reviewer summary, Attorney Skim View, and deliverable redlined outputs.
                </p>
              </Card>
            ) : (
              <Card>
                <div className="space-y-5">
                  <div className="flex flex-wrap items-start justify-between gap-3 pb-rule-bottom-ink pb-4">
                    <div className="flex-1 min-w-[220px]">
                      <h2 className="!text-xl m-0 tk-text-ink break-words">
                        {selectedReview.file_name}
                      </h2>
                      <p className="font-mono text-[11px] tk-text-muted mt-1.5 m-0">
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
                            <span className="pb-mono-label text-[11px] tk-text-muted">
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
                          <div className="text-sm tk-text-ink">
                            <strong>{selectedReview.classification.detected_document_type}</strong>{" "}
                            <span className="font-mono text-[11px] tk-text-muted">
                              ({Math.round(selectedReview.classification.confidence * 100)}% confidence)
                            </span>
                          </div>
                          <p className="text-xs tk-text-body-ink leading-relaxed m-0">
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
                            <span className="pb-mono-label text-[11px] tk-text-muted">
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
                          <p className="font-mono text-[11px] tk-text-ink m-0">
                            Tracked changes: {selectedReview.prior_draft.changeCount} (
                            {selectedReview.prior_draft.insertionCount} ins /{" "}
                            {selectedReview.prior_draft.deletionCount} del) · Comments:{" "}
                            {selectedReview.prior_draft.commentCount}
                            {selectedReview.prior_draft.authors.length > 0
                              ? ` · Authors: ${selectedReview.prior_draft.authors.join(", ")}`
                              : ""}
                          </p>
                          <p className="text-xs tk-text-body-ink leading-relaxed m-0">
                            {selectedReview.prior_draft.assessmentNote}
                          </p>
                        </div>
                      )}
                    </div>
                  )}

                  {selectedReview.warnings.length > 0 && (
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="pb-mono-label text-[11px] tk-text-muted">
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
                      <h3 className="pb-mono-label text-[11px] tk-text-ink m-0">
                        Reviewer Summary Comment
                      </h3>
                      <div className="border tk-border-faint tk-bg-paper p-4 text-sm tk-text-body-ink leading-relaxed whitespace-pre-wrap">
                        {selectedReview.general_comment}
                      </div>
                    </section>
                  )}

                  {selectedReview.applied_ops && selectedReview.applied_ops.length > 0 && (
                    <section className="space-y-3" data-testid="attorney-skim-sections">
                      <div className="flex flex-wrap items-baseline justify-between gap-2 pb-rule-bottom pb-2">
                        <h3 className="pb-mono-label text-[11px] tk-text-ink m-0">
                          Attorney Skim View — Changes by Section ({selectedReview.applied_ops.length})
                        </h3>
                        <span className="font-mono text-[11px] tk-text-muted">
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
                                  <span className="text-sm font-semibold tk-text-ink">
                                    {sectionLabel}
                                  </span>
                                  <span className="font-mono text-[11px] tk-text-muted">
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
                                    <span className="line-through tk-text-status-err-fg">
                                      {op.anchor}
                                    </span>
                                    {" → "}
                                    <span className="tk-text-status-ok-fg font-semibold">
                                      {op.newText}
                                    </span>
                                  </div>
                                )}
                                {op.op === "insert" && (
                                  <div>
                                    <span className="tk-text-muted">
                                      After &ldquo;{op.anchor}&rdquo;:{" "}
                                    </span>
                                    <span className="tk-text-status-ok-fg font-semibold">
                                      {op.newText}
                                    </span>
                                  </div>
                                )}
                                {op.op === "delete" && (
                                  <span className="line-through tk-text-status-err-fg">
                                    {op.anchor}
                                  </span>
                                )}
                                {op.op === "comment" && (
                                  <span className="tk-text-ink">
                                    On &ldquo;{op.anchor}&rdquo;
                                  </span>
                                )}
                              </div>

                              <div className="pb-note-internal">
                                <span className="pb-mono-label text-[11px] mr-2">
                                  Internal Attorney Note:
                                </span>
                                {op.internal_comment}
                              </div>

                              {op.comment_in_redline ? (
                                <div className="pb-note-external">
                                  <span className="pb-mono-label text-[11px] mr-2">
                                    In Deliverable Redline DOCX:
                                  </span>
                                  {op.comment_in_redline}
                                </div>
                              ) : (
                                <div className="font-mono text-[11px] tk-text-muted">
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
                      <h3 className="pb-mono-label text-[11px] tk-text-ink m-0">
                        Skipped Operations ({selectedReview.skipped_ops.length})
                      </h3>
                      <ul className="space-y-1.5 m-0 p-0 list-none text-xs tk-text-body-ink">
                        {selectedReview.skipped_ops.map((item, idx) => (
                          <li
                            key={`${item.op.paragraphId}-${idx}`}
                            className="border tk-border-faint tk-bg-paper px-3 py-2"
                          >
                            <span className="font-mono font-semibold tk-text-ink">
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
                      <ReviewArtifacts key={selectedReview.id} review={selectedReview} token={token} />
                    )}
                </div>
              </Card>
            )}
          </div>
        </div>
    </>
  );
}

function useReviewArtifact(path: string, token: string) {
  const [artifact, setArtifact] = useState<{ url?: string; filename?: string; error?: string } | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let url: string | undefined;

    async function load() {
      try {
        const res = await fetchReviewResponse(path, token, { signal });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const blob = await res.blob();
        if (signal.aborted) return;
        url = URL.createObjectURL(blob);
        const filename = res.headers.get("content-disposition")?.match(/filename="([^"]+)"/)?.[1];
        setArtifact({ url, filename });
      } catch (err: unknown) {
        if (!signal.aborted) setArtifact({ error: err instanceof Error ? err.message : String(err) });
      }
    }

    void load();
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [path, token]);

  return artifact;
}

function ReviewArtifacts({ review, token }: { review: ReviewRecord; token: string }) {
  const [showPdfPreview, setShowPdfPreview] = useState(false);
  const path = `/api/reviews/${encodeURIComponent(review.id)}`;
  const docx = useReviewArtifact(`${path}/docx`, token);
  const pdf = useReviewArtifact(`${path}/preview.pdf`, token);

  return (
    <div className="space-y-4 pt-4 pb-rule-top-ink">
      {(!docx || !pdf) && <p role="status" className="text-sm tk-text-muted">Loading review files…</p>}
      {docx?.error && <ErrorBox message={`Could not load redlined DOCX. ${docx.error}`} />}
      {pdf?.error && <ErrorBox message={`Could not load PDF preview. ${pdf.error}`} />}
      <div className="flex flex-wrap items-center gap-3">
        {docx?.url && (
          <a href={docx.url} download={docx.filename ?? "redlined.docx"} className="demo-button demo-button-primary">
            Download Redlined DOCX
          </a>
        )}
        {pdf?.url && (
          <>
            <a href={pdf.url} target="_blank" rel="noreferrer" className="demo-button">
              Open PDF Preview
            </a>
            <GhostButton onClick={() => setShowPdfPreview((prev) => !prev)}>
              {showPdfPreview ? "Hide Inline Preview" : "Show Inline PDF"}
            </GhostButton>
          </>
        )}
      </div>

      {showPdfPreview && pdf?.url && (
        <iframe
          title={`PDF Preview for ${review.file_name}`}
          src={pdf.url}
          className="w-full h-[560px] border tk-border-ink tk-bg-surface"
        />
      )}
    </div>
  );
}
