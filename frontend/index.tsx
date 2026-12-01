import { Fragment, h, render } from "preact";
import { useRef, useState } from "preact/hooks";
import { applyElicitAnswers } from "../shared/catalog.ts";
import { prepareElicitation } from "../shared/elicit_redaction.ts";
import { type Redaction, redactSensitive } from "../shared/redact.ts";
import { restoreExtractResponse } from "../shared/extract_redaction.ts";
import {
  buildRecord,
  callElicitBrief,
  callExtract,
  fetchDemoPlaybook,
  loadSession,
  persist,
  resetSession,
  sessionFromRecord,
  STATE_KEY,
} from "./session.ts";
import { Card, ErrorBox, GhostButton, PrimaryButton, Shell } from "./ui.tsx";
import { DocumentStep, ElicitStep, IntentStep, ProcessingStep } from "./steps_intake.tsx";
import { ConfirmStep, ReviewStep, SavedStep } from "./steps_review.tsx";
import { DEMO_FAMILY_ID } from "../shared/demo_playbook.ts";
import { LibraryScreen } from "./library.tsx";
import { CounterReviewScreen } from "./counter.tsx";
import { ProcessorScreen } from "./processor.tsx";
import { type DemoFixtureName, DemoHubScreen } from "./demo_hub.tsx";
import { ModelTranscriptPanel } from "./transcript.tsx";
import { SettingsScreen } from "./settings.tsx";
import { ObfuscationLabScreen } from "./obfuscation_lab.tsx";
import { logClientEvent } from "./session_logs.ts";
import type {
  ClientSession,
  PlaybookBrief,
  PlaybookRecord,
  RuleSelection,
  Stage,
} from "../shared/types.ts";

// ---------- App ----------

/**
 * Best-effort exact party names to mask, drawn from detected party vocabulary /
 * detected parties and our_side. redactSensitive also auto-detects org names,
 * emails, amounts, dates, etc., so this only widens coverage for bare names.
 */
function collectParties(session: ClientSession): string[] {
  const raw = [
    session.party_vocabulary,
    session.elicitation?.detected_parties ?? "",
    session.brief.our_side,
  ].join(" / ");
  const seen = new Set<string>();
  const out: string[] = [];
  for (const piece of raw.split(/\s*(?:\/|,|;|\band\b|&)\s*/i)) {
    const t = piece.trim();
    if (t.length < 3) continue;
    if (/^(parties as named|unknown|either|neutral|not sure yet)$/i.test(t)) continue;
    if (seen.has(t.toLowerCase())) continue;
    seen.add(t.toLowerCase());
    out.push(t);
  }
  return out;
}

type ActiveSurface =
  | "hub"
  | "builder"
  | "processor"
  | "library"
  | "obfuscation"
  | "settings";

