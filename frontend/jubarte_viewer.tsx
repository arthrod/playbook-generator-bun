import { h } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";

interface Viewer {
  destroy(): void;
  fit(): void;
  zoomIn(): void;
  zoomOut(): void;
  setReviewPanelOpen(open: boolean): void;
}

export function JubarteViewer({ document, title }: {document: Blob; title: string}) {
  const mount = useRef<HTMLDivElement>(null);
  const [viewer, setViewer] = useState<Viewer | null>(null);
  const [panel, setPanel] = useState(false), [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    let handle: Viewer | undefined;
    setViewer(null); setError(""); setPanel(false);
    const load = async () => {
      const host = "/jubarte/folio-host.js";
      const { mountDocx } = await import(/* @vite-ignore */ host);
      const bytes = await document.arrayBuffer();
      if (!active || !mount.current) return;
      handle = await mountDocx(mount.current, bytes, {
        title, onSurface: (surface: string | null) => { if (active) setPanel(Boolean(surface)); },
      });
      if (active) setViewer(handle!); else handle?.destroy();
    };
    load().catch(() => { if (active) setError("The document viewer could not render this file."); });
    return () => { active = false; handle?.destroy(); };
  }, [document, title]);
  return <section aria-label={title}><h3>{title}</h3>
    <div className="flex flex-wrap gap-3">
      <button disabled={!viewer} onClick={() => viewer?.zoomOut()} aria-label="Zoom out">−</button>
      <button disabled={!viewer} onClick={() => viewer?.fit()}>Fit page</button>
      <button disabled={!viewer} onClick={() => viewer?.zoomIn()} aria-label="Zoom in">+</button>
      <button disabled={!viewer} aria-expanded={panel} onClick={() => viewer?.setReviewPanelOpen(!panel)}>Comments and changes</button>
    </div>
    {error && <p role="alert">{error}</p>}<div ref={mount}/></section>;
}
