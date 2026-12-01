import { Fragment, h } from "preact";
import { useEffect, useState } from "preact/hooks";
import { openModelTranscript } from "./transcript.tsx";
import { AppHeader, Card, GhostButton, PrimaryButton } from "./ui.tsx";
import {
  getSessionId,
  hasByokApiKey,
  loadOpenRouterSettings,
  subscribeSettings,
} from "./session_config.ts";
import { logClientEvent } from "./session_logs.ts";

export type DemoFixtureName =
  | "lp-side-letter.docx"
  | "vendor-ai-terms.docx"
  | "small.docx"
  | "counterparty-redlined.docx"
  | "not-legal.docx";

interface SampleDocument {
  file: DemoFixtureName;
  label: string;
  badge: "ok" | "warn" | "err";
  description: string;
  action: string;
}

/** Bundled documents the Redline Pipeline can load in one click. */
export const SAMPLE_DOCUMENTS: readonly SampleDocument[] = [
  {
    file: "lp-side-letter.docx",
    label: "LP Side Letter",
    badge: "warn",
    description:
      "An LP's side letter asking for an uncapped MFN, a fee rebate charged to fund expenses, free affiliate transfers, discretionary excuse and a UBTI guarantee. Matches the Private Fund LP Side Letter playbook.",
    action: "Review Side Letter",
  },
  {
    file: "vendor-ai-terms.docx",
    label: "AI Vendor Terms",
    badge: "warn",
    description:
      "An AI document tool's terms that train on customer data, claim the outputs, keep data indefinitely and cap liability at 12 months' fees. Matches the Vendor Data Rights and AI Training playbook.",
    action: "Review Vendor Terms",
  },
  {
    file: "small.docx",
    label: "Clean NDA",
    badge: "ok",
    description: "A standard mutual NDA. Matches the Mutual NDA playbook and produces clean redlines.",
    action: "Review NDA",
  },
  {
    file: "counterparty-redlined.docx",
    label: "Counterparty Turn",
    badge: "warn",
    description:
      "Carries the other side's tracked changes and margin comments, so the review answers them instead of redlining over them.",
    action: "Review Counterparty Draft",
  },
  {
    file: "not-legal.docx",
    label: "Triage Gate",
    badge: "err",
    description: "A cake recipe. Shows the classifier refusing a non-legal upload without redlining it.",
    action: "Run Triage Test",
  },
];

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
  const [serverStatus, setServerStatus] = useState<
    { state: "loading" } | { state: "failed" } | { state: "ready"; data: ServerStatus }
  >({ state: "loading" });

  const sessionId = getSessionId();

  useEffect(() => {
    const controller = new AbortController();
    async function loadStatus() {
      try {
        const res = await fetch("/api/settings/status", {
          headers: { "X-Session-Id": sessionId },
          signal: controller.signal,
        });
        if (!res.ok) {
          if (!controller.signal.aborted) setServerStatus({ state: "failed" });
          return;
        }
        const data = (await res.json()) as ServerStatus;
        if (!controller.signal.aborted) setServerStatus({ state: "ready", data });
      } catch {
        if (!controller.signal.aborted) setServerStatus({ state: "failed" });
      }
    }
    void loadStatus();

    const unsubSettings = subscribeSettings(() => {
      setByokActive(hasByokApiKey());
      setModelOverride(loadOpenRouterSettings().model);
    });
    return () => {
      controller.abort();
      unsubSettings();
    };
  }, []);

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

      <main className="app-content-wide pb-hub">
        <section className="app-hero pb-hub-hero">
          <h1>
            Contracts Playbook &amp; <mark>Redline Suite</mark>.
          </h1>
          <p className="pb-hub-lede">
            Turn an agreement into negotiating positions, then redline incoming drafts against them. Internal
            notes stay out of the counterparty&apos;s DOCX, and every prompt sent to the model and every reply is
            shown word for word.
          </p>
          <div className="pb-hub-actions">
            <PrimaryButton
              onClick={() => {
                logClientEvent("info", "demo_hub.sample_fixture", { fixture: "lp-side-letter.docx" });
                onOpenProcessor("lp-side-letter.docx");
              }}
            >
              Review an LP side letter →
            </PrimaryButton>
            <GhostButton onClick={() => openModelTranscript()}>Open model transcript</GhostButton>
          </div>
          <p className="pb-hub-status" data-testid="hub-inference-status">
            {serverStatus.state === "loading" ? (
              <span className="pb-badge">Checking server key…</span>
            ) : serverStatus.state === "failed" ? (
              <span className="pb-badge pb-badge-warn">Server status unavailable</span>
            ) : byokActive ? (
              <span className="pb-badge pb-badge-ok">OpenRouter BYOK Key Active</span>
            ) : serverStatus.data.serverKeyConfigured ? (
              <span className="pb-badge pb-badge-mark">Server Default Key</span>
            ) : (
              <span className="pb-badge pb-badge-warn">Configure OpenRouter Key</span>
            )}
            <span>
              Model <strong>{modelOverride || (serverStatus.state === "ready" && serverStatus.data.defaultModel) || "openrouter/free"}</strong>
            </span>
            <button type="button" onClick={onOpenSettings} className="pb-inline-link">
              {byokActive ? "Change key" : "Use your own key"}
            </button>
          </p>
        </section>

        <section aria-labelledby="hub-samples" className="pb-hub-section">
          <div className="pb-hub-section-head">
            <h2 id="hub-samples">Start with a document</h2>
            <p>Each sample loads into Process &amp; Redline, is matched to a playbook and reviewed clause by clause.</p>
          </div>
          <div className="pb-hub-samples">
            {SAMPLE_DOCUMENTS.map((sample) => (
              <div key={sample.file} className="pb-hub-sample">
                <div className="pb-hub-sample-head">
                  <span className={`pb-badge pb-badge-${sample.badge}`}>{sample.label}</span>
                </div>
                <p>{sample.description}</p>
                <GhostButton
                  onClick={() => {
                    logClientEvent("info", "demo_hub.sample_fixture", { fixture: sample.file });
                    onOpenProcessor(sample.file);
                  }}
                >
                  {sample.action} →
                </GhostButton>
              </div>
            ))}
          </div>
        </section>

        <section aria-labelledby="hub-workflows" className="pb-hub-section">
          <div className="pb-hub-section-head">
            <h2 id="hub-workflows">Interactive Demonstrations ({onOpenObfuscation ? 5 : 4} Workflows)</h2>
            <p>All of them share this browser session&apos;s model transcript and OpenRouter key.</p>
          </div>
          <div className="pb-hub-workflows">
            <Card className="pb-hub-workflow">
              <h3>Playbook Builder</h3>
              <p>
                Paste or upload an agreement. The model asks which side you are on, drafts preferred, fallback and
                avoid positions grounded in quotes from the document, and nothing is saved until you confirm.
              </p>
              <PrimaryButton
                onClick={() => {
                  logClientEvent("info", "demo_hub.launch", { demo: "builder" });
                  onOpenBuilder();
                }}
              >
                Launch Playbook Builder →
              </PrimaryButton>
            </Card>
            <Card className="pb-hub-workflow">
              <h3>Process &amp; Redline</h3>
              <p>
                Upload a DOCX or PDF. It is matched to one of 12 playbooks (or universal rules), reviewed clause by
                clause and returned as a redlined DOCX, with counterparty changes preserved and internal notes kept
                out of the margin comments.
              </p>
              <PrimaryButton
                onClick={() => {
                  logClientEvent("info", "demo_hub.launch", { demo: "processor" });
                  onOpenProcessor();
                }}
              >
                Process &amp; Redline Agreement →
              </PrimaryButton>
            </Card>
            <Card className="pb-hub-workflow">
              <h3>Counterparty Draft Review</h3>
              <p>
                Compare the other side&apos;s draft against the sample NDA playbook and see, clause by clause, which
                positions are met, need a fallback, or must be escalated.
              </p>
              <GhostButton
                onClick={() => {
                  logClientEvent("info", "demo_hub.launch", { demo: "counterparty_review" });
                  onOpenCounterDemo();
                }}
              >
                Launch Counterparty Review →
              </GhostButton>
            </Card>
            <Card className="pb-hub-workflow">
              <h3>Playbook Library</h3>
              <p>
                Saved playbooks with version history and clause-level diffs; duplicate one into a new draft or run a
                counterparty comparison from it.
              </p>
              <GhostButton
                onClick={() => {
                  logClientEvent("info", "demo_hub.launch", { demo: "library" });
                  onOpenLibrary();
                }}
              >
                Open My Playbooks →
              </GhostButton>
            </Card>
            {onOpenObfuscation && (
              <Card className="pb-hub-workflow">
                <h3>Obfuscation Stress-Test Lab</h3>
                <p>
                  Ten view-only adversarial clauses (hidden Unicode, homoglyphs, white text, BiDi reversals, hidden
                  Word runs) showing where search, models and exact-anchor redlining get fooled, with a live model
                  test for each.
                </p>
                <GhostButton
                  onClick={() => {
                    logClientEvent("info", "demo_hub.launch", { demo: "obfuscation_lab" });
                    onOpenObfuscation();
                  }}
                >
                  Open Obfuscation Lab →
                </GhostButton>
              </Card>
            )}
          </div>
        </section>

        <p className="pb-hub-footnote">
          Session <code>{sessionId.slice(0, 8)}</code>. Uploads and the model transcript are private to this browser;
          an OpenRouter key you add stays in this tab&apos;s session storage and is sent only with requests that call the
          model.
        </p>
      </main>
    </div>
  );
}
