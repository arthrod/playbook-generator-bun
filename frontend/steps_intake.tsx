import { Fragment, h, type TargetedDragEvent, type TargetedEvent } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { GOVERNING_LAW_OPTIONS, INTENT_LABEL, INTENT_OPTIONS } from "../shared/catalog.ts";
import { fallbackMessage, needsFallback, pickExtractor } from "../shared/ingest.ts";
import { MAX_UPLOAD_CHARS } from "./session.ts";
import { SAMPLE_DOC, SAMPLE_DOC_NAME } from "./sample.ts";
import { extractDocxText, extractPdfText } from "./fileextract.ts";
import { Card, Chip, ErrorBox, GhostButton, HelpInline, PrimaryButton } from "./ui.tsx";
import type { ClientSession, PlaybookBrief } from "../shared/types.ts";

// ---------- Step 1: Intent ----------

function IntentStep({
  brief,
  onNext,
  onOpenLibrary,
}: {
  brief: PlaybookBrief;
  onNext: (patch: Partial<PlaybookBrief>) => void;
  onOpenLibrary?: () => void;
}) {
  const [intent, setIntent] = useState(brief.intent);
  const [focus, setFocus] = useState(brief.focus);

  // Public demo (no ADMIN_TOKEN): the full library is closed. Saves still go to SQLite.
  const [demo, setDemo] = useState(false);
  useEffect(() => {
    fetch("/api/mode")
      .then((r) => (r.ok ? r.json() : { demo: false }))
      .then((m: { demo?: boolean }) => setDemo(m.demo === true))
      .catch(() => {});
  }, []);

  return (
    <Card>
      {demo && (
        <p className="mb-4 rounded border tk-border-status-warn-border tk-bg-status-warn-bg px-3 py-2.5 text-sm tk-text-status-warn-fg">
          Public demo. Do not enter real names or confidential facts. What you type is sent to
          a model through OpenRouter to generate suggestions. A confirmed playbook is stored in
          this server’s database. The library opens a sample playbook and does not list
          other records.
        </p>
      )}
      <div className="flex items-start justify-between gap-3 mb-1">
        <h2 className="text-xl font-semibold">What do you need?</h2>
        {onOpenLibrary && (
          <button
            type="button"
            onClick={onOpenLibrary}
            data-testid="open-library"
            className="text-xs font-semibold tk-text-body-ink tk-hover-text-ink underline shrink-0 mt-1"
          >
            My playbooks →
          </button>
        )}
      </div>
      <p className="text-sm tk-text-body-ink mb-5">
        Pick the closest match. It sets how deep the draft goes, so you are
        not handed a 30-rule playbook when you wanted one clause.
      </p>
      <div className="space-y-2">
        {INTENT_OPTIONS.map((o) => {
          const active = intent === o.id;
          return (
            <button
              key={o.id}
              type="button"
              onClick={() => setIntent(o.id)}
              aria-pressed={active}
              className={
                "intent-choice w-full text-left rounded-lg border px-4 py-3 transition " +
                (active
                  ? "tk-border-ink tk-bg-ink text-white"
                  : "tk-border-faint bg-white tk-hover-border-ink")
              }
            >
              <div className="font-medium text-sm">{o.label}</div>
              <div className={"text-xs mt-0.5 " + (active ? "tk-text-muted" : "tk-text-muted")}>
                {o.help}
              </div>
            </button>
          );
        })}
      </div>

      {(intent === "single_clause" || intent === "unsure") && (
        <div className="mt-5">
          <label htmlFor="intent-focus" className="block text-sm font-medium mb-1">
            {intent === "single_clause" ? "Which clause / topic?" : "What are you trying to do? (optional)"}
            {intent === "single_clause" && <span className="tk-text-status-err-fg"> *</span>}
          </label>
          <input
            id="intent-focus"
            className="w-full border tk-border-ink rounded px-3 py-2 text-sm"
            placeholder={
              intent === "single_clause"
                ? "e.g. Limitation of liability, IP ownership, Termination"
                : "e.g. Vendor sent their MSA and I don't know where to start"
            }
            value={focus}
            onInput={(e: TargetedEvent<HTMLInputElement, Event>) => setFocus(e.currentTarget.value)}
          />
        </div>
      )}

      <div className="mt-6 flex justify-end">
        <PrimaryButton
          onClick={() => {
            if (intent === "single_clause" && !focus.trim()) return;
            onNext({ intent, focus: focus.trim() });
          }}
          disabled={intent === "single_clause" && !focus.trim()}
        >
          Continue — paste document
        </PrimaryButton>
      </div>
      <HelpInline brief={{ intent, focus }} />
    </Card>
  );
}

