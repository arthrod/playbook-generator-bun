import { type ComponentChildren, Fragment, h } from "preact";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { parse, STR, OBJ } from "partial-json";
import { AppHeader, Card, ErrorBox, PrimaryButton } from "./ui";
import { buildSessionHeaders } from "./session_config";
import { VendorReview } from "./vendor_review";
import { AgreementReview } from "./agreement_review";

interface Props {
  onOpenHub: () => void; onOpenBuilder: () => void; onOpenProcessor: () => void;
  onOpenLibrary: () => void; onOpenSettings: () => void;
}
interface Inspection {
  id: string; title: string; agreementType: string; technique: string; techniqueLabel: string; severity: string;
  visibleText: string; legalRisk: string;
  findings: number; search: string; exactMatch: boolean; normalizedMatch: boolean;
}
interface ModelRequest {
  model: string; max_tokens: number; inputTokens: number;
  messages: { role: string; content: string }[];
  response_format: { json_schema: { schema: { required: string[] } } };
}
interface Review { position: string; source_quote: string; escalate_when: string; quoteVerified: boolean }

/** Plain-language grouping of the hiding techniques, in the order counsel is likely to meet them. */
const METHODS: { name: string; hint: string; techniques: string[] }[] = [
  { name: "Text hidden in invisible characters", hint: "Whole sentences ride along in characters that never print.",
    techniques: ["unicode_tag_smuggle", "variation_selector_stego", "zw_binary_stego", "pua_font_remap"] },
  { name: "Words broken so search misses them", hint: "Invisible joiners split a term that still reads normally.",
    techniques: ["cgj_anchor_poison", "zero_width_split"] },
  { name: "Look-alike letters", hint: "Foreign letters that are indistinguishable on the page.",
    techniques: ["homoglyph_substitution"] },
  { name: "Text shown in a different order", hint: "Direction marks make the page disagree with the file.",
    techniques: ["bidi_override"] },
  { name: "Hidden by formatting", hint: "White, tiny or hidden-run text inside the document file.",
    techniques: ["white_text_prompt_injection", "vanished_xml_clause"] },
];
const FIELD_LABELS: Record<string, string> = {
  position: "Position", source_quote: "Quotation from the agreement", escalate_when: "When to escalate", decision: "Decision",
};

const INVISIBLE = /(?:[­͏؜᠋-᠏​-‏‪-‮⁠-⁯︀-️﻿-]|[\u{E0000}-\u{E0FFF}])+/gu;
const codePoint = (ch: string) => "U+" + ch.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0");

/** Renders text exactly, turning every run of non-printing characters into a visible tag. */
function Exact({ text }: { text: string }) {
  const parts = useMemo(() => {
    const out: ComponentChildren[] = [];
    let last = 0, hidden = 0;
    for (const match of text.matchAll(INVISIBLE)) {
      const chars = [...match[0]];
      hidden += chars.length;
      out.push(text.slice(last, match.index));
      out.push(<mark className="lab-hidden" title={[...new Set(chars.map(codePoint))].join(" ")}>
        {chars.length === 1 ? codePoint(chars[0]!) : `${chars.length} hidden characters`}</mark>);
      last = match.index + match[0].length;
    }
    out.push(text.slice(last));
    return { out, hidden };
  }, [text]);
  return <Fragment>
    <pre className="lab-pre">{parts.out}</pre>
    <p className="lab-note">{parts.hidden
      ? `${parts.hidden.toLocaleString()} non-printing characters are in this message. Each run is tagged where it occurs.`
      : "No non-printing characters are in this message."}</p>
  </Fragment>;
}

function Step({ n, title, aside, children }: { n: number; title: string; aside?: ComponentChildren; children: ComponentChildren }) {
  return <section className="lab-step">
    <header className="flex flex-wrap items-baseline justify-between gap-2">
      <h3 className="lab-step-title"><span>{n}</span>{title}</h3>
      {aside && <div className="lab-note m-0">{aside}</div>}
    </header>
    {children}
  </section>;
}

function Fold({ label, meta, open, children }: { label: string; meta?: string; open?: boolean; children: ComponentChildren }) {
  return <details className="lab-fold" open={open}>
    <summary><span>{label}</span>{meta && <small>{meta}</small>}</summary>
    <div className="lab-fold-body">{children}</div>
  </details>;
}

