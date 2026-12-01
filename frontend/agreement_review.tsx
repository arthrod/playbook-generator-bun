import { h } from "preact";
import { inspectAgreementText } from "../shared/text_integrity";
import { redactSensitive } from "../shared/redact";
import { useMemo, useState } from "preact/hooks";
import type { CounterReviewResponse } from "../shared/counter";
import { buildSessionHeaders } from "./session_config";
import { extractDocxText, extractPdfText } from "./fileextract";
import { Card, PrimaryButton } from "./ui";

interface Report {tokens:number; playbook:string; decisionModel:string; reviewModel:string; review:CounterReviewResponse}
export function AgreementReview() {
  const [text, setText] = useState(""), [busy, setBusy] = useState(false);
  const [error, setError] = useState(""), [report, setReport] = useState<Report|null>(null);
  const [policy, setPolicy] = useState("local");
  const finding = useMemo(() => inspectAgreementText(text), [text]);
  const outbound = useMemo(() => policy === "masked" ? redactSensitive(text).redacted : policy === "full" ? text : "", [policy, text]);
  async function run() {
    if (finding || !outbound.trim()) return;
    setBusy(true); setError(""); setReport(null);
    try {
      const res = await fetch("/api/agreement/review", {method:"POST", headers:buildSessionHeaders({"Content-Type":"application/json"}),body:JSON.stringify({agreement:outbound})});
      const data = await res.json();
      if (!res.ok) throw Error([data.tokens != null && `${data.tokens.toLocaleString()} agreement tokens.`,data.error].filter(Boolean).join(" "));
      setReport(data);
    } catch(e) { setError(e instanceof Error ? e.message : "Review failed."); }
    finally {setBusy(false);}
  }
  return <Card className="space-y-3"><h2>Review a full agreement</h2>
    <p>The decision model reads the agreement and chooses a playbook. The review model receives the full agreement and that playbook’s rules. Agreements must be under 64,000 tokens.</p>
    <button type="button" disabled={busy} onClick={()=>{setText("The Fund requires written consent before releasing records.\u200B");setPolicy("local");setError("");setReport(null);}}>Load invisible-character example</button>
    <label className="block">Agreement text<textarea disabled={busy} className="block w-full p-2" rows={5} value={text} onInput={e=>{setText(e.currentTarget.value);setReport(null);setError("");}}/></label>
    {finding && <section role="status"><h3>Model review on hold</h3><p>The source contains {finding.marker} at text offset {finding.offset}. Neither model receives this agreement. Check the original and replace the input with an approved copy.</p>
      <pre className="whitespace-pre-wrap">{text.slice(Math.max(0, finding.offset - 45), finding.offset)}<mark>[{finding.marker}]</mark></pre></section>}
    <label className="block">Disclosure permission for this review
      <select disabled={busy} value={policy} onChange={e=>{setPolicy(e.currentTarget.value);setReport(null);setError("");}}>
        <option value="local">Keep agreement on this device</option>
        <option value="masked">Permit review with detected identifiers masked</option>
        <option value="full">Permit review of the original agreement text</option>
      </select>
    </label>
    {!finding && policy !== "local" && <details><summary>Inspect the agreement text both models will receive</summary><pre className="whitespace-pre-wrap">{outbound}</pre></details>}
    {policy === "masked" && <p>Check the preview for confidential terms the detector may have missed.</p>}
    <PrimaryButton disabled={busy || !!finding || outbound.trim().length < 40} onClick={run}>{busy ? "Processing agreement…" : "Select playbook and review"}</PrimaryButton>
    {error && <p role="alert">{error}</p>}
    {report && <section><h3>{report.playbook}</h3><p>{report.tokens.toLocaleString()} tokens · {report.decisionModel} → {report.reviewModel}</p><p>{report.review.summary}</p>
      {report.review.assessments.map(a=><details key={a.rule_id}><summary>{a.topic} · {a.status}</summary><blockquote>{a.evidence_quote}</blockquote><p>{a.deviation_note}</p><p>{a.escalate_when}</p></details>)}</section>}
  </Card>;
}
