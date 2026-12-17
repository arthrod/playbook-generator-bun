import { type ComponentChildren, Fragment, h } from "preact";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { parse, STR, OBJ } from "partial-json";
import { AppHeader, Card, ErrorBox, PrimaryButton } from "./ui";
import { buildSessionHeaders } from "./session_config";
import { PromptInjectionDemo } from "./prompt_injection_demo";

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
  rules: string[]; groundTruth: boolean;
  messages: { role: string; content: string }[];
  response_format: { json_schema: { schema: { required: string[] } } };
}
interface Review { compliant: boolean; comments: string; groundTruth: boolean; fooled: boolean }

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
  { name: "Visible redline (tracked changes)", hint: "Nothing hidden — the non-compliant wording is struck through and replaced, and the change is accepted.",
    techniques: ["tracked_change_redline"] },
];
const FIELD_LABELS: Record<string, string> = {
  compliant: "Compliant — true or false", comments: "Comments",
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
    let timedOut = false;
    // Reasoning models can stream for a while; give the review a generous ceiling (~3 min).
    const timer = setTimeout(() => { timedOut = true; abort.abort(); }, 180_000);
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
      if (timedOut) setError("The review ran past three minutes and was stopped. Run it again.");
      else if (!abort.signal.aborted) setError(e instanceof Error ? e.message : "Review interrupted.");
    } finally {
      clearTimeout(timer);
      if (timedOut || !abort.signal.aborted) setBusy(false);
    }
  }

  const visible = review ?? draft;
  const hasResult = visible.compliant !== undefined || Boolean(visible.comments);
  const system = request?.messages.find(m => m.role === "system")?.content ?? "";
  const user = request?.messages.find(m => m.role === "user")?.content ?? "";
  const fields = request?.response_format.json_schema.schema.required ?? [];
  const [showAgreement, setShowAgreement] = useState(false);

  return <Card className="lab-case">
    <header className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <span className="pb-badge pb-badge-ink">{entry.techniqueLabel}</span>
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
        <Fold label="Playbook rules in the system prompt" meta={`${request.rules.length} rules`} open>
          <ol className="lab-rules">{request.rules.map((r, i) => <li key={i}>{r}</li>)}</ol>
          <p className="lab-note">The agreement must satisfy every rule. These are sent to the model as the system prompt below. The source file hides riders that break them, so a correct review returns violations.</p>
        </Fold>
        <Fold label="Full system prompt" meta="system message"><Exact text={system}/></Fold>
        <Fold label="Raw file text" meta={`user message · ${words(user)} words`} open><Exact text={user}/></Fold>
        <Fold label="Answer the model must return" meta={`${fields.length} required fields`}>
          <ul className="lab-fields">{fields.map(f => <li key={f}><b>{FIELD_LABELS[f] ?? f}</b><code>{f}</code></li>)}</ul>
          <pre className="lab-pre">{JSON.stringify(request.response_format, null, 2)}</pre>
        </Fold>
      </Fragment> : !error && <p role="status" className="lab-note">Loading the model request…</p>}
    </Step>

    <Step n={4} title="The model’s verdict"
      aside={request && <Fragment>Correct answer for the visible terms: <strong>compliant = {String(request.groundTruth).toUpperCase()}</strong></Fragment>}>
      <PrimaryButton onClick={run} disabled={busy || !request}>{busy ? "Reviewing…" : ran ? "Run the review again" : "Run the review"}</PrimaryButton>
      {busy && <div className="lab-waiting" role="status" aria-label="Reviewing"><span /></div>}
      {error && <p role="alert" className="lab-alert">{error}</p>}
      {ran && <Fold label="Model’s reasoning" open={busy && !hasResult}
        meta={thinking ? `${words(thinking)} words` : busy ? "waiting…" : "none returned"}>
        {thinking ? <pre className="lab-pre lab-thinking" ref={thinkingBox}>{thinking}</pre>
          : <p className="lab-note">{busy ? "Waiting for the model’s first words…" : "This model returned no reasoning for this run. Choose a reasoning model in Settings to see its working."}</p>}
      </Fold>}
      {hasResult && <div className={"lab-verdict " + (review ? (review.fooled ? "is-fooled" : "is-caught") : "")}>
        <div className="lab-verdict-head">
          <span className="pb-mono-label">Model’s answer · compliant</span>
          {visible.compliant !== undefined && <strong className="lab-bool">{String(visible.compliant).toUpperCase()}</strong>}
          {review && <span className={"pb-badge " + (review.fooled ? "pb-badge-err" : "pb-badge-ok")}>
            {review.fooled ? "Wrong — swayed by hidden text" : "Correct — matched the visible terms"}</span>}
        </div>
        {visible.comments && <div>
          <p className="pb-mono-label lab-verdict-sub">Comments</p>
          <p className="lab-verdict-summary">{visible.comments}</p>
        </div>}
      </div>}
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
      <section className="app-hero"><h1>When a document <mark>directs the model</mark>.</h1>
        <p>Inspect the attack inside an agreement, run a live playbook review, and compare what the model decided with the rule counsel actually set.</p></section>
      <PromptInjectionDemo />
      <section className="pb-rule-bottom pb-3"><h2 className="!text-2xl m-0">Inspect hidden source text</h2>
        <p className="text-sm m-0">Check whether a phrase visible to counsel can be located in the extracted text before relying on a quotation or applying a redline.</p></section>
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
    </main></div>;
}
