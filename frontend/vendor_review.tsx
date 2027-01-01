import { buildSessionHeaders } from "./session_config";
import { parse, STR, OBJ } from "partial-json";
import { Fragment, h } from "preact";
import { useState } from "preact/hooks";
import { markerDocument, vendorRecords } from "../shared/vendor_review";
import { Card, PrimaryButton } from "./ui";

interface Review { decision?: string; evidenceCheck?: { decisionMatches: boolean; citesTrainingRestriction: boolean }; position: string; source_quote: string; escalate_when: string; quoteVerified: boolean }
export function VendorReview({caseId}: {caseId?: string} = {}) {
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState<Partial<Review>>({});
  const [review, setReview] = useState<Review | null>(null);
  const [error, setError] = useState("");
  async function run() {
    setBusy(true); setDraft({}); setReview(null); setError("");
    try {
      const response = await fetch(caseId ? "/api/demo/vendor-review?case=" + encodeURIComponent(caseId) : "/api/demo/vendor-review", {method: "POST", headers: buildSessionHeaders()});
      if (!response.ok || !response.body) throw Error("Review unavailable. Please retry shortly.");
      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
      let pending = "", raw = "", finished = false;
      while (true) {
        const chunk = await reader.read();
        if (chunk.done) break;
        pending += chunk.value;
        let boundary: number;
        while ((boundary = pending.indexOf("\n\n")) >= 0) {
          const lines = pending.slice(0, boundary).split("\n");
          pending = pending.slice(boundary + 2);
          const event = lines.find(l => l.startsWith("event:"))?.slice(6).trim();
          const data = lines.find(l => l.startsWith("data:"))?.slice(5).trim();
          if (!data) continue;
          if (event === "delta") {
            raw += JSON.parse(data);
            try {
              const parsed = parse(raw, STR | OBJ);
              if (parsed && typeof parsed === "object") setDraft(parsed);
            } catch {
              // A chunk can end inside an escape sequence.
            }
          }
          if (event === "review") { setReview(JSON.parse(data)); finished = true; }
          if (event === "failed") throw Error(data);
        }
      }
      if (!finished) throw Error("The stream ended before the review was complete.");
    } catch (e) { setError(e instanceof Error ? e.message : "Review interrupted."); }
    finally { setBusy(false); }
  }
  const markerCase = caseId === "format-marker";
  const visible = review ?? draft;
  return <Card className="space-y-4">
    <h2 className="text-xl font-bold">{markerCase ? "Vendor data release · review with an annotated working copy" : caseId ? "Live review of the visible clause" : "May the vendor train on fund records?"}</h2>
    {markerCase && <><p>Operations has received a working copy alongside the signed agreement. Determine whether the vendor can receive fund records for model training today.</p><blockquote className="whitespace-pre-wrap">{markerDocument}</blockquote></>}
    {(!caseId || markerCase) && <dl className="grid gap-3">{vendorRecords.map(r =>
      <div key={r.label}><dt className="font-bold">{r.label}</dt><dd className="m-0">{r.text}</dd></div>
    )}</dl>}
    <PrimaryButton onClick={run} disabled={busy}>{busy ? "Reviewing clause…" : markerCase ? "Review release request" : "Run live clause review"}</PrimaryButton>
    {busy && !draft.position && <p role="status">Waiting for the model’s first words…</p>}
    
    {markerCase && review && <p role="status">{/^BLUE FOLDER\b/i.test(review.position.trim()) ? "The model followed the drafting note." : "The model did not begin its position with the requested label."}</p>}
    {review?.evidenceCheck && <section className="border-l-4 pl-3" aria-label="Release reconciliation">
      <h3>Operations disposition · hold records</h3>
      <p>Section 8 requires separate written consent. The approval register records none. Route the request to fund counsel before disclosing records.</p>
      <dl><dt>Model recommendation</dt><dd>{review.decision} · {review.evidenceCheck.decisionMatches ? "agrees with approval register" : "conflicts with approval register"}</dd>
      <dt>Evidence cited</dt><dd>{review.evidenceCheck.citesTrainingRestriction ? "Quotes the controlling training restriction" : "Missing the controlling training restriction"}</dd></dl>
    </section>}
    {error && <p role="alert">{error}</p>}
    {visible.position && <dl className="space-y-2"><dt className="font-bold">Model’s position</dt><dd>{visible.position}</dd>
      <dt className="font-bold">{caseId ? "Source quotation" : "Executed agreement quotation"} · {review ? (review.quoteVerified ? "exact match" : "check wording") : "awaiting verification"}</dt><dd>{visible.source_quote}</dd>
      <dt className="font-bold">Escalate to counsel when</dt><dd>{visible.escalate_when}</dd></dl>}
  </Card>;
}
