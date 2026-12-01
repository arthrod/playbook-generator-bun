import { h } from "preact";
import { useState, useEffect } from "preact/hooks";
import { AppHeader, Card, ErrorBox } from "./ui";
import { VendorReview } from "./vendor_review";

interface Props {
  onOpenHub: () => void; onOpenBuilder: () => void; onOpenProcessor: () => void;
  onOpenLibrary: () => void; onOpenSettings: () => void;
}
interface Inspection {
  id: string; title: string; agreementType: string; visibleText: string; legalRisk: string;
  findings: number; search: string; exactMatch: boolean; normalizedMatch: boolean;
}
export function ObfuscationLabScreen(props: Props) {
  const [cases, setCases] = useState<Inspection[]>([]);
  const [selected, select] = useState(0);
  const [error, setError] = useState("");
  useEffect(() => {
    const abort = new AbortController();
    fetch("/api/obfuscation/inspection", {signal: abort.signal}).then(async r => {
      if (!r.ok) throw Error();
      setCases((await r.json()).cases);
    }).catch(() => { if (!abort.signal.aborted) setError("The inspection cases could not be loaded."); });
    return () => abort.abort();
  }, []);
  const entry = cases[selected];
  return <div className="playbook-theme" data-testid="obfuscation-lab-screen">
    <AppHeader activeView="obfuscation" {...props} onOpenObfuscation={() => window.scrollTo(0, 0)}/>
    <main className="app-content-wide space-y-6">
      <section className="app-hero"><h1>Inspect the <mark>source clause</mark>.</h1>
        <p>Check whether a phrase visible to counsel can be located in the extracted text before relying on a quotation or applying a redline.</p></section>
      {error && <ErrorBox message={error}/>}
      {entry ? <Card className="space-y-4">
        <label className="block font-bold" htmlFor="source-case">Agreement to inspect</label>
        <select className="max-w-full p-2" id="source-case" value={selected} onChange={e => select(Number(e.currentTarget.value))}>
          {cases.map((item, i) => <option key={item.id} value={i}>{item.title}</option>)}</select>
        <h2 className="text-xl">Visible agreement text</h2>
        <blockquote className="whitespace-pre-wrap break-words">{entry.visibleText}</blockquote>
        <dl className="grid gap-2"><dt className="font-bold">Search phrase</dt><dd>{entry.search}</dd>
          <dt className="font-bold">Source inspection</dt><dd>{entry.findings} findings. Exact search {entry.exactMatch ? "matched" : "missed"}.
          {" "}After normalization, the phrase {entry.normalizedMatch ? "matched" : "was still absent"}.</dd>
          <dt className="font-bold">Counsel’s next step</dt><dd>Locate the clause in the signed or received agreement. Before sending a redline, open the exported document and verify the revision at that clause.</dd></dl>
      </Card> : !error && <p role="status">Loading agreement text…</p>}
      {entry && <VendorReview key={entry.id} caseId={entry.id}/>}
    </main></div>;
}
