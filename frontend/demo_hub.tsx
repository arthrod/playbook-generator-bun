import { Fragment, h } from "preact";
import { useEffect, useState } from "preact/hooks";
import { DEFAULT_REVIEW_MODEL } from "../shared/model_defaults";
import { openModelTranscript } from "./transcript.tsx";
import { AppHeader, Card, GhostButton, PrimaryButton } from "./ui.tsx";
import {
  getSessionId,
  hasByokApiKey,
  loadOpenRouterSettings,
  subscribeSettings,
} from "./session_config.ts";
import {
  downloadSessionLogs,
  getClientLogs,
  logClientEvent,
  subscribeSessionLogs,
} from "./session_logs.ts";

export type DemoFixtureName =
  | "lp-side-letter.docx"
  | "vendor-ai-terms.docx"
  | "small.docx"
  | "counterparty-redlined.docx"
  | "not-legal.docx";

interface DemoHubScreenProps {
  onOpenBuilder: () => void;
  onOpenProcessor: (fixtureName?: DemoFixtureName) => void;
  onOpenCounterDemo: () => void;
  onOpenLibrary: () => void;
  onOpenObfuscation?: () => void;
  onOpenSettings: () => void;
}

interface ServerStatus {
  serverKeyConfigured: boolean;
  defaultModel: string;
}

