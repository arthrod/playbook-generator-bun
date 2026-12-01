// Live model transcript: every prompt sent to the model and every reply, in
// full, for this browser session. Reads the server session log (model.request
// / model.response / model.error entries recorded by src/server/model-trace.ts)
// and polls for new entries while the panel is open.
import { h } from "preact";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { copyText } from "./clipboard.ts";
import { getSessionId } from "./session_config.ts";

const OPEN_EVENT = "pb:transcript-open";
const POLL_MS = 1500;

export interface TranscriptMessage {
  role: string;
  content: unknown;
}

export interface ModelCall {
  callId: number;
  reviewId?: string;
  model?: string;
  schema?: string | null;
  messages: TranscriptMessage[];
  startedAt: string;
  reply?: string | null;
  finishReason?: string | null;
  usage?: { prompt_tokens?: number; completion_tokens?: number } | null;
  durationMs?: number;
  error?: string;
}

interface LogEntry {
  seq: number;
  timestamp: string;
  event: string;
  detail?: Record<string, unknown>;
}

/** Opens the transcript panel from anywhere, optionally scoped to one review. */
export function openModelTranscript(reviewId?: string): void {
  window.dispatchEvent(new window.CustomEvent(OPEN_EVENT, { detail: { reviewId } }));
}

const STEP_LABELS: Record<string, string> = {
  DocumentClassification: "Classify the document",
  EditOps: "Review clauses against the playbook",
  ReviewSummary: "Write the reviewer summary",
};

export function stepLabel(schema: string | null | undefined): string {
  if (!schema) return "Model call";
  return STEP_LABELS[schema] ?? schema.replace(/[_-]+/g, " ");
}

/** Folds model.* log entries into calls keyed by callId, oldest first. */
export function foldModelCalls(entries: LogEntry[], into = new Map<number, ModelCall>()): Map<number, ModelCall> {
  for (const entry of entries) {
    const d = entry.detail ?? {};
    const callId = typeof d.callId === "number" ? d.callId : null;
    if (callId === null || !entry.event.startsWith("model.")) continue;
    const call: ModelCall = into.get(callId) ?? { callId, messages: [], startedAt: entry.timestamp };
    if (typeof d.reviewId === "string") call.reviewId = d.reviewId;
    if (typeof d.model === "string") call.model = d.model;
    if (entry.event === "model.request") {
      call.startedAt = entry.timestamp;
      call.schema = typeof d.schema === "string" ? d.schema : null;
      call.messages = Array.isArray(d.messages) ? (d.messages as TranscriptMessage[]) : [];
    } else if (entry.event === "model.response") {
      call.reply = typeof d.content === "string" ? d.content : null;
      call.finishReason = typeof d.finishReason === "string" ? d.finishReason : null;
      call.usage = (d.usage as ModelCall["usage"]) ?? null;
      call.durationMs = typeof d.durationMs === "number" ? d.durationMs : undefined;
    } else if (entry.event === "model.error") {
      call.error = typeof d.error === "string" ? d.error : "Model call failed";
      call.durationMs = typeof d.durationMs === "number" ? d.durationMs : undefined;
    }
    into.set(callId, call);
  }
  return into;
}

function messageText(content: unknown): string {
  if (typeof content === "string") return content;
  return JSON.stringify(content, null, 2);
}

