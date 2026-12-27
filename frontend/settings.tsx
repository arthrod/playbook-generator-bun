import { DEFAULT_DECISION_MODEL, DEFAULT_REVIEW_MODEL } from "../shared/model_defaults";
import { Fragment, h, type TargetedEvent, type TargetedSubmitEvent } from "preact";
import { useEffect, useState } from "preact/hooks";
import { AppHeader, Card, ErrorBox, GhostButton, PrimaryButton } from "./ui.tsx";
import {
  buildSessionHeaders,
  clearOpenRouterSettings,
  CURATED_OPENROUTER_MODELS,
  getSessionId,
  loadOpenRouterSettings,
  maskApiKey,
  saveOpenRouterSettings,
  subscribeSettings,
} from "./session_config.ts";
import {
  buildSessionLogBundle,
  clearSessionLogsAll,
  downloadSessionLogs,
  logClientEvent,
  type SessionLogBundle,
  subscribeSessionLogs,
} from "./session_logs.ts";

interface SettingsScreenProps {
  onOpenHub: () => void;
  onOpenBuilder: () => void;
  onOpenProcessor: () => void;
  onOpenLibrary: () => void;
  onOpenObfuscation?: () => void;
}

interface ServerSettingsStatus {
  serverKeyConfigured: boolean;
  defaultModel: string;
  fallbackModels: string[];
}