// ---------- Step 3: AI context elicitation ----------

function ElicitStep({
  session,
  onBack,
  onAnswers,
}: {
  session: ClientSession;
  onBack: () => void;
  onAnswers: (answers: Record<string, string>) => void;
}) {
  const elicitation = session.elicitation;
  const [answers, setAnswers] = useState<Record<string, string>>(() => {
    if (session.elicit_answers && Object.keys(session.elicit_answers).length) {
      return { ...session.elicit_answers };
    }
    const init: Record<string, string> = {};
    if (elicitation) {
      for (const f of elicitation.fields) {
        init[f.id] = f.recommended || "";
      }
    }
    return init;
  });
  const [custom, setCustom] = useState<Record<string, string>>({});
  const [govLaw, setGovLaw] = useState<string>(session.brief.governing_law ?? "");
  const [govLawCustom, setGovLawCustom] = useState<string>("");
  const [err, setErr] = useState<string | null>(null);

  if (!elicitation) {
    return (
      <Card>
        <p className="text-sm tk-text-body-ink">No elicitation loaded.</p>
        <GhostButton onClick={onBack}>Back</GhostButton>
      </Card>
    );
  }

  const fields = elicitation.fields;

  function setAnswer(id: string, value: string) {
    setAnswers((prev) => ({ ...prev, [id]: value }));
    setCustom((prev) => ({ ...prev, [id]: "" }));
  }

  function submit() {
    const merged: Record<string, string> = { ...answers };
    for (const f of fields) {
      const c = (custom[f.id] ?? "").trim();
      if (c) merged[f.id] = c;
    }
    // Governing law is a standalone context input (not an AI-elicited field).
    // Always convey it (even ""), so clearing the field actually clears it in
    // the brief rather than leaving the prior value stuck.
    merged.governing_law = govLawCustom.trim() || govLaw.trim();
    for (const f of fields) {
      if (f.required && !(merged[f.id] ?? "").trim()) {
        setErr(`“${f.label}” is required — pick a chip or write your own.`);
        return;
      }
    }
    // our_side always required effectively
    if (!(merged.our_side ?? "").trim()) {
      setErr("Tell us your side of the table — pick a role or type a custom one.");
      return;
    }
    setErr(null);
    onAnswers(merged);
  }

  return (
    <Card>
      <div className="text-[11px] font-semibold uppercase tracking-[0.18em] tk-text-muted mb-1">
        AI elicitation
      </div>
      <h2 className="text-xl font-semibold mb-1">Confirm context</h2>
      <p className="text-sm tk-text-body-ink mb-4">{elicitation.intro}</p>

      <div className="flex flex-wrap gap-2 mb-5">
        <span className="pb-badge">
          Detected: {elicitation.detected_agreement_type}
        </span>
        <span className="pb-badge">
          Parties: {elicitation.detected_parties}
        </span>
        <span className="pb-badge pb-badge-mark">
          Intent: {INTENT_LABEL[session.brief.intent] ?? session.brief.intent}
        </span>
      </div>

      {elicitation.intent_suggestion &&
        elicitation.intent_suggestion !== session.brief.intent && (
        <div className="border tk-border-ink tk-bg-paper p-3 text-sm tk-text-ink mb-4">
          <span className="pb-badge pb-badge-mark mr-2">Suggested Intent</span>
          <strong>{INTENT_LABEL[elicitation.intent_suggestion] ?? elicitation.intent_suggestion}</strong>
          {elicitation.intent_suggestion_reason
            ? ` — ${elicitation.intent_suggestion_reason}`
            : ""}
          {elicitation.fields.some((f) => f.id === "intent")
            ? " (pick below)"
            : ""}
        </div>
      )}

      <div className="space-y-6">
        {elicitation.fields.map((f) => {
          const picked = answers[f.id] ?? "";
          const customVal = custom[f.id] ?? "";
          const display = customVal.trim() || picked;
          return (
            <div key={f.id} className="border tk-border-ink p-4">
              <label className="block font-medium text-sm mb-0.5">
                {f.label}
                {f.required && <span className="tk-text-status-err-fg"> *</span>}
              </label>
              {f.help && (
                <p className="text-xs tk-text-muted mb-2">{f.help}</p>
              )}

              {/* Your current answer */}
              <div
                className={
                  "mb-3 border px-3 py-2 text-sm " +
                  (display
                    ? "tk-border-ink tk-bg-paper tk-text-ink"
                    : "tk-border-faint tk-bg-paper tk-text-muted")
                }
              >
                <div className="pb-mono-label text-[11px] tk-text-muted mb-0.5">
                  Your answer
                </div>
                {display || "Pick a suggestion or write your own…"}
              </div>

              {f.suggestions.length > 0 && (
                <div className="flex flex-wrap gap-2 mb-3">
                  {f.suggestions.map((s) => {
                    const active = !customVal.trim() && picked === s;
                    return (
                      <Chip key={s} active={active} onClick={() => setAnswer(f.id, s)}>
                        {s}
                        {s === f.recommended ? " ★" : ""}
                      </Chip>
                    );
                  })}
                </div>
              )}

              {f.input_type === "textarea" ? (
                <textarea
                  aria-label={`${f.label}: your own answer`}
                  className="w-full border border-dashed tk-border-ink px-3 py-2 text-sm min-h-[72px] tk-bg-paper"
                  placeholder={
                    f.id === "our_side"
                      ? "Or type a custom role (e.g. guarantor, franchisee, target board…)"
                      : "Or write your own"
                  }
                  value={customVal}
                  onInput={(e: TargetedEvent<HTMLTextAreaElement, Event>) => {
                    const v = e.currentTarget.value;
                    setCustom((prev) => ({ ...prev, [f.id]: v }));
                    if (v.trim()) {
                      setAnswers((prev) => ({ ...prev, [f.id]: v }));
                    } else {
                      // Custom text cleared: drop the stale answer so it isn't submitted.
                      setAnswers((prev) => {
                        const next = { ...prev };
                        delete next[f.id];
                        return next;
                      });
                    }
                  }}
                />
              ) : (
                <input
                  aria-label={`${f.label}: your own answer`}
                  className="w-full border border-dashed tk-border-ink px-3 py-2 text-sm tk-bg-paper"
                  placeholder={
                    f.id === "our_side"
                      ? "Or type a custom role (e.g. guarantor, mezz lender, JV partner…)"
                      : "Or write your own"
                  }
                  value={customVal}
                  onInput={(e: TargetedEvent<HTMLInputElement, Event>) => {
                    const v = e.currentTarget.value;
                    setCustom((prev) => ({ ...prev, [f.id]: v }));
                    if (v.trim()) {
                      setAnswers((prev) => ({ ...prev, [f.id]: v }));
                    } else {
                      // Custom text cleared: drop the stale answer so it isn't submitted.
                      setAnswers((prev) => {
                        const next = { ...prev };
                        delete next[f.id];
                        return next;
                      });
                    }
                  }}
                />
              )}
            </div>
          );
        })}

        <div className="border tk-border-ink p-4" data-testid="governing-law">
          <label className="block font-medium text-sm mb-0.5">Governing law (optional)</label>
          <p className="text-xs tk-text-muted mb-2">
            Which law governs the deal? Steers jurisdiction-specific norms
            (non-compete, liability caps, penalty enforceability). Leave blank if unsure.
          </p>
          <div
            className={
              "mb-3 border px-3 py-2 text-sm " +
              ((govLawCustom.trim() || govLaw)
                ? "tk-border-ink tk-bg-paper tk-text-ink"
                : "tk-border-faint tk-bg-paper tk-text-muted")
            }
          >
            <div className="pb-mono-label text-[11px] tk-text-muted mb-0.5">
              Your answer
            </div>
            {govLawCustom.trim() || govLaw || "No jurisdiction selected"}
          </div>
          <div className="flex flex-wrap gap-2 mb-3">
            {GOVERNING_LAW_OPTIONS.map((s) => (
              <Chip
                key={s}
                active={!govLawCustom.trim() && govLaw === s}
                onClick={() => {
                  setGovLaw(s);
                  setGovLawCustom("");
                }}
              >
                {s}
              </Chip>
            ))}
          </div>
          <input
            data-testid="governing-law-custom"
            aria-label="Governing law: another jurisdiction"
            className="w-full border border-dashed tk-border-ink px-3 py-2 text-sm tk-bg-paper"
            placeholder="Or type a jurisdiction (e.g. Singapore, Ontario, Germany)"
            value={govLawCustom}
            onInput={(e: TargetedEvent<HTMLInputElement, Event>) => {
              const v = e.currentTarget.value;
              setGovLawCustom(v);
              // Mirror the elicited-field custom fix: clearing the custom text
              // clears the selection too, so the value can actually be removed.
              setGovLaw(v.trim() ? v : "");
            }}
          />
        </div>
      </div>

      {err && <ErrorBox message={err} />}

      <div className="mt-6 flex justify-between gap-3">
        <GhostButton onClick={onBack}>Back to document</GhostButton>
        <PrimaryButton onClick={submit}>Generate playbook positions</PrimaryButton>
      </div>
      <HelpInline brief={session.brief} />
    </Card>
  );
}