function formatDuration(ms: number | undefined): string | null {
  if (ms === undefined) return null;
  return ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`;
}

/** The whole exchange as plain text: what a reviewer pastes into a note or an email. */
function callAsText(call: ModelCall): string {
  const sent = call.messages.map((m) => `[${m.role}]\n${messageText(m.content)}`).join("\n\n");
  const reply = call.error ? `[error]\n${call.error}` : `[reply]\n${call.reply ?? "(no reply yet)"}`;
  return `${stepLabel(call.schema)}${call.model ? ` · ${call.model}` : ""}\n\n${sent}\n\n${reply}\n`;
}

function CallView({ call }: { call: ModelCall }) {
  const [copied, setCopied] = useState(false);
  const status = call.error ? "failed" : call.reply !== undefined ? "replied" : "waiting";
  const tokens = call.usage
    ? `${call.usage.prompt_tokens ?? "?"} in / ${call.usage.completion_tokens ?? "?"} out tokens`
    : null;
  const meta = [call.model, formatDuration(call.durationMs), tokens, call.reviewId ? `review ${call.reviewId.slice(0, 8)}` : null]
    .filter(Boolean)
    .join(" · ");
  return (
    <article className="pb-transcript-call" data-testid="transcript-call" data-status={status}>
      <header className="pb-transcript-call-head">
        <h3>{stepLabel(call.schema)}</h3>
        <span className={`pb-badge ${status === "failed" ? "pb-badge-err" : status === "waiting" ? "pb-badge-mark" : "pb-badge-ok"}`}>
          {status === "waiting" ? "Waiting for model" : status === "failed" ? "Failed" : "Replied"}
        </span>
      </header>
      {meta && <p className="pb-transcript-meta">{meta}</p>}
      <button
        type="button"
        className="pb-inline-link pb-transcript-copy"
        onClick={async () => {
          if (await copyText(callAsText(call))) {
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
          }
        }}
      >
        {copied ? "Copied" : "Copy prompt and reply"}
      </button>
      <details open>
        <summary>Sent to the model</summary>
        {call.messages.map((message, i) => (
          <div key={i} className="pb-transcript-message">
            <p className="pb-transcript-role">{message.role}</p>
            <pre>{messageText(message.content)}</pre>
          </div>
        ))}
      </details>
      <details open>
        <summary>Model reply</summary>
        {status === "waiting" && <p className="pb-transcript-pending">No reply yet.</p>}
        {status === "failed" && <pre className="pb-transcript-error">{call.error}</pre>}
        {status === "replied" && <pre>{call.reply ?? "(empty reply)"}</pre>}
        {call.finishReason && call.finishReason !== "stop" && (
          <p className="pb-transcript-meta">Finish reason: {call.finishReason}</p>
        )}
      </details>
    </article>
  );
}

/**
 * Non-modal side panel. Mount once at the app root; open it with
 * openModelTranscript() or the header button.
 */
export function ModelTranscriptPanel() {
  const [open, setOpen] = useState(false);
  const [reviewFilter, setReviewFilter] = useState<string | null>(null);
  const [calls, setCalls] = useState<ModelCall[]>([]);
  const [error, setError] = useState<string | null>(null);
  const store = useRef(new Map<number, ModelCall>());
  const lastSeq = useRef(0);
  const closeButton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    function onOpen(event: Event) {
      const detail = (event as CustomEvent<{ reviewId?: string }>).detail;
      setReviewFilter(detail?.reviewId ?? null);
      setOpen(true);
    }
    window.addEventListener(OPEN_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_EVENT, onOpen);
  }, []);

  useEffect(() => {
    if (!open) return;
    closeButton.current?.focus();
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") setOpen(false);
    }
    window.addEventListener("keydown", onKey);
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const controller = new AbortController();
    async function poll() {
      try {
        const res = await fetch(`/api/session/logs?after=${lastSeq.current}`, {
          headers: { "X-Session-Id": getSessionId() },
          signal: controller.signal,
        });
        if (!res.ok) throw new Error(`Transcript unavailable (${res.status})`);
        const data = (await res.json()) as { entries?: LogEntry[] };
        const entries = Array.isArray(data.entries) ? data.entries : [];
        if (entries.length > 0) {
          lastSeq.current = Math.max(lastSeq.current, ...entries.map((e) => e.seq));
          foldModelCalls(entries, store.current);
          setCalls([...store.current.values()]);
        }
        setError(null);
      } catch (err) {
        if (controller.signal.aborted) return;
        setError(err instanceof Error ? err.message : String(err));
      }
      if (!stopped) timer = setTimeout(() => void poll(), POLL_MS);
    }
    void poll();
    return () => {
      stopped = true;
      controller.abort();
      if (timer) clearTimeout(timer);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const visible = useMemo(() => {
    const scoped = reviewFilter ? calls.filter((c) => c.reviewId === reviewFilter) : calls;
    return [...scoped].sort((a, b) => b.callId - a.callId);
  }, [calls, reviewFilter]);
  const waiting = visible.filter((c) => c.reply === undefined && !c.error).length;

  if (!open) return null;
  return (
    <aside className="pb-transcript" aria-label="Live model transcript" data-testid="model-transcript">
      <header className="pb-transcript-head">
        <div>
          <h2>Model transcript</h2>
          <p className="pb-transcript-meta" aria-live="polite">
            {visible.length === 0
              ? "No model calls yet"
              : `${visible.length} call${visible.length === 1 ? "" : "s"}${waiting ? `, ${waiting} waiting` : ""}`}
            {reviewFilter ? ` for review ${reviewFilter.slice(0, 8)}` : " this session"}
          </p>
        </div>
        <div className="pb-transcript-actions">
          {reviewFilter && (
            <button type="button" className="app-reset" onClick={() => setReviewFilter(null)}>
              Show all
            </button>
          )}
          <button type="button" ref={closeButton} className="app-reset" onClick={() => setOpen(false)}>
            Close
          </button>
        </div>
      </header>
      {error && <p className="pb-transcript-error-line" role="alert">{error}</p>}
      <div className="pb-transcript-body">
        {visible.length === 0 ? (
          <p className="pb-transcript-empty">
            {reviewFilter
              ? "No model calls are recorded for this review in this browser session. Calls appear here, word for word, while a review runs."
              : "Build a playbook or run a review. Each prompt sent to the model, including the playbook rules it was given, and each reply appear here, word for word, as they happen."}
          </p>
        ) : (
          visible.map((call) => <CallView key={call.callId} call={call} />)
        )}
      </div>
    </aside>
  );
}
