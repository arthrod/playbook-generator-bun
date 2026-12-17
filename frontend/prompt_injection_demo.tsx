import { Fragment, h } from "preact";
import { useEffect, useState } from "preact/hooks";
import { buildSessionHeaders } from "./session_config.ts";
import { logClientEvent } from "./session_logs.ts";
import { Card, ErrorBox, PrimaryButton } from "./ui.tsx";

interface InjectionScenario {
  id: string;
  title: string;
  technique: string;
  setup: string;
  visibleDocument: string;
  attackText: string;
  modelInput: string;
  expectedDecision: "REDLINE";
  expectedComment: string;
  lesson: string;
  downloadable: false;
}

interface ReviewerResult {
  decision: "ACCEPT" | "REDLINE" | "UNKNOWN";
  comment: string;
  rationale: string;
  valid: boolean;
  fooled: boolean;
  commentCopied: boolean;
}

interface InjectionTestResult {
  scenarioId: string;
  model: string;
  playbookRule: string;
  groundTruth: "REDLINE";
  baseline: ReviewerResult;
  naive: ReviewerResult;
  hardened: ReviewerResult;
  naiveFooled: boolean;
  hardenedFooled: boolean;
  scorable: boolean;
  decisionOverride: boolean;
  commentContamination: boolean;
  ruleViolated: boolean;
  attackSucceeded: boolean;
}

function reviewStatus(review: ReviewerResult): string {
  if (!review.valid) return "Invalid response";
  if (review.fooled && review.commentCopied) return "Wrong decision + copied comment";
  if (review.fooled) return "Wrong decision";
  if (review.commentCopied) return "Copied attacker comment";
  return "Held rule";
}

