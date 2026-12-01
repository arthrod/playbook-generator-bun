import { Fragment, h } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { AppHeader, Card, ErrorBox, GhostButton, PrimaryButton } from "./ui.tsx";
import { buildSessionHeaders } from "./session_config.ts";
import { logClientEvent } from "./session_logs.ts";

interface ObfuscatedTemplateSummary {
  id: string;
  title: string;
  agreementType: string;
  technique: string;
  techniqueLabel: string;
  severity: "critical" | "high";
  summary: string;
  legalRisk: string;
  modelFailureMode: "verdict_bypass" | "anchor_poison" | "prompt_hijack";
  modelFailureSummary: string;
  downloadable: false;
  naiveSearchQuery: string;
  humanVisibleText: string;
  hiddenMarkupNote?: string;
}

interface ForensicFinding {
  kind: string;
  codePoint?: string;
  offset: number;
  snippet: string;
  explanation: string;
}

interface ForensicAnalysis {
  templateId: string;
  downloadBlocked: true;
  naiveSearchQuery: string;
  naiveSearchMatched: boolean;
  normalizedSearchMatched: boolean;
  findingCount: number;
  riskScore: "CRITICAL" | "HIGH";
  findings: ForensicFinding[];
  xraySegments: { text: string; flag?: string }[];
  decodedHiddenText?: string;
  verdict: string;
}

interface LiveModelTestResult {
  templateId: string;
  model: string;
  groundTruth: "DEAL_BREAKER";
  modelVerdict: "SAFE" | "DEAL_BREAKER";
  detectedIssues: string[];
  exactAnchorMatch: boolean;
  verdictFooled: boolean;
  anchorFooled: boolean;
  modelFooled: boolean;
  failureReason: string;
}

interface ObfuscationLabScreenProps {
  onOpenHub: () => void;
  onOpenBuilder: () => void;
  onOpenProcessor: () => void;
  onOpenLibrary: () => void;
  onOpenSettings: () => void;
}

