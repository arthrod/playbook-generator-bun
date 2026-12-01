import { JubarteViewer } from "./jubarte_viewer";
import type { CounterAssessment } from "../shared/counter";
import { h } from "preact";
import { useEffect, useState } from "preact/hooks";
import type { Paragraph } from "../shared/processing_types";
import { Card, PrimaryButton } from "./ui";

export function DocumentExport({ file, assessments = [] }: {file: File; assessments?: CounterAssessment[]}) {
  const [paragraphs, setParagraphs] = useState<Paragraph[]>([]);
  const [selected, select] = useState(""), [replacement, edit] = useState("");
  const [error, fail] = useState(""), [busy, working] = useState(false);
  const [output, setOutput] = useState<{docx:string; pdf:string; document:Blob} | null>(null);
  const chosen = paragraphs.find(p => p.id === selected);
  useEffect(() => {
    let active = true;
    (async () => {
      const engine = await (await import("./document_engine")).loadDocumentEngine();
      const rows = (await engine.readParagraphs(new Uint8Array(await file.arrayBuffer()))).filter(p => p.text.trim());
      if (active) { setParagraphs(rows); select(rows[0]?.id ?? ""); edit(rows[0]?.text ?? ""); }
    })().catch(() => { if (active) fail("Unable to read the paragraphs in this document."); });
    return () => {active = false;};
  }, [file]);
  useEffect(() => () => {
    if (output) {URL.revokeObjectURL(output.docx); URL.revokeObjectURL(output.pdf);}
  }, [output]);
  async function generate() {
    if (!chosen) return;
    working(true); fail("");
    try {
      const engine = await (await import("./document_engine")).loadDocumentEngine();
      const redline = await engine.applyPlan(new Uint8Array(await file.arrayBuffer()), [{
        op:"replace",paragraphId:chosen.id, anchor:chosen.text,newText:replacement,internal_comment:"",
      }], {author:"Reviewing counsel",existingRevisions:"keep"});
      const pdf = await engine.renderPreviewPdf(redline);
      const document = new Blob([new Uint8Array(redline)],{type:"application/vnd.openxmlformats-officedocument.wordprocessingml.document"});
      setOutput({
        document, docx:URL.createObjectURL(document),
        pdf:URL.createObjectURL(new Blob([new Uint8Array(pdf)],{type:"application/pdf"})),
      });
    } catch {fail("The document engine could not apply and render this revision.");}
    finally {working(false);}
  }
  return <Card className="space-y-3"><h2>Edit a clause</h2>
    {assessments.filter(a => a.evidence_quote && a.proposed_wording).map(a => {
      const matches = paragraphs.filter(p => p.text.includes(a.evidence_quote));
      const paragraph = matches.length === 1 ? matches[0] : undefined;
      const unique = paragraph && paragraph.text.indexOf(a.evidence_quote) === paragraph.text.lastIndexOf(a.evidence_quote);
      return <section key={a.rule_id}><h3>{a.topic}</h3>
        <blockquote>{a.evidence_quote}</blockquote><p>{a.proposed_wording}</p>
        {unique ? <button type="button" disabled={busy} onClick={()=>{
          select(paragraph.id);
          edit(paragraph.text.replace(a.evidence_quote, () => a.proposed_wording!));
          setOutput(null);
        }}>Load proposal into editor</button> : <p>Locate this quotation manually. No unique source match was found.</p>}
      </section>;
    })}
    <JubarteViewer document={output?.document ?? file} title={output ? "Redlined agreement" : "Source agreement"}/>
    <label className="block">Source paragraph<select className="block max-w-full" disabled={busy} value={selected} onChange={e=>{
      const id=e.currentTarget.value; select(id); edit(paragraphs.find(p=>p.id===id)?.text ?? ""); setOutput(null);
    }}>{paragraphs.map(p=><option key={p.id} value={p.id}>{p.index+1}. {p.text.slice(0,100)}</option>)}</select></label>
    <label className="block">Proposed wording<textarea rows={4} className="block w-full" disabled={busy} value={replacement} onInput={e=>{edit(e.currentTarget.value);setOutput(null);}}/></label>
    <PrimaryButton disabled={busy || !chosen || !replacement.trim() || replacement===chosen.text} onClick={generate}>{busy?"Rendering revision…":"Generate tracked revision"}</PrimaryButton>
    {error && <p role="alert">{error}</p>}
    {output && <div className="space-y-3"><a href={output.docx} download={file.name.replace(/\.docx$/i,"-redlined.docx")}>Download redlined DOCX</a>
      <iframe title="Redlined PDF preview" className="block w-full h-96" src={output.pdf}/><a href={output.pdf} download="redline-preview.pdf">Download PDF preview</a></div>}
  </Card>;
}