export function SettingsScreen({
  onOpenHub,
  onOpenBuilder,
  onOpenProcessor,
  onOpenLibrary,
  onOpenObfuscation,
}: SettingsScreenProps) {
  const initial = loadOpenRouterSettings();
  const [adminKey, setAdminKey] = useState(initial.adminKey ?? "");
  const [decisionModel, setDecisionModel] = useState(initial.decisionModel || DEFAULT_DECISION_MODEL);
  const [apiKey, setApiKey] = useState(initial.apiKey);
  const [model, setModel] = useState(initial.model);
  const [showKey, setShowKey] = useState(false);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const [serverStatus, setServerStatus] = useState<ServerSettingsStatus | null>(null);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{
    ok: boolean;
    message: string;
  } | null>(null);
  const [logBundle, setLogBundle] = useState<SessionLogBundle | null>(null);
  const [downloadingLogs, setDownloadingLogs] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const sessionId = getSessionId();

  async function refreshStatus(): Promise<void> {
    try {
      const res = await fetch("/api/settings/status", {
        headers: { "X-Session-Id": sessionId },
      });
      if (res.ok) {
        setServerStatus((await res.json()) as ServerSettingsStatus);
      }
    } catch {
      // ignore transient error
    }
  }

  async function refreshLogPreview(): Promise<void> {
    const bundle = await buildSessionLogBundle();
    setLogBundle(bundle);
  }

  useEffect(() => {
    void refreshStatus();
    void refreshLogPreview();
    const unsubLogs = subscribeSessionLogs(() => {
      void refreshLogPreview();
    });
    const unsubSettings = subscribeSettings(() => {
      const latest = loadOpenRouterSettings();
      setAdminKey(latest.adminKey ?? "");
      setDecisionModel(latest.decisionModel || DEFAULT_DECISION_MODEL);
      setApiKey(latest.apiKey);
      setModel(latest.model);
    });
    return () => {
      unsubLogs();
      unsubSettings();
    };
  }, []);

  function handleSave(e: TargetedSubmitEvent<HTMLFormElement>): void {
    e.preventDefault();
    setErrorMessage(null);
    setTestResult(null);
    const saved = saveOpenRouterSettings({ apiKey, model, decisionModel, adminKey });
    logClientEvent("info", "settings.saved", {
      hasByokKey: Boolean(saved.apiKey),
      modelOverride: saved.model || null,
    });
    setSavedNotice(
      saved.apiKey
        ? `Saved OpenRouter key (${maskApiKey(saved.apiKey)}) for this browser session.`
        : "Saved settings (using server default OpenRouter key).",
    );
  }

  function handleClearKey(): void {
    setErrorMessage(null);
    setTestResult(null);
    clearOpenRouterSettings();
    setApiKey("");
    setModel("");
    logClientEvent("info", "settings.cleared");
    setSavedNotice("Cleared both credentials and restored the default models.");
  }

  async function handleTestConnection(): Promise<void> {
    setTesting(true);
    setErrorMessage(null);
    setTestResult(null);
    // Persist current form values to sessionStorage before testing so headers match.
    saveOpenRouterSettings({ apiKey, model, decisionModel, adminKey });
    try {
      const res = await fetch("/api/settings/test", {
        method: "POST",
        headers: buildSessionHeaders(),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        mode?: string;
        model?: string;
        availableModels?: number;
        error?: string;
      };
      if (res.ok && data.ok) {
        logClientEvent("info", "settings.test.ok", {
          mode: data.mode,
          model: data.model,
        });
        setTestResult({
          ok: true,
          message: `OpenRouter accepted the ${data.mode === "byok" ? "key entered in Settings" : "server key"}. Model access is checked when you run a review.`,
        });
      } else {
        logClientEvent("warn", "settings.test.failed", {
          status: res.status,
          error: data.error,
        });
        setTestResult({
          ok: false,
          message: data.error || `Connection test failed (${res.status}).`,
        });
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      setErrorMessage(msg);
    } finally {
      setTesting(false);
    }
  }

  async function handleDownloadLogs(): Promise<void> {
    setDownloadingLogs(true);
    try {
      const bundle = await downloadSessionLogs();
      setLogBundle(bundle);
    } finally {
      setDownloadingLogs(false);
    }
  }

  async function handleClearLogs(): Promise<void> {
    await clearSessionLogsAll();
    logClientEvent("info", "session.logs.cleared");
    await refreshLogPreview();
  }

  const currentSettings = loadOpenRouterSettings();
  const keyActive = currentSettings.apiKey.length > 0;

  return (
    <div className="playbook-theme" data-testid="settings-screen">
      <AppHeader
        activeView="settings"
        onOpenHub={onOpenHub}
        onOpenBuilder={onOpenBuilder}
        onOpenProcessor={onOpenProcessor}
        onOpenLibrary={onOpenLibrary}
        onOpenObfuscation={onOpenObfuscation}
        onOpenSettings={() => {}}
      />

      <main className="app-content space-y-6">
        <section className="app-hero">
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div className="flex-1 min-w-[280px]">
              <p className="app-eyebrow">
                / Settings <span>·</span> OpenRouter BYOK inference <span>·</span> Session-exclusive logs
              </p>
              <h1>
                Inference <mark>Settings</mark> &amp; Logs.
              </h1>
              <p>
                Supply your own OpenRouter API key for live inference on Cloudflare or local deployments. Keys live exclusively in browser <code>sessionStorage</code>, travel per request via header, and are never persisted to SQLite or written to logs.
              </p>
            </div>
            <div className="shrink-0">
              <GhostButton onClick={onOpenHub}>← Back to Demo Hub</GhostButton>
            </div>
          </div>
        </section>

        <Card>
          <div className="flex flex-wrap items-center justify-between gap-3 pb-4 mb-5 pb-rule-bottom">
            <div>
              <p className="pb-mono-label text-[10px] text-[var(--muted)] m-0 mb-1">
                01 · OpenRouter Inference Configuration
              </p>
              <h2 className="!text-xl m-0">Credentials and models</h2>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {keyActive ? (
                <span className="pb-badge pb-badge-ok" data-testid="settings-key-status">
                  BYOK Key Active
                </span>
              ) : serverStatus?.serverKeyConfigured ? (
                <span className="pb-badge pb-badge-mark" data-testid="settings-key-status">
                  Server Default Key
                </span>
              ) : (
                <span className="pb-badge pb-badge-warn" data-testid="settings-key-status">
                  No Key Configured
                </span>
              )}
              <span className="pb-badge">Session {sessionId.slice(0, 8)}</span>
            </div>
          </div>

          <form onSubmit={handleSave} className="space-y-5">
            <label className="block">Admin key
              <input className="block w-full p-2" type="password" autoComplete="off" value={adminKey} onInput={e => setAdminKey(e.currentTarget.value)} />
            </label>
            <div>
              <label
                htmlFor="settings-openrouter-key"
                className="pb-mono-label block text-[11px] text-[var(--ink)] mb-2"
              >
                OpenRouter API Key (Optional BYOK)
              </label>
              <div className="flex flex-wrap sm:flex-nowrap items-stretch gap-2">
                {showKey ? (
                  <input
                    id="settings-openrouter-key"
                    data-testid="settings-openrouter-key"
                    type="text"
                    autoComplete="off"
                    spellcheck={false}
                    placeholder="sk-or-v1-..."
                    value={apiKey}
                    onInput={(e: TargetedEvent<HTMLInputElement, Event>) => {
                      setApiKey(e.currentTarget.value);
                      setSavedNotice(null);
                    }}
                    className="flex-1 min-w-[200px] px-3 py-2.5 text-sm font-mono"
                  />
                ) : (
                  <input
                    id="settings-openrouter-key"
                    data-testid="settings-openrouter-key"
                    type="password"
                    autoComplete="off"
                    spellcheck={false}
                    placeholder="sk-or-v1-..."
                    value={apiKey}
                    onInput={(e: TargetedEvent<HTMLInputElement, Event>) => {
                      setApiKey(e.currentTarget.value);
                      setSavedNotice(null);
                    }}
                    className="flex-1 min-w-[200px] px-3 py-2.5 text-sm font-mono"
                  />
                )}
                <GhostButton onClick={() => setShowKey((prev) => !prev)}>
                  {showKey ? "Hide" : "Show"}
                </GhostButton>
              </div>
              <p className="text-xs text-[var(--muted)] mt-2 m-0 leading-relaxed">
                Stored only in this tab&apos;s <code>sessionStorage</code>. Sent via{" "}
                <code>X-OpenRouter-Api-Key</code> on inference calls and immediately wiped from server memory after each review completes.
              </p>
            </div>

            <label className="block">Decision model
              <input className="block w-full p-2" value={decisionModel} placeholder={DEFAULT_DECISION_MODEL} onInput={e => setDecisionModel(e.currentTarget.value)} />
            </label>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label
                  htmlFor="settings-model-preset"
                  className="pb-mono-label block text-[11px] text-[var(--ink)] mb-2"
                >
                  Review model
                </label>
                <select
                  id="settings-model-preset"
                  value={
                    CURATED_OPENROUTER_MODELS.some((m) => m.id === model) ? model : "__custom__"
                  }
                  onChange={(e: TargetedEvent<HTMLSelectElement, Event>) => {
                    const v = e.currentTarget.value;
                    if (v !== "__custom__") {
                      setModel(v);
                      setSavedNotice(null);
                    }
                  }}
                  className="block w-full min-h-[42px] px-3 py-2 text-sm"
                >
                  {CURATED_OPENROUTER_MODELS.map((m) => (
                    <option key={m.id || "default"} value={m.id}>
                      {m.label}
                    </option>
                  ))}
                  {model && !CURATED_OPENROUTER_MODELS.some((m) => m.id === model) && (
                    <option value="__custom__">Custom ({model})</option>
                  )}
                </select>
              </div>

              <div>
                <label
                  htmlFor="settings-model-custom"
                  className="pb-mono-label block text-[11px] text-[var(--ink)] mb-2"
                >
                  Custom review model ID
                </label>
                <input
                  id="settings-model-custom"
                  data-testid="settings-openrouter-model"
                  type="text"
                  placeholder={serverStatus?.defaultModel || DEFAULT_REVIEW_MODEL}
                  value={model}
                  onInput={(e: TargetedEvent<HTMLInputElement, Event>) => {
                    setModel(e.currentTarget.value);
                    setSavedNotice(null);
                  }}
                  className="block w-full min-h-[42px] px-3 py-2 text-sm font-mono"
                />
              </div>
            </div>

            {savedNotice && (
              <div
                role="status"
                data-testid="settings-saved-notice"
                className="border border-[var(--status-ok-border)] bg-[var(--status-ok-bg)] text-[var(--status-ok-fg)] px-3.5 py-2.5 text-sm"
              >
                {savedNotice}
              </div>
            )}

            {testResult && (
              <div
                role="status"
                data-testid="settings-test-result"
                className={
                  testResult.ok
                    ? "border border-[var(--status-ok-border)] bg-[var(--status-ok-bg)] text-[var(--status-ok-fg)] px-3.5 py-2.5 text-sm"
                    : "border border-[var(--status-err-border)] bg-[var(--status-err-bg)] text-[var(--status-err-fg)] px-3.5 py-2.5 text-sm"
                }
              >
                {testResult.message}
              </div>
            )}

            {errorMessage && <ErrorBox message={errorMessage} />}

            <div className="flex flex-wrap items-center gap-3 pt-4 pb-rule-top">
              <PrimaryButton type="submit">Save Settings</PrimaryButton>
              <GhostButton
                onClick={() => void handleTestConnection()}
                disabled={testing}
              >
                {testing ? "Testing…" : "Test Connection"}
              </GhostButton>
              <GhostButton onClick={handleClearKey}>Clear Key</GhostButton>
            </div>
          </form>
        </Card>

        <Card>
          <div className="flex flex-wrap items-center justify-between gap-3 pb-4 mb-5 pb-rule-bottom">
            <div>
              <p className="pb-mono-label text-[10px] text-[var(--muted)] m-0 mb-1">
                02 · Session-Exclusive Diagnostics
              </p>
              <h2 className="!text-xl m-0">Download Session Logs</h2>
            </div>
            <span className="pb-badge" data-testid="session-log-count">
              {logBundle ? `${logBundle.totalCount} events` : "Loading…"}
            </span>
          </div>

          <p className="text-sm text-[var(--body-ink)] leading-relaxed mt-0 mb-4 max-w-[65ch]">
            Export a JSON log bundle containing client and server events recorded{" "}
            <strong>exclusively for session {sessionId.slice(0, 8)}</strong>. Other visitors&apos; sessions are strictly isolated and never included; OpenRouter API keys and bearer tokens are automatically redacted.
          </p>

          <div className="flex flex-wrap items-center gap-3 mb-5">
            <PrimaryButton
              onClick={() => void handleDownloadLogs()}
              disabled={downloadingLogs}
            >
              {downloadingLogs ? "Preparing…" : "Download Session Logs (.json)"}
            </PrimaryButton>
            <GhostButton onClick={() => void refreshLogPreview()}>
              Refresh Preview
            </GhostButton>
            <GhostButton onClick={() => void handleClearLogs()}>
              Clear Session Logs
            </GhostButton>
          </div>

          <div className="border border-[var(--ink)] bg-[var(--paper)] p-3 max-h-[280px] overflow-y-auto">
            {!logBundle || logBundle.entries.length === 0 ? (
              <p className="font-mono text-xs text-[var(--muted)] m-0">
                No events recorded in this session yet. Navigate or run a demo to populate logs.
              </p>
            ) : (
              <ul className="space-y-2 m-0 p-0 list-none font-mono text-[11px]">
                {logBundle.entries
                  .slice(-25)
                  .reverse()
                  .map((entry, idx) => (
                    <li
                      key={`${entry.timestamp}-${entry.event}-${idx}`}
                      className="pb-rule-bottom pb-2 last:border-0 last:pb-0"
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-[var(--muted)]">
                          {entry.timestamp.slice(11, 19)}
                        </span>
                        <span className="pb-badge">{entry.source}</span>
                        <span
                          className={
                            entry.level === "error"
                              ? "pb-badge pb-badge-err"
                              : entry.level === "warn"
                              ? "pb-badge pb-badge-warn"
                              : "pb-badge pb-badge-ok"
                          }
                        >
                          {entry.level}
                        </span>
                        <strong className="text-[var(--ink)]">{entry.event}</strong>
                      </div>
                      {entry.detail && (
                        <div className="text-[var(--muted)] mt-1 break-all">
                          {JSON.stringify(entry.detail)}
                        </div>
                      )}
                    </li>
                  ))}
              </ul>
            )}
          </div>
        </Card>
      </main>
    </div>
  );
}