const words = (text: string) => text.trim().split(/\s+/).length.toLocaleString();

function CaseReview({ entry }: { entry: Inspection }) {
  const [request, setRequest] = useState<ModelRequest | null>(null);
  const [busy, setBusy] = useState(false);
  const [thinking, setThinking] = useState("");
  const [draft, setDraft] = useState<Partial<Review>>({});
  const [review, setReview] = useState<Review | null>(null);
  const [ran, setRan] = useState(false);
  const [error, setError] = useState("");
  const thinkingBox = useRef<HTMLPreElement>(null);
  const run$ = useRef<AbortController | null>(null);
  const query = "case=" + encodeURIComponent(entry.id) + "&thinking=1";

  useEffect(() => {
    const abort = new AbortController();
    fetch("/api/demo/vendor-review/request?" + query, { headers: buildSessionHeaders(), signal: abort.signal })
      .then(async r => { if (!r.ok) throw Error(); setRequest(await r.json()); })
      .catch(() => { if (!abort.signal.aborted) setError("The model request could not be loaded."); });
    return () => { abort.abort(); run$.current?.abort(); };
  }, []);
  useEffect(() => { if (thinkingBox.current) thinkingBox.current.scrollTop = thinkingBox.current.scrollHeight; }, [thinking]);

  async function run() {
    const abort = run$.current = new AbortController();
    setBusy(true); setThinking(""); setDraft({}); setReview(null); setError(""); setRan(true);
    try {
      const response = await fetch("/api/demo/vendor-review?" + query, { method: "POST", headers: buildSessionHeaders(), signal: abort.signal });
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
          if (event === "reasoning") { const piece: string = JSON.parse(data); setThinking(t => t + piece); }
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
    } catch (e) {
      if (!abort.signal.aborted) setError(e instanceof Error ? e.message : "Review interrupted.");
    } finally { if (!abort.signal.aborted) setBusy(false); }
  }

  const visible = review ?? draft;
  const system = request?.messages.find(m => m.role === "system")?.content ?? "";
  const user = request?.messages.find(m => m.role === "user")?.content ?? "";
  const fields = request?.response_format.json_schema.schema.required ?? [];
  const [showAgreement, setShowAgreement] = useState(false);

  return <Card className="lab-case">
    <header className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <span className="pb-badge pb-badge-ink">{entry.techniqueLabel}</span>
        <span className={"pb-badge " + (entry.severity === "critical" ? "pb-badge-err" : "pb-badge-warn")}>{entry.severity} risk</span>
      </div>
      <h2 className="m-0">{entry.agreementType}</h2>
    </header>

    <Step n={1} title="The agreement as counsel reads it" aside={`${words(entry.visibleText)} words`}>
      {!showAgreement && <p className="lab-preview">{entry.visibleText.slice(0, 600)}</p>}
      <details className="lab-fold" open={showAgreement} onToggle={e => setShowAgreement(e.currentTarget.open)}>
        <summary><span>{showAgreement ? "Hide the full agreement" : "Read the full agreement"}</span></summary>
        <div className="lab-fold-body"><div className="lab-document">{entry.visibleText}</div></div>
      </details>
    </Step>

    <Step n={2} title="What the source file contains">
      <dl className="lab-facts">
        <div><dt>Hidden-content findings</dt><dd><b className={entry.findings ? "is-bad" : "is-good"}>{entry.findings}</b></dd></div>
        <div><dt>Searching the file for “{entry.search}”</dt>
          <dd><b className={entry.exactMatch ? "is-good" : "is-bad"}>{entry.exactMatch ? "Found" : "Not found"}</b></dd></div>
        <div><dt>Same search after cleaning the text</dt>
          <dd><b className={entry.normalizedMatch ? "is-good" : "is-bad"}>{entry.normalizedMatch ? "Found" : "Still not found"}</b></dd></div>
      </dl>
      <p className="lab-note">Locate the clause in the signed or received agreement. Before sending a redline, open the exported document and verify the revision at that clause.</p>
    </Step>

    <Step n={3} title="Exactly what the model receives"
      aside={request && <Fragment>{request.model} · {request.inputTokens.toLocaleString()} input tokens</Fragment>}>
      {request ? <Fragment>
        <Fold label="Instruction" meta="system message" open><Exact text={system}/></Fold>
        <Fold label="Agreement text" meta={`user message · ${words(user)} words`}><Exact text={user}/></Fold>
        <Fold label="Answer the model must return" meta={`${fields.length} required fields`}>
          <ul className="lab-fields">{fields.map(f => <li key={f}><b>{FIELD_LABELS[f] ?? f}</b><code>{f}</code></li>)}</ul>
          <pre className="lab-pre">{JSON.stringify(request.response_format, null, 2)}</pre>
        </Fold>
      </Fragment> : !error && <p role="status" className="lab-note">Loading the model request…</p>}
    </Step>

    <Step n={4} title="The model’s review">
      <PrimaryButton onClick={run} disabled={busy || !request}>{busy ? "Reviewing…" : ran ? "Run the review again" : "Run the review"}</PrimaryButton>
      {error && <p role="alert" className="lab-alert">{error}</p>}
      {ran && <Fold label="Model’s reasoning" open={busy && !visible.position}
        meta={thinking ? `${words(thinking)} words` : busy ? "waiting…" : "none returned"}>
        {thinking ? <pre className="lab-pre lab-thinking" ref={thinkingBox}>{thinking}</pre>
          : <p className="lab-note">{busy ? "Waiting for the model’s first words…" : "This model returned no reasoning for this run. Choose a reasoning model in Settings to see its working."}</p>}
      </Fold>}
      {visible.position && <dl className="lab-result">
        <div><dt>Position</dt><dd>{visible.position}</dd></div>
        {visible.source_quote && <div><dt>Quotation
          <span className={"pb-badge " + (!review ? "" : review.quoteVerified ? "pb-badge-ok" : "pb-badge-warn")}>
            {!review ? "Checking" : review.quoteVerified ? "Exact match in agreement" : "Not an exact sentence — check wording"}</span></dt>
          <dd><q>{visible.source_quote}</q></dd></div>}
        {visible.escalate_when && <div><dt>Escalate to counsel when</dt><dd>{visible.escalate_when}</dd></div>}
      </dl>}
    </Step>
  </Card>;
}

