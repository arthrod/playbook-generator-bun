import {
  type ComponentChildren,
  Fragment,
  h,
  type TargetedEvent,
  type TargetedKeyboardEvent,
} from "preact";
import { useState } from "preact/hooks";
import { callHelp } from "./session.ts";
import type { PlaybookBrief, Stage } from "../shared/types.ts";

import { downloadSessionLogs } from "./session_logs.ts";
import { openModelTranscript } from "./transcript.tsx";

export type WorkspaceView =
  | "hub"
  | "builder"
  | "processor"
  | "library"
  | "counter"
  | "obfuscation"
  | "settings";

function AppHeader({
  activeView,
  onOpenHub,
  onOpenBuilder,
  onOpenProcessor,
  onOpenLibrary,
  onOpenObfuscation,
  onOpenSettings,
  rightAction,
}: {
  activeView: WorkspaceView;
  onOpenHub?: () => void;
  onOpenBuilder?: () => void;
  onOpenProcessor?: () => void;
  onOpenLibrary?: () => void;
  onOpenObfuscation?: () => void;
  onOpenSettings?: () => void;
  rightAction?: ComponentChildren;
}) {
  return (
    <header className="app-header">
      <div className="app-header-inner">
        {onOpenHub ? (
          <button
            type="button"
            onClick={onOpenHub}
            className="app-brand bg-transparent border-0 p-0 text-left"
          >
            ARTHUR<span>.</span>SOUZA<span>.</span>RODRIGUES <span>/</span> <b>PLAYBOOK</b>
          </button>
        ) : (
          <a className="app-brand" href="https://arthur.law/">
            ARTHUR<span>.</span>SOUZA<span>.</span>RODRIGUES <span>/</span> <b>PLAYBOOK</b>
          </a>
        )}
        <nav className="app-nav" aria-label="Workspace navigation">
          {onOpenHub && (
            <button
              type="button"
              onClick={onOpenHub}
              className={`app-nav-link${activeView === "hub" ? " is-active" : ""}`}
              aria-current={activeView === "hub" ? "page" : undefined}
            >
              Demo Hub
            </button>
          )}
          {onOpenBuilder && (
            <button
              type="button"
              onClick={onOpenBuilder}
              className={`app-nav-link${activeView === "builder" ? " is-active" : ""}`}
              aria-current={activeView === "builder" ? "page" : undefined}
            >
              Playbook Builder
            </button>
          )}
          {onOpenProcessor && (
            <button
              type="button"
              onClick={onOpenProcessor}
              className={`app-nav-link${activeView === "processor" ? " is-active" : ""}`}
              aria-current={activeView === "processor" ? "page" : undefined}
            >
              Process &amp; Redline
            </button>
          )}
          {onOpenObfuscation && (
            <button
              type="button"
              onClick={onOpenObfuscation}
              className={`app-nav-link${activeView === "obfuscation" ? " is-active" : ""}`}
              aria-current={activeView === "obfuscation" ? "page" : undefined}
            >
              Obfuscation Lab
            </button>
          )}
          {onOpenLibrary && (
            <button
              type="button"
              onClick={onOpenLibrary}
              className={`app-nav-link${activeView === "library" || activeView === "counter" ? " is-active" : ""}`}
              aria-current={activeView === "library" || activeView === "counter" ? "page" : undefined}
            >
              My Playbooks
            </button>
          )}
          {onOpenSettings && (
            <button
              type="button"
              onClick={onOpenSettings}
              className={`app-nav-link${activeView === "settings" ? " is-active" : ""}`}
              aria-current={activeView === "settings" ? "page" : undefined}
            >
              Settings
            </button>
          )}
          <button
            type="button"
            onClick={() => openModelTranscript()}
            className="app-reset"
            data-testid="header-open-transcript"
          >
            Model Transcript
          </button>
          <button
            type="button"
            onClick={() => void downloadSessionLogs()}
            className="app-reset"
            title="Download diagnostic logs exclusively for this browser session"
            data-testid="header-download-logs"
          >
            Download Logs
          </button>
          {rightAction}
        </nav>
      </div>
    </header>
  );
}

function Shell({
  stage,
  children,
  onReset,
  onOpenHub,
  onOpenProcessor,
  onOpenLibrary,
  onOpenObfuscation,
  onOpenSettings,
}: {
  stage: Stage;
  children: ComponentChildren;
  onReset: () => void;
  onOpenHub?: () => void;
  onOpenProcessor?: () => void;
  onOpenLibrary?: () => void;
  onOpenObfuscation?: () => void;
  onOpenSettings?: () => void;
}) {
  const steps: { id: Stage; label: string }[] = [
    { id: "intent", label: "1. Intent" },
    { id: "document", label: "2. Document" },
    { id: "elicit", label: "3. AI context" },
    { id: "review", label: "4. Positions" },
    { id: "confirm", label: "5. Confirm" },
  ];
  const order: Stage[] = [
    "intent",
    "document",
    "eliciting",
    "elicit",
    "processing",
    "review",
    "confirm",
    "saved",
  ];
  const idx = order.indexOf(
    stage === "error" ? "document" : stage === "eliciting" ? "elicit" : stage,
  );

  return (
    <div className="playbook-theme">
      <AppHeader
        activeView="builder"
        onOpenHub={onOpenHub}
        onOpenBuilder={() => {}}
        onOpenProcessor={onOpenProcessor}
        onOpenLibrary={onOpenLibrary}
        onOpenObfuscation={onOpenObfuscation}
        onOpenSettings={onOpenSettings}
        rightAction={
          stage !== "intent" && stage !== "saved" ? (
            <button type="button" onClick={onReset} className="app-reset">
              Start over
            </button>
          ) : null
        }
      />
      <main className="app-content">
        <section className="app-hero">
          <p className="app-eyebrow">
            / Contracts playbook <span>·</span> Agreement → positions <span>·</span> Human confirms before save
          </p>
          <h1>
            Paste any agreement. Leave with <mark>positions you can defend</mark>.
          </h1>
          <p>
            The AI first elicits your side and context — with alternatives you can customize — then drafts preferred, fallback and avoid positions per clause. Nothing is saved until you confirm.
          </p>
        </section>
        {stage !== "saved" && stage !== "error" && (
          <nav className="app-progress" aria-label="Progress">
            {steps.map((s, i) => {
              const sIdx = order.indexOf(s.id);
              const active =
                s.id === stage ||
                ((stage === "processing" || stage === "eliciting") && s.id === "elicit");
              const done = sIdx < idx;
              return (
                <span
                  key={s.id}
                  className={active ? "is-active" : done ? "is-done" : ""}
                  aria-current={active ? "step" : undefined}
                  aria-label={s.label}
                >
                  <b>{String(i + 1).padStart(2, "0")}</b>
                  <span>{s.label.replace(/^\d\. /, "")}</span>
                </span>
              );
            })}
          </nav>
        )}
        {children}
      </main>
    </div>
  );
}