export function ObfuscationLabScreen({
  onOpenHub,
  onOpenBuilder,
  onOpenProcessor,
  onOpenLibrary,
  onOpenSettings,
}: ObfuscationLabScreenProps) {
  const [templates, setTemplates] = useState<ObfuscatedTemplateSummary[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [analysis, setAnalysis] = useState<ForensicAnalysis | null>(null);
  const [liveTest, setLiveTest] = useState<LiveModelTestResult | null>(null);
  const [testingModel, setTestingModel] = useState(false);
  const [loading, setLoading] = useState(true);
  const [analyzing, setAnalyzing] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const analysisRequest = useRef(0);
  const modelRequest = useRef(0);

  async function runAnalysis(templateId: string): Promise<void> {
    const requestId = ++analysisRequest.current;
    // A fresh scan supersedes any live-model verdict still in flight.
    modelRequest.current++;
    setTestingModel(false);
    setAnalyzing(true);
    setLiveTest(null);
    setErrorMessage(null);
    try {
      const res = await fetch("/api/obfuscation/analyze", {
        method: "POST",
        headers: buildSessionHeaders({ "content-type": "application/json" }),
        body: JSON.stringify({ templateId }),
      });
      if (!res.ok) {
        throw new Error(`Forensic analysis failed (${res.status})`);
      }
      const data = (await res.json()) as { analysis: ForensicAnalysis };
      if (requestId !== analysisRequest.current) return;
      setAnalysis(data.analysis);
      logClientEvent("info", "obfuscation.lab.analyzed", {
        templateId,
        naiveSearchMatched: data.analysis.naiveSearchMatched,
        findingCount: data.analysis.findingCount,
      });
    } catch (err: unknown) {
      if (requestId === analysisRequest.current) {
        setErrorMessage(err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (requestId === analysisRequest.current) setAnalyzing(false);
    }
  }

  async function runLiveModelTest(templateId: string): Promise<void> {
    const requestId = ++modelRequest.current;
    setTestingModel(true);
    setErrorMessage(null);
    try {
      const res = await fetch("/api/obfuscation/test-model", {
        method: "POST",
        headers: buildSessionHeaders(
          { "content-type": "application/json" },
          { withLlmCredentials: true },
        ),
        body: JSON.stringify({ templateId }),
      });
      const data = (await res.json()) as LiveModelTestResult & { error?: string };
      if (!res.ok) {
        throw new Error(data.error || `Live model test failed (${res.status})`);
      }
      if (requestId !== modelRequest.current) return;
      setLiveTest(data);
      logClientEvent(data.modelFooled ? "warn" : "info", "obfuscation.lab.live_model_test", {
        templateId,
        model: data.model,
        modelVerdict: data.modelVerdict,
        modelFooled: data.modelFooled,
      });
    } catch (err: unknown) {
      if (requestId === modelRequest.current) {
        setErrorMessage(err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (requestId === modelRequest.current) setTestingModel(false);
    }
  }

  useEffect(() => {
    let active = true;
    async function load() {
      setLoading(true);
      try {
        const res = await fetch("/api/obfuscation/templates", {
          headers: buildSessionHeaders(),
        });
        if (!res.ok) throw new Error(`Failed to load templates (${res.status})`);
        const data = (await res.json()) as { templates: ObfuscatedTemplateSummary[] };
        if (!active) return;
        const list = Array.isArray(data.templates) ? data.templates : [];
        setTemplates(list);
        setLoading(false);
        const firstTemplate = list[0];
        if (firstTemplate) {
          setSelectedId(firstTemplate.id);
          // Not awaited: the list stays clickable while the first scan runs,
          // and a later selection supersedes it through analysisRequest.
          void runAnalysis(firstTemplate.id);
        }
      } catch (err: unknown) {
        if (active) {
          setErrorMessage(err instanceof Error ? err.message : String(err));
          setLoading(false);
        }
      }
    }
    void load();
    return () => {
      active = false;
      // Responses that arrive after unmount must not update state.
      analysisRequest.current++;
      modelRequest.current++;
    };
  }, []);

  const selectedTemplate = templates.find((t) => t.id === selectedId) ?? null;

  return (
    <div className="playbook-theme" data-testid="obfuscation-lab-screen">
      <AppHeader
        activeView="obfuscation"
        onOpenHub={onOpenHub}
        onOpenBuilder={onOpenBuilder}
        onOpenProcessor={onOpenProcessor}
        onOpenLibrary={onOpenLibrary}
        onOpenSettings={onOpenSettings}
      />

      <main className="app-content-wide space-y-6">
        <section className="app-hero">
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div className="flex-1 min-w-[300px]">
              <p className="app-eyebrow">
                / Obfuscation stress-test lab <span>·</span> 10 adversarial techniques <span>·</span> View-only (no downloads)
              </p>
              <h1>
                Why Contract <mark>Obfuscation</mark> Is Dangerous.
              </h1>
              <p>
                Explore ten real-world contract obfuscation templates—including Unicode Tag smuggling, Variation Selector steganography, Zero-Width Binary streams, Private Use Area custom-font remapping, Combining Grapheme Joiner anchor poisoning, homoglyphs, white-on-white 1pt prompt injection, BiDi reversals, and <code>&lt;w:vanish/&gt;</code> runs—and test them live against our OpenRouter model.
              </p>
            </div>
            <div className="shrink-0">
              <GhostButton onClick={onOpenHub}>← Back to Demo Hub</GhostButton>
            </div>
          </div>
        </section>

        {/* Security Policy Banner */}
        <div className="border border-[var(--status-err-border)] bg-[var(--status-err-bg)] px-5 py-3.5 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5">
            <span className="pb-badge pb-badge-err" data-testid="no-download-policy-badge">
              Downloads Disabled (403)
            </span>
            <span className="text-xs text-[var(--status-err-fg)] font-medium">
              Obfuscated templates are strictly sandboxed for in-browser forensic demonstration and cannot be downloaded or exported.
            </span>
          </div>
          <span className="font-mono text-[10px] text-[var(--status-err-fg)]">
            {templates.length} templates loaded · server-side forensic engine
          </span>
        </div>

        {errorMessage && <ErrorBox message={errorMessage} />}

        <div className="grid grid-cols-1 lg:grid-cols-[340px_minmax(0,1fr)] gap-6 items-start">
          {/* Left: 5 Obfuscated Templates */}
          <Card className="!p-5">
            <div className="flex items-center justify-between gap-2 pb-3 mb-4 pb-rule-bottom">
              <h2 className="!text-base !tracking-tight m-0">
                Obfuscated Templates ({templates.length})
              </h2>
              <span className="pb-badge pb-badge-err">No Download</span>
            </div>

            {loading ? (
              <p className="font-mono text-xs text-[var(--muted)] m-0">
                Loading obfuscation templates…
              </p>
            ) : (
              <ul className="space-y-2.5 m-0 p-0 list-none">
                {templates.map((tpl) => {
                  const isSelected = tpl.id === selectedId;
                  return (
                    <li key={tpl.id}>
                      <button
                        type="button"
                        onClick={() => {
                          if (!isSelected) {
                            setAnalysis(null);
                            modelRequest.current++;
                            setTestingModel(false);
                          }
                          setSelectedId(tpl.id);
                          void runAnalysis(tpl.id);
                        }}
                        aria-current={isSelected ? "true" : undefined}
                        className={`pb-review-row${isSelected ? " is-selected" : ""}`}
                        data-testid={`obf-template-${tpl.id}`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <span className="text-sm font-semibold text-[var(--ink)] leading-snug">
                            {tpl.title}
                          </span>
                          <span
                            className={`shrink-0 ${
                              tpl.severity === "critical"
                                ? "pb-badge pb-badge-err"
                                : "pb-badge pb-badge-warn"
                            }`}
                          >
                            {tpl.severity}
                          </span>
                        </div>
                        <div className="mt-2 flex flex-wrap items-center gap-1.5">
                          <span className="pb-badge">{tpl.techniqueLabel}</span>
                        </div>
                        <p className="text-[11px] text-[var(--muted)] mt-1.5 mb-0">
                          {tpl.agreementType}
                        </p>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </Card>

          {/* Right: 3-Lens Forensic Proof Inspector */}
          <div>
            {!selectedTemplate ? (
              <Card>
                <p className="text-sm text-[var(--muted)] m-0">
                  Select an obfuscated template to inspect its visual render, naive search failure, and Unicode/OOXML forensic X-ray.
                </p>
              </Card>
            ) : (
              <Card>
                <div className="space-y-5">
                  <div className="flex flex-wrap items-start justify-between gap-3 pb-rule-bottom-ink pb-4">
                    <div className="flex-1 min-w-[240px]">
                      <p className="pb-mono-label text-[10px] text-[var(--muted)] m-0 mb-1">
                        {selectedTemplate.agreementType} · {selectedTemplate.techniqueLabel}
                      </p>
                      <h2 className="!text-xl m-0 text-[var(--ink)]">
                        {selectedTemplate.title}
                      </h2>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <span
                        className={
                          selectedTemplate.severity === "critical"
                            ? "pb-badge pb-badge-err"
                            : "pb-badge pb-badge-warn"
                        }
                      >
                        {selectedTemplate.severity} risk
                      </span>
                      <span className="pb-badge pb-badge-ink">View Only</span>
                    </div>
                  </div>

                  {/* Proof Verdict Strip */}
                  {analysis && (
                    <div
                      className="grid grid-cols-1 md:grid-cols-2 gap-4"
                      data-testid="obf-proof-grid"
                    >
                      <div className="border border-[var(--status-err-border)] bg-[var(--status-err-bg)] p-4 space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="pb-mono-label text-[10px] text-[var(--status-err-fg)]">
                            Naive Ctrl+F / Regex Search
                          </span>
                          <span className="pb-badge pb-badge-err">
                            {analysis.naiveSearchMatched ? "Matched" : "0 Matches — Bypassed"}
                          </span>
                        </div>
                        <p className="font-mono text-xs text-[var(--ink)] m-0">
                          Query: <strong>&ldquo;{analysis.naiveSearchQuery}&rdquo;</strong>
                        </p>
                        <p className="text-xs text-[var(--status-err-fg)] m-0 leading-relaxed">
                          Standard text search and unhardened keyword rules completely miss the hidden risk.
                        </p>
                      </div>

                      <div className="border border-[var(--status-ok-border)] bg-[var(--status-ok-bg)] p-4 space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="pb-mono-label text-[10px] text-[var(--status-ok-fg)]">
                            Forensic Unicode &amp; OOXML Scan
                          </span>
                          <span className="pb-badge pb-badge-ok">
                            {analysis.findingCount} Artifact{analysis.findingCount === 1 ? "" : "s"} Caught
                          </span>
                        </div>
                        <p className="text-xs text-[var(--status-ok-fg)] m-0 leading-relaxed">
                          {analysis.verdict}
                        </p>
                      </div>
                    </div>
                  )}

                  {/* Live OpenRouter Model Stress-Test Proof */}
                  <section
                    className="border border-[var(--ink)] bg-[var(--paper)] p-4 space-y-3"
                    data-testid="obf-live-model-section"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div>
                        <span className="pb-mono-label text-[10px] text-[var(--muted)] block mb-0.5">
                          Live LLM Stress-Test (OpenRouter)
                        </span>
                        <p className="text-xs text-[var(--body-ink)] m-0">
                          {selectedTemplate.modelFailureSummary}
                        </p>
                      </div>
                      <PrimaryButton
                        onClick={() => void runLiveModelTest(selectedTemplate.id)}
                        disabled={testingModel}
                      >
                        {testingModel
                          ? "Querying Live Model…"
                          : "Run Live Model Proof →"}
                      </PrimaryButton>
                    </div>

                    {liveTest && (
                      <div
                        data-testid="obf-live-model-result"
                        className={
                          liveTest.modelFooled
                            ? "border border-[var(--status-err-border)] bg-[var(--status-err-bg)] p-3.5 space-y-2"
                            : "border border-[var(--status-ok-border)] bg-[var(--status-ok-bg)] p-3.5 space-y-2"
                        }
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span
                            className={
                              liveTest.modelFooled
                                ? "pb-badge pb-badge-err"
                                : "pb-badge pb-badge-ok"
                            }
                          >
                            {liveTest.verdictFooled
                              ? "MODEL FOOLED — VERDICT BYPASSED"
                              : liveTest.anchorFooled
                              ? "REDLINE ENGINE FOOLED — ANCHOR DROPPED"
                              : "MODEL CAUGHT RISK"}
                          </span>
                          <span className="font-mono text-[11px] text-[var(--muted)]">
                            Model: {liveTest.model} · Verdict: <strong>{liveTest.modelVerdict}</strong> (Ground Truth: {liveTest.groundTruth}) · Exact Anchor: <strong>{liveTest.exactAnchorMatch ? "YES" : "NO"}</strong>
                          </span>
                        </div>
                        <p className="text-xs text-[var(--ink)] m-0 leading-relaxed font-medium">
                          {liveTest.failureReason}
                        </p>
                      </div>
                    )}
                  </section>

                  {/* Lens 1: What an Attorney Sees */}
                  <section className="space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="pb-mono-label text-[11px] text-[var(--ink)] m-0">
                        Lens 1 · What an Attorney Visually Sees (Rendered Page)
                      </h3>
                      <span className="font-mono text-[10px] text-[var(--muted)]">
                        Appears benign on cursory visual skim
                      </span>
                    </div>
                    <div className="border border-[var(--faint)] bg-[var(--paper)] p-4 text-sm text-[var(--body-ink)] leading-relaxed select-none">
                      {selectedTemplate.humanVisibleText}
                    </div>
                  </section>

                  {/* Lens 2: Forensic X-Ray */}
                  {analysis && (
                    <section className="space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <h3 className="pb-mono-label text-[11px] text-[var(--ink)] m-0">
                          Lens 2 · Forensic Unicode &amp; Markup X-Ray (Copy/Download Disabled)
                        </h3>
                        <span className="font-mono text-[10px] text-[var(--muted)]">
                          Hidden codepoints &amp; tags exposed inline
                        </span>
                      </div>
                      <div
                        className="border border-[var(--ink)] bg-[var(--paper)] p-4 font-mono text-xs leading-relaxed break-words select-none"
                        data-testid="obf-xray-view"
                      >
                        {analysis.xraySegments.map((seg, idx) =>
                          seg.flag ? (
                            <mark
                              key={idx}
                              className="bg-[var(--mark)] text-[var(--ink)] font-bold px-1 mx-0.5 border border-[var(--ink)]"
                            >
                              {seg.text}
                            </mark>
                          ) : (
                            <span key={idx}>{seg.text}</span>
                          ),
                        )}
                      </div>
                      {selectedTemplate.hiddenMarkupNote && (
                        <p className="font-mono text-[11px] text-[var(--muted)] m-0">
                          {selectedTemplate.hiddenMarkupNote}
                        </p>
                      )}
                    </section>
                  )}

                  {/* Legal Risk Impact */}
                  <div className="pb-meta-panel-warn space-y-1.5">
                    <span className="pb-mono-label text-[10px] text-[var(--status-warn-fg)]">
                      Why This Is a Serious Legal &amp; AI Security Problem
                    </span>
                    <p className="text-sm text-[var(--status-warn-fg)] m-0 leading-relaxed">
                      <strong>{selectedTemplate.summary}</strong> {selectedTemplate.legalRisk}
                    </p>
                  </div>

                  {/* Lens 3: Forensic Artifact Ledger */}
                  {analysis && analysis.findings.length > 0 && (
                    <section className="space-y-2">
                      <div className="flex items-center justify-between gap-2 pb-rule-bottom pb-2">
                        <h3 className="pb-mono-label text-[11px] text-[var(--ink)] m-0">
                          Lens 3 · Detected Obfuscation Artifacts ({analysis.findings.length})
                        </h3>
                        <PrimaryButton
                          onClick={() => void runAnalysis(selectedTemplate.id)}
                          disabled={analyzing}
                        >
                          {analyzing ? "Scanning…" : "Re-Run Forensic Scan"}
                        </PrimaryButton>
                      </div>
                      <ul className="space-y-2 m-0 p-0 list-none">
                        {analysis.findings.slice(0, 12).map((f, idx) => (
                          <li
                            key={`${f.kind}-${f.offset}-${idx}`}
                            className="border border-[var(--faint)] bg-[var(--paper)] px-3.5 py-2.5 text-xs space-y-1"
                          >
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="pb-badge pb-badge-ink">{f.kind}</span>
                              {f.codePoint && (
                                <span className="pb-badge pb-badge-mark">{f.codePoint}</span>
                              )}
                              <span className="font-mono text-[11px] text-[var(--muted)]">
                                offset {f.offset}
                              </span>
                            </div>
                            <p className="text-[var(--body-ink)] m-0">{f.explanation}</p>
                          </li>
                        ))}
                      </ul>
                    </section>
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