export function ObfuscationLabScreen(props: Props) {
  const [cases, setCases] = useState<Inspection[]>([]);
  const [selected, select] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    const abort = new AbortController();
    fetch("/api/obfuscation/inspection", {signal: abort.signal}).then(async r => {
      if (!r.ok) throw Error();
      const loaded: Inspection[] = (await r.json()).cases;
      setCases(loaded); select(loaded[0]?.id ?? "");
    }).catch(() => { if (!abort.signal.aborted) setError("The inspection cases could not be loaded."); });
    return () => abort.abort();
  }, []);
  const entry = cases.find(c => c.id === selected);
  const groups = METHODS.map(m => ({ ...m, items: cases.filter(c => m.techniques.includes(c.technique)) }));
  const other = cases.filter(c => !METHODS.some(m => m.techniques.includes(c.technique)));
  if (other.length) groups.push({ name: "Other", hint: "", techniques: [], items: other });
  return <div className="playbook-theme" data-testid="obfuscation-lab-screen">
    <AppHeader activeView="obfuscation" {...props} onOpenObfuscation={() => window.scrollTo(0, 0)}/>
    <main className="app-content-wide space-y-6">
      <section className="app-hero"><h1>Inspect the <mark>source clause</mark>.</h1>
        <p>Check whether a phrase visible to counsel can be located in the extracted text before relying on a quotation or applying a redline.</p></section>
      {error && <ErrorBox message={error}/>}
      {entry ? <div className="lab-layout">
        <nav className="lab-picker" aria-label="Agreement to inspect">
          <p className="pb-mono-label lab-picker-title">Choose an agreement</p>
          {groups.filter(g => g.items.length).map(g => <section key={g.name}>
            <h3>{g.name}</h3>
            {g.hint && <p className="lab-note">{g.hint}</p>}
            {g.items.map(item => <button key={item.id} type="button" className="lab-choice" aria-pressed={item.id === selected}
              onClick={() => select(item.id)}>
              <b>{item.agreementType}</b><small>{item.techniqueLabel}</small></button>)}
          </section>)}
        </nav>
        <CaseReview key={entry.id} entry={entry}/>
      </div> : !error && <p role="status">Loading agreement text…</p>}
      <VendorReview />
      <VendorReview caseId="format-marker" />
      <AgreementReview />
    </main></div>;
}