function Card({
  children,
  className = "",
}: {
  children: ComponentChildren;
  className?: string;
}) {
  return <div className={`demo-card ${className}`}>{children}</div>;
}

function PrimaryButton({
  children,
  onClick,
  disabled,
  type = "button",
}: {
  children: ComponentChildren;
  onClick?: () => void;
  disabled?: boolean;
  type?: "button" | "submit";
}) {
  return (
    <button
      type={type}
      onClick={onClick}
      disabled={disabled}
      className="demo-button demo-button-primary"
    >
      {children}
    </button>
  );
}

function GhostButton({
  children,
  onClick,
  disabled,
  type = "button",
}: {
  children: ComponentChildren;
  onClick?: () => void;
  disabled?: boolean;
  type?: "button" | "submit";
}) {
  return (
    <button
      type={type}
      onClick={onClick}
      disabled={disabled}
      className="demo-button"
    >
      {children}
    </button>
  );
}

function ErrorBox({ message }: { message: string }) {
  return (
    <div
      role="alert"
      className="mt-4 border border-[var(--status-err-border)] bg-[var(--status-err-bg)] text-[var(--status-err-fg)] text-sm px-3.5 py-2.5"
    >
      {message}
    </div>
  );
}

function HelpInline({ brief }: { brief: Partial<PlaybookBrief> }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [ans, setAns] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function ask() {
    if (!q.trim()) return;
    setBusy(true);
    setAns(null);
    try {
      setAns(await callHelp(brief, q.trim()));
    } catch (e: unknown) {
      setAns(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mt-6 pb-rule-top pt-4">
      <button
        type="button"
        className="text-xs text-[var(--muted)] hover:text-[var(--ink)] underline"
        onClick={() => setOpen((v) => !v)}
      >
        {open ? "Hide help" : "Stuck? Ask what this means"}
      </button>
      {open && (
        <div className="mt-3 space-y-2">
          <input
            className="w-full border border-[var(--ink)] bg-[var(--surface)] px-3 py-2 text-sm"
            placeholder='e.g. "What is a fallback position?"'
            value={q}
            onInput={(e: TargetedEvent<HTMLInputElement, Event>) => setQ(e.currentTarget.value)}
            onKeyDown={(e: TargetedKeyboardEvent<HTMLInputElement>) => {
              if (e.key === "Enter") {
                e.preventDefault();
                ask();
              }
            }}
          />
          <PrimaryButton onClick={ask} disabled={busy || !q.trim()}>
            {busy ? "Thinking…" : "Explain"}
          </PrimaryButton>
          {ans && (
            <p className="text-sm text-[var(--body-ink)] bg-[var(--paper)] border border-[var(--faint)] p-3 leading-relaxed">
              {ans}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

function Chip({
  children,
  active,
  onClick,
}: {
  children: ComponentChildren;
  active?: boolean;
  onClick?: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={
        "demo-chip text-xs px-3 py-1.5 border transition " +
        (active
          ? "bg-[var(--ink)] text-[var(--paper)] border-[var(--ink)]"
          : "bg-[var(--surface)] text-[var(--ink)] border-[var(--ink)] hover:bg-[var(--mark)]")
      }
    >
      {children}
    </button>
  );
}

/** Dark site footer shown across the whole demo. Mirrors astro-arthur's SiteFooter. */
function SiteFooter() {
  const social = [
    { label: "HF", href: "https://huggingface.co/arthrod" },
    { label: "LI", href: "https://www.linkedin.com/in/arthrod" },
    { label: "GH", href: "https://github.com/arthrod" },
  ];
  return (
    <footer className="site-footer">
      <div className="site-footer-wrap">
        <div className="site-footer-top">
          <span className="site-footer-credit">© MMXXVI Arthur Souza Rodrigues · New York · São Paulo</span>
          <div className="site-footer-social" aria-label="Elsewhere">
            {social.map((s) => (
              <a key={s.label} href={s.href} target="_blank" rel="noopener noreferrer" aria-label={s.label}>{s.label}</a>
            ))}
          </div>
        </div>
        <p className="site-footer-disclaimer">
          <strong>Attorney advertising.</strong> This website is for general informational purposes and does not create an attorney-client relationship. Legal services are provided only after conflict checks, engagement terms, and jurisdictional scope are confirmed. Prior results do not guarantee a similar outcome.
        </p>
      </div>
    </footer>
  );
}

export { AppHeader, Card, Chip, ErrorBox, GhostButton, HelpInline, PrimaryButton, Shell, SiteFooter };