export function DemoHubScreen({
  onOpenBuilder,
  onOpenProcessor,
  onOpenCounterDemo,
  onOpenLibrary,
  onOpenObfuscation,
  onOpenSettings,
}: DemoHubScreenProps) {
  const [byokActive, setByokActive] = useState(() => hasByokApiKey());
  const [modelOverride, setModelOverride] = useState(
    () => loadOpenRouterSettings().model,
  );
  const [serverStatus, setServerStatus] = useState<ServerStatus | null>(null);
  const [logCount, setLogCount] = useState(() => getClientLogs().length);
  const [downloadingLogs, setDownloadingLogs] = useState(false);

  const sessionId = getSessionId();

  useEffect(() => {
    void fetch("/api/settings/status", {
      headers: { "X-Session-Id": sessionId },
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((data: ServerStatus | null) => {
        if (data) setServerStatus(data);
      })
      .catch(() => {});

    const unsubSettings = subscribeSettings(() => {
      setByokActive(hasByokApiKey());
      setModelOverride(loadOpenRouterSettings().model);
    });
    const unsubLogs = subscribeSessionLogs(() => {
      setLogCount(getClientLogs().length);
    });
    return () => {
      unsubSettings();
      unsubLogs();
    };
  }, []);

  async function handleDownloadLogs(): Promise<void> {
    setDownloadingLogs(true);
    try {
      await downloadSessionLogs();
    } finally {
      setDownloadingLogs(false);
    }
  }

  return (
    <div className="playbook-theme" data-testid="demo-hub-screen">
      <AppHeader
        activeView="hub"
        onOpenHub={() => {}}
        onOpenBuilder={onOpenBuilder}
        onOpenProcessor={() => onOpenProcessor()}
        onOpenLibrary={onOpenLibrary}
        onOpenObfuscation={onOpenObfuscation}
        onOpenSettings={onOpenSettings}
      />

      <main className="app-content-wide space-y-6">
        <section className="app-hero">
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div className="flex-1 min-w-[300px]">
              <h1>
                Contracts Playbook &amp; <mark>Redline Suite</mark>.
              </h1>
              <p>
                Draft negotiating positions, compare a counterparty clause with your playbook, or inspect the source evidence behind a model’s recommendation.
              </p>
            </div>

          </div>
        </section>

        {/* Live Inference & Session Status Bar */}
        <details className="py-2"><summary className="cursor-pointer">Model settings and session logs</summary>
        <div className="border border-[var(--ink)] bg-[var(--surface)] px-5 py-3.5 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5">
            <span className="pb-mono-label text-[10px] text-[var(--muted)]">
              Inference:
            </span>
            {byokActive ? (
              <span className="pb-badge pb-badge-ok">OpenRouter BYOK Key Active</span>
            ) : serverStatus?.serverKeyConfigured ? (
              <span className="pb-badge pb-badge-mark">Server Default Key</span>
            ) : (
              <span className="pb-badge pb-badge-warn">Configure OpenRouter Key</span>
            )}
            <span className="font-mono text-[11px] text-[var(--muted)]">
              Model: <strong className="text-[var(--ink)]">{modelOverride || serverStatus?.defaultModel || DEFAULT_REVIEW_MODEL}</strong>
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <span className="font-mono text-[11px] text-[var(--muted)]">
              Session <strong className="text-[var(--ink)]">{sessionId.slice(0, 8)}</strong> · {logCount} client events
            </span>
            <button
              type="button"
              onClick={onOpenSettings}
              className="pb-mono-label text-[11px] pb-inline-link bg-transparent border-0 p-0"
            >
              Configure Key →
            </button>
          </div>
        </div>

            <div className="flex max-w-full flex-wrap items-center gap-2">
              <GhostButton onClick={onOpenSettings}>
                {byokActive ? "Settings · BYOK Active" : "Settings · Add OpenRouter Key"}
              </GhostButton>
              <GhostButton
                onClick={() => void handleDownloadLogs()}
                disabled={downloadingLogs}
              >
                {downloadingLogs ? "Exporting…" : "Download Session Logs"}
              </GhostButton>
              <GhostButton onClick={() => openModelTranscript()}>Open model transcript</GhostButton>
            </div>
        </details>

        {/* 4 Complete Interactive Demonstrations */}
        <section aria-label="Interactive demonstrations" className="space-y-3">
          <div className="flex flex-wrap items-baseline justify-between gap-2 pb-rule-bottom pb-2">
            <h2 className="pb-mono-label text-[11px] text-[var(--ink)] m-0">
              Choose a workflow
            </h2>
            <span className="font-mono text-[11px] text-[var(--muted)]">
              All demos share this browser session&apos;s model transcript and OpenRouter key
            </span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
            <Card className="flex flex-col justify-between gap-5">
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="pb-badge pb-badge-ink">Demo 01</span>
                  <span className="pb-badge">5-Step Guided Flow</span>
                </div>
                <h3 className="text-xl font-bold tracking-tight m-0 text-[var(--ink)]">
                  Playbook Builder (Agreement → Positions)
                </h3>
                <p className="text-sm text-[var(--body-ink)] leading-relaxed m-0">
                  Paste or upload any agreement (NDA, SaaS, loan, lease, employment, M&amp;A). The AI elicits your side and context, drafts ACC-style preferred, fallback, and avoid positions with grounded quotes, and requires human confirmation before saving.
                </p>
                <div className="flex flex-wrap gap-1.5 pt-1">
                  <span className="pb-badge">Optional PII Redaction</span>
                  <span className="pb-badge">Quote Verification</span>
                  <span className="pb-badge">Markdown &amp; DOCX Export</span>
                </div>
              </div>
              <div className="pt-4 pb-rule-top">
                <PrimaryButton
                  onClick={() => {
                    logClientEvent("info", "demo_hub.launch", { demo: "builder" });
                    onOpenBuilder();
                  }}
                >
                  Launch Playbook Builder →
                </PrimaryButton>
              </div>
            </Card>

            <Card className="flex flex-col justify-between gap-5">
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="pb-badge pb-badge-ink">Demo 02</span>
                  <span className="pb-badge pb-badge-mark">13-Way Auto-Detect</span>
                </div>
                <h3 className="text-xl font-bold tracking-tight m-0 text-[var(--ink)]">
                  Process &amp; Redline Agreement
                </h3>
                <p className="text-sm text-[var(--body-ink)] leading-relaxed m-0">
                  Upload a DOCX or PDF. Auto-Detect routes across 10 domain playbooks + universal rules, preserves counterparty redlines in Global Assessment mode, separates internal attorney notes from deliverable DOCX margin comments, and renders inline PDF previews.
                </p>
                <div className="flex flex-wrap gap-1.5 pt-1">
                  <span className="pb-badge">Attorney Skim View</span>
                  <span className="pb-badge">Jubarte WASM Redlines</span>
                  <span className="pb-badge">Inline PDF Preview</span>
                </div>
              </div>
              <div className="pt-4 pb-rule-top">
                <PrimaryButton
                  onClick={() => {
                    logClientEvent("info", "demo_hub.launch", { demo: "processor" });
                    onOpenProcessor();
                  }}
                >
                  Process &amp; Redline Agreement →
                </PrimaryButton>
              </div>
            </Card>

            <Card className="flex flex-col justify-between gap-5">
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="pb-badge pb-badge-ink">Demo 03</span>
                  <span className="pb-badge">Clause Gap Scoring</span>
                </div>
                <h3 className="text-xl font-bold tracking-tight m-0 text-[var(--ink)]">
                  Counterparty Draft Review
                </h3>
                <p className="text-sm text-[var(--body-ink)] leading-relaxed m-0">
                  Compare the other side&apos;s contract draft clause-by-clause against the Sample Mutual NDA playbook. Immediately see which positions are Met, require a Fallback, or trigger a No-Go escalation with grounded draft quotes.
                </p>
                <div className="flex flex-wrap gap-1.5 pt-1">
                  <span className="pb-badge">Met / Fallback / No-Go</span>
                  <span className="pb-badge">Escalation Routing</span>
                  <span className="pb-badge">Browser File Extract</span>
                </div>
              </div>
              <div className="pt-4 pb-rule-top">
                <GhostButton
                  onClick={() => {
                    logClientEvent("info", "demo_hub.launch", { demo: "counterparty_review" });
                    onOpenCounterDemo();
                  }}
                >
                  Launch Counterparty Review →
                </GhostButton>
              </div>
            </Card>

            <Card className="flex flex-col justify-between gap-5">
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="pb-badge pb-badge-ink">Demo 04</span>
                  <span className="pb-badge">SQLite Lineage</span>
                </div>
                <h3 className="text-xl font-bold tracking-tight m-0 text-[var(--ink)]">
                  Playbook Library &amp; Version History
                </h3>
                <p className="text-sm text-[var(--body-ink)] leading-relaxed m-0">
                  Inspect stored playbooks, review clause-level diffs across version families, duplicate any saved playbook into a fresh editable draft, or launch a counterparty comparison directly from a library record.
                </p>
                <div className="flex flex-wrap gap-1.5 pt-1">
                  <span className="pb-badge">Sample NDA Ready</span>
                  <span className="pb-badge">Version Diffs</span>
                  <span className="pb-badge">Admin Token Guard</span>
                </div>
              </div>
              <div className="pt-4 pb-rule-top">
                <GhostButton
                  onClick={() => {
                    logClientEvent("info", "demo_hub.launch", { demo: "library" });
                    onOpenLibrary();
                  }}
                >
                  Open My Playbooks →
                </GhostButton>
              </div>
            </Card>
          </div>

          {onOpenObfuscation && (
            <Card className="flex flex-wrap items-center justify-between gap-5">
              <div className="flex-1 min-w-[280px] space-y-2.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="pb-badge pb-badge-ink">Demo 05</span>
                  <span className="pb-badge pb-badge-err">No Downloads · View-Only</span>
                  <span className="pb-badge pb-badge-mark">10 Adversarial Templates</span>
                </div>
                <h3 className="text-xl font-bold tracking-tight m-0 text-[var(--ink)]">
                  Can you rely on this clause review?
                </h3>
                <p className="text-sm text-[var(--body-ink)] leading-relaxed m-0 max-w-[75ch]">
                  Compare the clause an attorney sees with the text the model receives. Check the model’s verdict and whether its quotation matches the agreement before relying on its review.
                </p>
              </div>
              <div className="shrink-0">
                <PrimaryButton
                  onClick={() => {
                    logClientEvent("info", "demo_hub.launch", { demo: "obfuscation_lab" });
                    onOpenObfuscation();
                  }}
                >
                  Open Obfuscation Lab →
                </PrimaryButton>
              </div>
            </Card>
          )}
        </section>

        {/* 1-Click Sample Fixtures for Instant Cloudflare Demo Testing */}
        <Card>
          <div className="flex flex-wrap items-baseline justify-between gap-2 pb-3 mb-4 pb-rule-bottom">
            <div>
              <p className="pb-mono-label text-[10px] text-[var(--muted)] m-0 mb-1">
                Instant Test Documents
              </p>
              <h2 className="!text-xl m-0">1-Click Sample Pipeline Demos</h2>
            </div>
            <span className="font-mono text-[11px] text-[var(--muted)]">
              Loads bundled DOCX fixtures straight into the Redline Pipeline
            </span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="pb-meta-panel-warn flex flex-col justify-between gap-3">
              <div>
                <div className="flex items-center justify-between gap-2 mb-2">
                  <span className="pb-badge pb-badge-warn">LP Side Letter</span>
                  <span className="font-mono text-[10px] text-[var(--muted)]">lp-side-letter.docx</span>
                </div>
                <p className="text-xs text-[var(--body-ink)] leading-relaxed m-0">
                  An LP side letter asking for an uncapped MFN, a fee rebate, free affiliate transfers, and a UBTI guarantee. Matches <code>pb-fund-side-letter</code>.
                </p>
              </div>
              <GhostButton
                onClick={() => {
                  logClientEvent("info", "demo_hub.sample_fixture", { fixture: "lp-side-letter.docx" });
                  onOpenProcessor("lp-side-letter.docx");
                }}
              >
                Load Side Letter →
              </GhostButton>
            </div>

            <div className="pb-meta-panel-warn flex flex-col justify-between gap-3">
              <div>
                <div className="flex items-center justify-between gap-2 mb-2">
                  <span className="pb-badge pb-badge-warn">AI Vendor Terms</span>
                  <span className="font-mono text-[10px] text-[var(--muted)]">vendor-ai-terms.docx</span>
                </div>
                <p className="text-xs text-[var(--body-ink)] leading-relaxed m-0">
                  Vendor terms that train on customer data, claim the outputs, and keep data indefinitely. Matches <code>pb-vendor-data-ai</code>.
                </p>
              </div>
              <GhostButton
                onClick={() => {
                  logClientEvent("info", "demo_hub.sample_fixture", { fixture: "vendor-ai-terms.docx" });
                  onOpenProcessor("vendor-ai-terms.docx");
                }}
              >
                Load Vendor Terms →
              </GhostButton>
            </div>

            <div className="pb-meta-panel flex flex-col justify-between gap-3">
              <div>
                <div className="flex items-center justify-between gap-2 mb-2">
                  <span className="pb-badge pb-badge-ok">Clean NDA</span>
                  <span className="font-mono text-[10px] text-[var(--muted)]">small.docx</span>
                </div>
                <p className="text-xs text-[var(--body-ink)] leading-relaxed m-0">
                  Standard Mutual NDA. Auto-matches <code>pb-mutual-nda</code>, applies clean redlines, and populates Attorney Skim View.
                </p>
              </div>
              <GhostButton
                onClick={() => {
                  logClientEvent("info", "demo_hub.sample_fixture", { fixture: "small.docx" });
                  onOpenProcessor("small.docx");
                }}
              >
                Load Clean NDA →
              </GhostButton>
            </div>

            <div className="pb-meta-panel-warn flex flex-col justify-between gap-3">
              <div>
                <div className="flex items-center justify-between gap-2 mb-2">
                  <span className="pb-badge pb-badge-warn">Counterparty Turn</span>
                  <span className="font-mono text-[10px] text-[var(--muted)]">counterparty-redlined.docx</span>
                </div>
                <p className="text-xs text-[var(--body-ink)] leading-relaxed m-0">
                  Contains tracked changes &amp; margin comments by Counterparty Counsel. Triggers Global Assessment mode to avoid redline ping-pong.
                </p>
              </div>
              <GhostButton
                onClick={() => {
                  logClientEvent("info", "demo_hub.sample_fixture", {
                    fixture: "counterparty-redlined.docx",
                  });
                  onOpenProcessor("counterparty-redlined.docx");
                }}
              >
                Load Counterparty Draft →
              </GhostButton>
            </div>

            <div className="pb-meta-panel flex flex-col justify-between gap-3">
              <div>
                <div className="flex items-center justify-between gap-2 mb-2">
                  <span className="pb-badge pb-badge-err">Triage Gate</span>
                  <span className="font-mono text-[10px] text-[var(--muted)]">not-legal.docx</span>
                </div>
                <p className="text-xs text-[var(--body-ink)] leading-relaxed m-0">
                  Non-legal chocolate cake recipe. Verifies the 13-way Decision Model rejects non-legal uploads without redlining.
                </p>
              </div>
              <GhostButton
                onClick={() => {
                  logClientEvent("info", "demo_hub.sample_fixture", {
                    fixture: "not-legal.docx",
                  });
                  onOpenProcessor("not-legal.docx");
                }}
              >
                Load Non-Legal Test →
              </GhostButton>
            </div>
          </div>
        </Card>
      </main>
    </div>
  );
}