// ---------- Step 3: Document ----------

const NOTICE_KEY = "playbook-from-doc.notice.data-handling.dismissed";

function DocumentStep({
  session,
  onBack,
  onContinue,
}: {
  session: ClientSession;
  onBack: () => void;
  /** name + text + filename + redact-opt-in → AI elicit (not full extract yet). */
  onContinue: (
    name: string,
    text: string,
    filename: string | null,
    redact: boolean,
  ) => void;
}) {
  const [name, setName] = useState(session.brief.name);
  const [text, setText] = useState(session.document_text);
  const [filename, setFilename] = useState<string | null>(session.source_filename);
  const [err, setErr] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [extracting, setExtracting] = useState(false);
  const [redact, setRedact] = useState<boolean>(session.redact_before_send);
  const [noticeOpen, setNoticeOpen] = useState<boolean>(() => {
    try {
      return localStorage.getItem(NOTICE_KEY) !== "1";
    } catch {
      return true;
    }
  });
  const inputRef = useRef<HTMLInputElement>(null);

  function dismissNotice() {
    setNoticeOpen(false);
    try {
      localStorage.setItem(NOTICE_KEY, "1");
    } catch { /* ignore quota */ }
  }

  /** Accept extracted text into the paste box (respecting the char cap). */
  function acceptText(body: string, fname: string) {
    setText(body.length > MAX_UPLOAD_CHARS ? body.slice(0, MAX_UPLOAD_CHARS) : body);
    setFilename(fname);
    setErr(null);
  }

  async function readFile(file: File) {
    // Binary docs (.docx/.pdf) can be larger than plain text; allow up to 15 MB.
    if (file.size > 15 * 1024 * 1024) {
      setErr("File too large (max 15 MB). Paste the text instead.");
      return;
    }
    const fname = file.name;
    const kind = pickExtractor(fname, file.type);
    setFilename(fname);

    if (kind === "text") {
      try {
        acceptText(await file.text(), fname);
      } catch {
        setErr(fallbackMessage("error", fname));
      }
      return;
    }

    if (kind === "unsupported") {
      setErr(fallbackMessage("unsupported", fname));
      return;
    }

    // .docx / .pdf → parse CLIENT-SIDE (never uploaded). Any failure or a
    // text-less (scanned/image) result falls back to the always-present paste box.
    setExtracting(true);
    setErr(null);
    try {
      const body = kind === "docx"
        ? await extractDocxText(file)
        : await extractPdfText(file);
      if (needsFallback(body)) {
        setErr(fallbackMessage("empty", fname));
      } else {
        acceptText(body, fname);
      }
    } catch (_e) {
      setErr(fallbackMessage("error", fname));
    } finally {
      setExtracting(false);
    }
  }

  function submit() {
    if (!name.trim()) {
      setErr("Give the playbook a short name.");
      return;
    }
    if (text.trim().length < 40) {
      setErr("Paste at least a few clauses (≈40+ characters).");
      return;
    }
    if (session.brief.intent === "single_clause" && !session.brief.focus.trim()) {
      setErr("Single-clause intent needs a focus topic — go back and set it.");
      return;
    }
    setErr(null);
    onContinue(name.trim(), text, filename, redact);
  }

  const intentLabel = INTENT_LABEL[session.brief.intent] ?? session.brief.intent;

  return (
    <Card>
      <h2 className="text-xl font-semibold mb-1">Your document</h2>
      <p className="text-sm tk-text-body-ink mb-2">
        Paste the agreement. Next, the AI will <strong>elicit</strong> your side
        of the table and related context (with alternatives you can customize) —
        matched to your intent: <em>{intentLabel}</em>
        {session.brief.focus ? ` · focus: ${session.brief.focus}` : ""}.
      </p>
      <p className="text-xs tk-text-muted mb-4">
        Loans, leases, NDAs, M&A, employment, SaaS… the model must follow{" "}
        <em>this</em> document, not invent SaaS defaults.
      </p>

      {noticeOpen && (
        <div
          data-testid="data-handling-notice"
          className="mb-4 rounded-lg border tk-border-status-warn-border tk-bg-status-warn-bg px-4 py-3 text-xs leading-relaxed tk-text-status-warn-fg"
        >
          <div className="flex items-start justify-between gap-3">
            <div className="font-semibold tk-text-status-warn-fg">How your document is handled</div>
            <button
              type="button"
              data-testid="dismiss-data-handling-notice"
              onClick={dismissNotice}
              className="shrink-0 tk-text-status-warn-fg tk-hover-text-ink underline text-[11px] font-semibold"
            >
              Dismiss
            </button>
          </div>
          <ul className="mt-1.5 list-disc pl-4 space-y-1">
            <li>
              The pasted / extracted text is <strong>sent to the AI model</strong> to
              generate negotiating positions.
            </li>
            <li>
              <strong>.docx and PDF files are parsed in your browser</strong> — the file
              itself is never uploaded.
            </li>
            <li>
              By default an ~8,000-character <strong>excerpt is stored</strong> with the
              saved playbook. You can turn this off at the save step
              (“Save positions only”).
            </li>
          </ul>
        </div>
      )}

      <label htmlFor="playbook-name" className="block text-sm font-medium mb-1">
        Playbook name <span className="tk-text-status-err-fg">*</span>
      </label>
      <input
        id="playbook-name"
        className="w-full border tk-border-ink rounded px-3 py-2 text-sm mb-4"
        placeholder="e.g. Term loan positions v1 · NDA review guide"
        value={name}
        onInput={(e: TargetedEvent<HTMLInputElement, Event>) => setName(e.currentTarget.value)}
      />

      <div
        className={
          "border-2 border-dashed rounded-lg px-4 py-6 text-center mb-4 transition " +
          (dragging ? "tk-border-ink tk-bg-paper" : "tk-border-ink tk-bg-paper")
        }
        onDragOver={(e: TargetedDragEvent<HTMLDivElement>) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e: TargetedDragEvent<HTMLDivElement>) => {
          e.preventDefault();
          setDragging(false);
          const f = e.dataTransfer?.files?.[0];
          if (f) void readFile(f);
        }}
      >
        <p className="text-sm tk-text-body-ink mb-2">
          Drop a <strong>.docx, .pdf, or .txt</strong> file, or{" "}
          <button
            type="button"
            className="underline tk-text-ink"
            onClick={() => inputRef.current?.click()}
          >
            browse
          </button>
        </p>
        <p className="text-xs tk-text-muted">
          .docx and PDF are read <strong>in your browser</strong> — nothing is
          uploaded. Scanned/image PDFs can't be read; paste those instead.
        </p>
        {extracting && (
          <p
            role="status"
            data-testid="extracting-indicator"
            className="mt-2 inline-flex items-center gap-2 text-xs font-medium tk-text-ink"
          >
            <span aria-hidden="true" className="pb-spinner" />
            Extracting text from {filename ?? "your file"}…
          </p>
        )}
        <p className="mt-2 text-xs tk-text-muted">
          No document handy?{" "}
          <button
            type="button"
            className="pb-inline-link bg-transparent border-0 p-0 text-xs"
            onClick={() => {
              setText(SAMPLE_DOC);
              setFilename(null);
              if (!name.trim()) setName(SAMPLE_DOC_NAME);
              setErr(null);
            }}
          >
            Try a sample NDA
          </button>
        </p>
        <input
          ref={inputRef}
          data-testid="file-input"
          type="file"
          accept=".docx,.pdf,.txt,.md,.rtf,.csv,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain"
          className="hidden"
          onChange={(e: TargetedEvent<HTMLInputElement, Event>) => {
            const f = e.currentTarget.files?.[0];
            if (f) void readFile(f);
          }}
        />
        {filename && (
          <p className="mt-2 text-xs font-medium tk-text-ink">Attached: {filename}</p>
        )}
      </div>

      <label htmlFor="agreement-text" className="block text-sm font-medium mb-1">Agreement text</label>
      <textarea
        id="agreement-text"
        data-testid="document-text"
        className="w-full border tk-border-ink rounded px-3 py-2 text-sm min-h-[220px] font-mono leading-relaxed"
        placeholder="Paste clauses here…"
        value={text}
        // Clamp typed/pasted text to the same ceiling the file-attach path
        // enforces, so a huge paste can't slip past MAX_UPLOAD_CHARS.
        onInput={(e: TargetedEvent<HTMLTextAreaElement, Event>) => setText(e.currentTarget.value.slice(0, MAX_UPLOAD_CHARS))}
      />
      <div className="mt-1 text-xs tk-text-muted">
        {text.length.toLocaleString()} characters
        {text.length > 14000 && " — long docs are truncated for the free model"}
      </div>

      <label className="mt-4 flex items-start gap-2.5 rounded border tk-border-faint tk-bg-paper px-3 py-2.5 cursor-pointer select-none">
        <input
          type="checkbox"
          data-testid="redact-toggle"
          checked={redact}
          onChange={(e: TargetedEvent<HTMLInputElement, Event>) => setRedact(e.currentTarget.checked)}
          aria-label="Redact party names and sensitive details before sending to AI"
          className="mt-0.5 h-4 w-4 tk-accent-ink"
        />
        <span className="text-sm tk-text-ink">
          <span className="font-medium tk-text-ink">
            Redact party names &amp; sensitive details before sending to AI.
          </span>{" "}
          Emails, amounts, dates and party names are replaced with placeholders
          before the text leaves your browser; real values are restored in the
          results you see.
        </span>
      </label>

      {err && <ErrorBox message={err} />}

      <div className="mt-6 flex justify-between gap-3">
        <GhostButton onClick={onBack}>Back</GhostButton>
        <PrimaryButton onClick={submit} disabled={text.trim().length < 40 || !name.trim()}>
          Continue — AI will ask about context
        </PrimaryButton>
      </div>
      <HelpInline brief={session.brief} />
    </Card>
  );
}

// ---------- Processing / eliciting spinners ----------

function ProcessingStep({
  name,
  mode,
}: {
  name: string;
  mode: "elicit" | "extract";
}) {
  return (
    <Card className="text-center py-12">
      <div aria-hidden="true" className="pb-spinner pb-spinner-lg mb-4" />
      <h2 className="text-lg font-semibold" role="status">
        {mode === "elicit" ? "Reading the agreement…" : "Drafting positions…"}
      </h2>
      <p className="text-sm tk-text-body-ink mt-2 max-w-md mx-auto">
        {mode === "elicit" ? (
          <>
            Detecting agreement type and preparing context questions (your side,
            audience, focus…) for <strong>{name || "your playbook"}</strong>.
          </>
        ) : (
          <>
            Proposing preferred / fallback / avoid language for{" "}
            <strong>{name || "your playbook"}</strong>. Usually 10–40s on the free
            model.
          </>
        )}
      </p>
    </Card>
  );
}


export { DocumentStep, ElicitStep, IntentStep, ProcessingStep };