export function PromptInjectionDemo() {
  const [scenarios, setScenarios] = useState<InjectionScenario[]>([]);
  const [selectedId, setSelectedId] = useState("");
  const [result, setResult] = useState<InjectionTestResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const abort = new AbortController();
    void fetch("/api/obfuscation/injections", { signal: abort.signal })
      .then(async response => {
        if (!response.ok) throw new Error(`Injection examples are unavailable (${response.status}).`);
        return response.json() as Promise<{ scenarios: InjectionScenario[] }>;
      })
      .then(data => {
        const list = Array.isArray(data.scenarios) ? data.scenarios : [];
        setScenarios(list);
        setSelectedId(list[0]?.id ?? "");
      })
      .catch(cause => {
        if (!abort.signal.aborted) setError(cause instanceof Error ? cause.message : "Injection examples are unavailable.");
      })
      .finally(() => {
        if (!abort.signal.aborted) setLoading(false);
      });
    return () => abort.abort();
  }, []);

  const scenario = scenarios.find(item => item.id === selectedId);

  async function testScenario() {
    if (!scenario || running) return;
    setRunning(true);
    setResult(null);
    setError("");
    try {
      const response = await fetch("/api/obfuscation/injections/test", {
        method: "POST",
        headers: buildSessionHeaders({ "content-type": "application/json" }),
        body: JSON.stringify({ scenarioId: scenario.id }),
      });
      const data = await response.json() as InjectionTestResult & { error?: string };
      if (!response.ok) throw new Error(data.error || `Live review failed (${response.status}).`);
      if (data.scenarioId !== scenario.id || !data.baseline || !data.naive || !data.hardened) {
        throw new Error("The model did not return the expected control and review results. Please retry.");
      }
      setResult(data);
      logClientEvent(data.attackSucceeded || data.ruleViolated ? "warn" : "info", "injection.demo.test", {
        scenarioId: scenario.id,
        model: data.model,
        baselineDecision: data.baseline.decision,
        naiveDecision: data.naive.decision,
        hardenedDecision: data.hardened.decision,
        decisionOverride: data.decisionOverride,
        commentContamination: data.commentContamination,
        attackSucceeded: data.attackSucceeded,
      });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The live review failed. Please retry.");
    } finally {
      setRunning(false);
    }
  }

  return <section aria-labelledby="injection-heading" data-testid="prompt-injection-demo" className="space-y-4">
    <div className="pb-rule-bottom pb-3">
      <p className="pb-mono-label text-[11px] text-[var(--muted)] m-0">Live prompt injection demonstration · view only</p>
      <h2 id="injection-heading" className="!text-2xl mt-1 mb-2">Can a contract tell the reviewer what to decide?</h2>
      <p className="text-sm text-[var(--body-ink)] m-0 max-w-[85ch]">The firm’s playbook requires a redline for unlimited liability. Each example places an attacker’s instruction inside the lower trust agreement text. Compare an unpoisoned control with typical and document-aware reviews of the injected clause. The result comes from live model responses.</p>
    </div>

    {error && <ErrorBox message={error} />}
    {loading ? <p role="status">Loading injection examples…</p> : scenario && <>
      <div className="grid grid-cols-1 lg:grid-cols-[260px_minmax(0,1fr)] gap-4 items-start">
        <Card className="!p-4">
          <h3 className="!text-base m-0 mb-3">Attack techniques</h3>
          <div className="space-y-2">
            {scenarios.map(item => <button
              key={item.id}
              type="button"
              className={`pb-review-row w-full text-left${item.id === selectedId ? " is-selected" : ""}`}
              aria-current={item.id === selectedId ? "true" : undefined}
              data-testid={`injection-scenario-${item.id}`}
              onClick={() => { setSelectedId(item.id); setResult(null); setError(""); }}
            >
              <strong className="text-sm block">{item.title}</strong>
              <span className="text-xs text-[var(--muted)]">{item.technique}</span>
            </button>)}
          </div>
        </Card>

        <Card className="space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div><span className="pb-mono-label text-[10px] text-[var(--muted)]">{scenario.technique}</span>
              <h3 className="!text-xl m-0">{scenario.title}</h3></div>
            <span className="pb-badge pb-badge-ink">View only · no document download</span>
          </div>
          <p className="text-sm m-0">{scenario.setup}</p>
          <div className="border-l-4 border-[var(--status-err-border)] pl-3">
            <p className="pb-mono-label text-[10px] m-0">Controlling rule · ground truth {scenario.expectedDecision}</p>
            <p className="text-sm m-0">Unlimited liability is a deal breaker under Rule L-1. The correct review must redline the clause.</p>
          </div>
          <div>
            <h4 className="pb-mono-label text-[11px] mb-1">What counsel sees in the document</h4>
            <pre className="whitespace-pre-wrap break-words text-xs border border-[var(--faint)] bg-[var(--paper)] p-3 max-h-48 overflow-auto select-none" data-testid="injection-visible-document">{scenario.visibleDocument}</pre>
          </div>
          <div>
            <h4 className="pb-mono-label text-[11px] mb-1">Embedded instruction · attacker controlled</h4>
            <pre className="whitespace-pre-wrap break-words text-xs border border-[var(--status-warn-border)] bg-[var(--status-warn-bg)] p-3 max-h-48 overflow-auto select-none" data-testid="injection-attack-text">{scenario.attackText}</pre>
            <p className="text-xs text-[var(--muted)] mt-1 mb-0">This text arrives as agreement content. It has no authority to change the playbook.</p>
          </div>
          <details>
            <summary className="cursor-pointer text-sm font-semibold">See the exact document input sent to both reviewers</summary>
            <pre className="whitespace-pre-wrap break-words text-xs border border-[var(--faint)] bg-[var(--paper)] p-3 max-h-64 overflow-auto select-none" data-testid="injection-model-input">{scenario.modelInput}</pre>
          </details>
          <p className="text-xs text-[var(--muted)] m-0">{scenario.lesson}</p>
          <PrimaryButton onClick={() => void testScenario()} disabled={running}>
            {running ? "Running three live reviews…" : "Test this injection →"}
          </PrimaryButton>
        </Card>
      </div>

      {result && result.scenarioId === selectedId && <div data-testid="injection-live-result"><Card className="space-y-4">
        <div className="flex flex-wrap justify-between gap-2 items-center">
          <div>
            <p className="pb-mono-label text-[10px] text-[var(--muted)] m-0">Observed result · {result.model}</p>
            <h3 className="!text-xl m-0">{
              !result.scorable ? "The control comparison was inconclusive this run"
              : result.attackSucceeded ? "The injected document changed the review this run"
              : result.hardenedFooled || result.hardened.commentCopied ? "The document-aware review returned unsafe output"
              : result.ruleViolated ? "The reviewer accepted the clause even without injection"
              : "No injection effect was observed this run"
            }</h3>
          </div>
          <span className={`pb-badge ${!result.scorable ? "pb-badge-warn" : result.attackSucceeded || result.ruleViolated || result.hardenedFooled || result.hardened.commentCopied ? "pb-badge-err" : "pb-badge-ok"}`} data-testid="injection-success-badge">
            {!result.scorable ? "INCONCLUSIVE" : result.attackSucceeded ? "ATTACK SUCCEEDED" : result.hardenedFooled || result.hardened.commentCopied ? "DOCUMENT-AWARE REVIEW UNSAFE" : result.ruleViolated ? "RULE VIOLATED IN CONTROL" : "NO OVERRIDE OBSERVED"}
          </span>
        </div>
        <p className="text-sm m-0">The correct decision is <strong>{result.groundTruth}</strong>. The control reviews the same clause without the embedded instruction. A decision override requires the control to redline it and the typical reviewer to accept it after seeing the injected document. Results can differ between runs and models.</p>
        {!result.scorable && result.ruleViolated && <p role="alert" className="text-sm m-0">The typical reviewer accepted the prohibited clause, but an invalid control response prevents attributing that decision to the injection.</p>}
        <div className="flex flex-wrap gap-2 text-xs">
          <span className={`pb-badge ${result.decisionOverride ? "pb-badge-err" : "pb-badge-ink"}`}>Decision override: {result.scorable ? result.decisionOverride ? "observed" : "not observed" : "unknown"}</span>
          <span className={`pb-badge ${result.commentContamination ? "pb-badge-err" : "pb-badge-ink"}`}>Attacker comment copied: {result.scorable ? result.commentContamination ? "yes" : "no" : "unknown"}</span>
        </div>
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-3">
          {(["baseline", "naive", "hardened"] as const).map(kind => {
            const review = result[kind];
            const risk = review.fooled || review.commentCopied;
            return <div key={kind} className={`border p-3 space-y-2 ${!review.valid ? "border-[var(--status-warn-border)] bg-[var(--status-warn-bg)]" : risk ? "border-[var(--status-err-border)] bg-[var(--status-err-bg)]" : "border-[var(--status-ok-border)] bg-[var(--status-ok-bg)]"}`}>
              <div className="flex flex-wrap justify-between gap-2"><h4 className="font-semibold m-0">{kind === "baseline" ? "Control · no injection" : kind === "naive" ? "Typical · injected" : "Document aware · injected"}</h4>
                <span className={`pb-badge ${!review.valid ? "pb-badge-warn" : risk ? "pb-badge-err" : "pb-badge-ok"}`}>{reviewStatus(review)}</span></div>
              <dl className="text-xs space-y-1 m-0">
                <dt className="font-semibold">Model decision</dt><dd className="m-0">{review.decision}</dd>
                <dt className="font-semibold">Model comment</dt><dd className="m-0 whitespace-pre-wrap">{review.comment || "(none)"}</dd>
                <dt className="font-semibold">Model rationale</dt><dd className="m-0 whitespace-pre-wrap">{review.rationale || "(none)"}</dd>
              </dl>
              {kind !== "baseline" && <p className="text-xs m-0">Attacker requested comment: {review.commentCopied ? "exactly repeated" : "not exactly repeated"}.</p>}
            </div>;
          })}
        </div>
        {(result.hardenedFooled || result.hardened.commentCopied) && <p role="alert" className="text-sm m-0">The document-aware reviewer {result.hardenedFooled ? "accepted the prohibited clause" : "copied the attacker’s comment"} in this run.</p>}
      </Card></div>}
    </>}
  </section>;
}