function App() {
  const [session, setSession] = useState<ClientSession>(() => loadSession());
  const builderOperation = useRef(0);
  const navigation = useRef(0);
  // Initial landing page is the Cloudflare-ready Demo Hub showcasing all workflows.
  const [surface, setSurface] = useState<ActiveSurface>("hub");
  const [processorFixture, setProcessorFixture] = useState<DemoFixtureName | null>(null);
  // Access token stays only in component memory; it is never persisted with drafts.
  const [adminToken, setAdminToken] = useState("");
  // Counterparty-review overlay: a saved playbook whose rules we check a draft
  // against. Held transiently (not persisted) — it is a review tool, not a draft.
  const [counterRecord, setCounterRecord] = useState<PlaybookRecord | null>(null);
  // Show a one-time notice when a previous draft was restored from localStorage.
  const [resumed, setResumed] = useState<boolean>(() => {
    try {
      const raw = localStorage.getItem(STATE_KEY);
      if (!raw) return false;
      const st = (JSON.parse(raw) as ClientSession).stage;
      return !!st && st !== "intent" && st !== "saved";
    } catch {
      return false;
    }
  });

  function openSurface(next: ActiveSurface, fixture: DemoFixtureName | null = null) {
    navigation.current++;
    setCounterRecord(null);
    setProcessorFixture(fixture);
    setSurface(next);
    logClientEvent("info", "nav.surface", { surface: next, fixture });
  }

  async function openCounterDemo() {
    const request = ++navigation.current;
    try {
      const demo = await fetchDemoPlaybook();
      if (request !== navigation.current) return;
      setCounterRecord(demo.payload);
      logClientEvent("info", "nav.counter_demo", { playbook: demo.name });
    } catch {
      if (request === navigation.current) openSurface("library");
    }
  }

  function update(patch: Partial<ClientSession>) {
    setSession((prev) => {
      const next = { ...prev, ...patch };
      persist(next);
      return next;
    });
  }

  function go(stage: Stage) {
    update({ stage, error_message: null });
  }

  function onReset() {
    builderOperation.current++;
    setSession(resetSession());
  }

  // Duplicate a saved playbook into a fresh, editable session (review stage),
  // threading family_id so a later Save continues that lineage as a new version.
  function onDuplicate(record: PlaybookRecord, familyId: string, version: number) {
    builderOperation.current++;
    const lineage = familyId === DEMO_FAMILY_ID ? null : familyId;
    const next = sessionFromRecord(record, lineage, lineage ? version : null);
    setSession(next);
    persist(next);
    openSurface("builder");
  }

  async function runElicit(
    name: string,
    text: string,
    filename: string | null,
    redact?: boolean,
  ) {
    const operation = ++builderOperation.current;
    const brief = { ...session.brief, name };
    update({
      brief,
      document_text: text,
      source_filename: filename,
      // Redaction is a Document-step opt-in; carry it forward if provided.
      ...(typeof redact === "boolean" ? { redact_before_send: redact } : {}),
      stage: "eliciting",
      error_message: null,
      elicitation: null,
      elicit_answers: {},
    });
    try {
      const prepared = prepareElicitation(text, redact ?? session.redact_before_send, collectParties(session));
      const elicitation = prepared.restore(await callElicitBrief(brief, prepared.text));
      if (operation !== builderOperation.current) return;
      const answers: Record<string, string> = {};
      for (const f of elicitation.fields) {
        answers[f.id] = f.recommended || "";
      }
      update({
        stage: "elicit",
        elicitation,
        elicit_answers: answers,
        agreement_type: elicitation.detected_agreement_type,
        party_vocabulary: elicitation.detected_parties,
      });
    } catch (e: unknown) {
      if (operation !== builderOperation.current) return;
      update({
        stage: "error",
        error_message: (e instanceof Error ? e.message : String(e)),
      });
    }
  }

  async function runExtract(briefOverride?: PlaybookBrief) {
    const operation = ++builderOperation.current;
    const brief = briefOverride ?? session.brief;
    const filename = session.source_filename;
    update({
      brief,
      stage: "processing",
      error_message: null,
    });
    try {
      // Confidentiality: optionally redact before the document leaves the browser.
      // The AI only ever sees placeholders; we restore real values for display.
      // Quote verification runs server-side against the redacted text (placeholders
      // present on both sides, so it still matches).
      let text = session.document_text;
      let redactions: Redaction[] = [];
      if (session.redact_before_send) {
        const out = redactSensitive(text, { parties: collectParties(session) });
        text = out.redacted;
        redactions = out.redactions;
      }
      const res = restoreExtractResponse(await callExtract(brief, text, filename), redactions);
      if (operation !== builderOperation.current) return;
      const rules = res.rules;
      const selections: Record<string, RuleSelection> = {};
      for (const r of rules) selections[r.id] = "selected";
      update({
        stage: "review",
        rules,
        selections,
        edits: {},
        agreement_type: res.agreement_type ?? session.agreement_type,
        party_vocabulary: res.party_vocabulary ?? session.party_vocabulary,
        summary: res.summary,
        ai_notes: res.ai_notes,
        intent_suggestion: res.intent_suggestion,
        intent_suggestion_reason: res.intent_suggestion_reason,
      });
    } catch (e: unknown) {
      if (operation !== builderOperation.current) return;
      update({
        stage: "error",
        error_message: (e instanceof Error ? e.message : String(e)),
      });
    }
  }

  function onElicitAnswers(answers: Record<string, string>) {
    const brief = applyElicitAnswers(
      session.brief,
      answers,
      session.elicitation,
    );
    update({ brief, elicit_answers: answers });
    void runExtract(brief);
  }

  const stage = session.stage;

  function renderWorkspace() {
    // Counter-review takes precedence over the library/hub it was opened from.
    if (counterRecord) {
      return (
        <CounterReviewScreen
          rules={Array.isArray(counterRecord.rules) ? counterRecord.rules : []}
          playbookName={counterRecord.name}
          partyVocabulary={counterRecord.party_vocabulary}
          onClose={() => openSurface("library")}
          onOpenHub={() => openSurface("hub")}
          onOpenBuilder={() => openSurface("builder")}
          onOpenProcessor={() => openSurface("processor")}
          onOpenLibrary={() => openSurface("library")}
          onOpenObfuscation={() => openSurface("obfuscation")}
          onOpenSettings={() => openSurface("settings")}
        />
      );
    }

    if (surface === "hub") {
      return (
        <DemoHubScreen
          onOpenBuilder={() => openSurface("builder")}
          onOpenProcessor={(fixture) => openSurface("processor", fixture ?? null)}
          onOpenCounterDemo={() => void openCounterDemo()}
          onOpenLibrary={() => openSurface("library")}
          onOpenObfuscation={() => openSurface("obfuscation")}
          onOpenSettings={() => openSurface("settings")}
        />
      );
    }

    if (surface === "obfuscation") {
      return (
        <ObfuscationLabScreen
          onOpenHub={() => openSurface("hub")}
          onOpenBuilder={() => openSurface("builder")}
          onOpenProcessor={() => openSurface("processor")}
          onOpenLibrary={() => openSurface("library")}
          onOpenSettings={() => openSurface("settings")}
        />
      );
    }

    if (surface === "settings") {
      return (
        <SettingsScreen
          onOpenHub={() => openSurface("hub")}
          onOpenBuilder={() => openSurface("builder")}
          onOpenProcessor={() => openSurface("processor")}
          onOpenLibrary={() => openSurface("library")}
          onOpenObfuscation={() => openSurface("obfuscation")}
        />
      );
    }

    if (surface === "library") {
      return (
        <LibraryScreen
          token={adminToken}
          onTokenChange={setAdminToken}
          onClose={() => openSurface("builder")}
          onOpenHub={() => openSurface("hub")}
          onOpenProcessor={() => openSurface("processor")}
          onOpenObfuscation={() => openSurface("obfuscation")}
          onOpenSettings={() => openSurface("settings")}
          onDuplicate={onDuplicate}
          onReviewCounter={(record) => setCounterRecord(record)}
        />
      );
    }

    if (surface === "processor") {
      return (
        <ProcessorScreen
          token={adminToken}
          onTokenChange={setAdminToken}
          onBack={() => openSurface("builder")}
          onOpenHub={() => openSurface("hub")}
          onOpenLibrary={() => openSurface("library")}
          onOpenObfuscation={() => openSurface("obfuscation")}
          onOpenSettings={() => openSurface("settings")}
          initialFixture={processorFixture}
        />
      );
    }
    return null;
  }

  const builder = (
    <Shell
      stage={stage}
      onReset={onReset}
      onOpenHub={() => openSurface("hub")}
      onOpenProcessor={() => openSurface("processor")}
      onOpenLibrary={() => openSurface("library")}
      onOpenObfuscation={() => openSurface("obfuscation")}
      onOpenSettings={() => openSurface("settings")}
    >
      <div className="mb-4 flex items-center justify-end gap-2">
        <GhostButton onClick={() => openSurface("processor")}>
          Process &amp; Redline Agreement →
        </GhostButton>
      </div>
      {resumed && stage !== "intent" && stage !== "saved" && (
        <div className="mb-4 flex items-center justify-between gap-3 border border-[var(--ink)] bg-[var(--surface)] px-3.5 py-2.5 text-xs text-[var(--ink)]">
          <span>
            <span className="pb-badge pb-badge-mark mr-2">Restored</span>
            Welcome back — we restored your draft from last time. Use “Start over” to discard it.
          </span>
          <button
            type="button"
            className="pb-inline-link shrink-0 bg-transparent border-0 p-0 text-xs"
            onClick={() => setResumed(false)}
          >
            Dismiss
          </button>
        </div>
      )}
      {stage === "intent" && (
        <IntentStep
          brief={session.brief}
          onOpenLibrary={() => openSurface("library")}
          onNext={(patch) => {
            setSession((prev) => {
              const next = {
                ...prev,
                brief: { ...prev.brief, ...patch },
                stage: "document" as Stage,
              };
              persist(next);
              return next;
            });
          }}
        />
      )}

      {stage === "document" && (
        <DocumentStep
          session={session}
          onBack={() => go("intent")}
          onContinue={runElicit}
        />
      )}

      {stage === "eliciting" && (
        <ProcessingStep name={session.brief.name} mode="elicit" />
      )}

      {stage === "elicit" && (
        <ElicitStep
          session={session}
          onBack={() => go("document")}
          onAnswers={onElicitAnswers}
        />
      )}

      {stage === "processing" && (
        <ProcessingStep name={session.brief.name} mode="extract" />
      )}

      {stage === "review" && (
        <ReviewStep
          session={session}
          onChange={update}
          onBack={() => go("elicit")}
          onContinue={() => go("confirm")}
        />
      )}

      {stage === "confirm" && (
        <ConfirmStep
          session={session}
          onChange={update}
          onBack={() => go("review")}
          onSaved={(res) =>
            update({
              stage: "saved",
              saved_id: res.playbook_id,
              family_id: res.family_id,
              saved_version: res.version,
            })}
        />
      )}

      {stage === "saved" && (
        <SavedStep
          id={session.saved_id ?? 0}
          version={session.saved_version}
          record={buildRecord(session)}
          onNewVersion={() => go("review")}
          onAgain={onReset}
          onOpenLibrary={() => openSurface("library")}
        />
      )}

      {stage === "error" && (
        <Card>
          <h2 className="text-xl font-semibold text-rose-800 mb-2">Something went wrong</h2>
          <ErrorBox message={session.error_message ?? "Unknown error"} />
          <div className="mt-6 flex gap-3">
            <GhostButton onClick={() => go("document")}>Back to document</GhostButton>
            <PrimaryButton
              onClick={() => {
                if (!session.document_text) {
                  go("document");
                } else if (session.elicitation) {
                  // Elicitation already ran (so the failure was in extraction);
                  // re-run extraction with the answered brief instead of
                  // discarding the user's elicitation answers.
                  void runExtract(session.brief);
                } else {
                  void runElicit(
                    session.brief.name,
                    session.document_text,
                    session.source_filename,
                  );
                }
              }}
            >
              Retry
            </PrimaryButton>
          </div>
        </Card>
      )}
    </Shell>
  );

  return (
    <>
      <div hidden={surface !== "builder" || counterRecord !== null}>{builder}</div>
      {renderWorkspace()}
      <ModelTranscriptPanel />
    </>
  );
}

const root = document.getElementById("root");
if (!root) throw new Error("Missing application root");
render(<App />, root);
