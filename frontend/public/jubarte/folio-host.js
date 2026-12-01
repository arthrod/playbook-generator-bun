// Shared by Tauri, /pro and /demo: the host side of the Folio DOCX viewer.
// This module has no dependencies and loads nothing until a document is shown;
// Folio itself runs in a same-origin frame (folio/viewer.html) so its styles,
// focus and keyboard handling stay inside the document pane.

const LOAD_TIMEOUT_MS = 30000;
let frameSequence = 0;

/** Where the frame page lives, relative to this module. */
export const viewerUrl = () => new URL('./folio/viewer.html', import.meta.url).href;

/**
 * Mounts one read-only document in a frame inside `container`.
 * Resolves to a handle once Folio has parsed and laid the document out.
 * `onSurface` receives "column", "drawer" or null whenever the review panel
 * opens or closes, whatever closed it; `onZoom` receives { zoom, fit } whenever
 * the zoom changes, fitted to the pane or chosen.
 */
export function mountDocx(container, data, { label, onSurface, onZoom, title = 'Document preview', url = viewerUrl() } = {}) {
  const bytes = ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : new Uint8Array(data);
  const frame = document.createElement('iframe');
  frame.id = `folio-frame-${++frameSequence}`;
  frame.title = title;
  frame.className = 'folio-frame';
  frame.setAttribute('referrerpolicy', 'no-referrer');
  frame.style.cssText = 'display:block;width:100%;height:var(--folio-height,clamp(420px,78vh,1100px));border:0;color-scheme:light';
  let viewer = null;
  let cancelled = false;
  let timer;
  const handle = {
    frame,
    setReviewPanelOpen: (open) => viewer?.setReviewPanelOpen(open),
    getReviewPanelSurface: () => viewer?.getReviewPanelSurface() ?? null,
    zoomIn: () => viewer?.zoomIn(),
    zoomOut: () => viewer?.zoomOut(),
    fit: () => viewer?.fit(),
    getZoom: () => viewer?.getZoom() ?? null,
    destroy() {
      cancelled = true;
      clearTimeout(timer);
      try { viewer?.destroy(); } catch { /* the frame is going anyway */ }
      viewer = null;
      frame.remove();
    },
  };
  const ready = new Promise((resolve, reject) => {
    timer = setTimeout(() => reject(new Error('The document viewer took too long to load.')), LOAD_TIMEOUT_MS);
    frame.addEventListener('load', async () => {
      if (cancelled) return;
      const api = frame.contentWindow?.jubarteFolio;
      if (!api) { reject(new Error('The document viewer could not load.')); return; }
      try {
        const mounted = await api.mount(bytes, {
          label,
          panelId: `${frame.id}-review`,
          onSurface: (surface) => { if (!cancelled) onSurface?.(surface); },
          onZoom: (state) => { if (!cancelled) onZoom?.(state); },
        });
        if (cancelled) { mounted.destroy(); return; }
        viewer = mounted;
        resolve(handle);
      } catch (error) {
        reject(error instanceof Error ? error : new Error(String(error)));
      } finally {
        clearTimeout(timer);
      }
    }, { once: true });
  });
  frame.src = url;
  container.replaceChildren(frame);
  return ready.catch((error) => { handle.destroy(); throw error; });
}

/** A load that a newer show() or clear() made pointless. */
class Superseded extends Error {}

/** Keeps at most one review panel open across the slots that share it. */
export class ReviewGroup {
  constructor() { this.slots = new Set(); }
  add(slot) { this.slots.add(slot); return slot; }
  opening(slot) {
    for (const other of this.slots) if (other !== slot && other.surface) other.setReviewOpen(false);
  }
}

/**
 * One document pane: which result it shows, its viewer and its review button.
 * show(key, bytes) is idempotent for the same key unless its load failed;
 * a new key disposes the previous viewer, and a mount that completes after it was superseded or
 * cleared is destroyed instead of shown. `bytes` may be a function returning
 * the bytes (or a promise of them): it is called only for a new key, or to
 * try a failed one again.
 * With `zoom`, an element, the slot draws its zoom controls there:
 * zoom out, the zoom itself (pressing it fits the page to the pane again), zoom in.
 */
export class ViewerSlot {
  constructor(container, { button = null, zoom = null, label = 'Comments and changes', title, unavailable, mount = mountDocx, group = null, onChange = null } = {}) {
    Object.assign(this, { container, button, label, title, mount, group, onChange });
    this.zoom = { fit: true, level: null };
    this.zoomBox = zoom ? this.drawZoom(zoom) : null;
    this.unavailable = unavailable ?? 'Document preview unavailable.';
    this.key = null;
    this.token = null;
    this.handle = null;
    this.surface = null;
    this.status = 'empty';
    this.ready = Promise.resolve(null);
    group?.add(this);
    button?.addEventListener('click', () => this.toggle());
    this.paint();
  }

  show(key, bytes) {
    // The same document again: reuse it, unless it failed (try it again).
    if (key === this.key && this.status !== 'failed') return this.ready;
    this.clear();
    const token = {};
    Object.assign(this, { key, token, status: 'loading' });
    this.paint();
    const current = () => { if (this.token !== token) throw new Superseded(); };
    this.ready = Promise.resolve()
      .then(() => { current(); return typeof bytes === 'function' ? bytes() : bytes; })
      .then((data) => {
        current();
        return this.mount(this.container, data, {
          label: this.label,
          title: this.title,
          onSurface: (surface) => { if (this.token === token) this.setSurface(surface); },
          onZoom: (state) => { if (this.token === token) this.setZoom(state); },
        });
      })
      .then((handle) => {
        if (this.token !== token) { handle.destroy(); return null; }
        Object.assign(this, { handle, status: 'ready', error: null });
        const z = handle.getZoom?.();
        if (z) this.zoom = { fit: z.fit, level: z.zoom };
        this.paint();
        return handle;
      }, (error) => {
        if (this.token !== token) return null;
        Object.assign(this, { status: 'failed', error });
        const message = document.createElement('p');
        message.className = 'folio-unavailable';
        message.textContent = this.unavailable;
        this.container.replaceChildren(message);
        this.paint();
        return null;
      });
    return this.ready;
  }

  clear() {
    this.token = null;
    this.key = null;
    this.handle?.destroy();
    this.handle = null;
    this.surface = null;
    this.status = 'empty';
    this.zoom = { fit: true, level: null };
    this.paint();
  }

  toggle() { this.setReviewOpen(!this.surface); }

  setReviewOpen(open) {
    if (!this.handle) return;
    if (open) this.group?.opening(this);
    this.handle.setReviewPanelOpen(open);
  }

  setSurface(surface) {
    const was = this.surface;
    this.surface = surface ?? null;
    if (surface) this.group?.opening(this);
    this.paint();
    // Escape or the scrim closed it from inside: focus returns to the button.
    if (was && !this.surface && this.button && document.activeElement === this.handle?.frame) this.button.focus();
  }

  /** Builds the zoom group in `box`: −, the zoom, +. */
  drawZoom(box) {
    box.setAttribute('role', 'group');
    box.setAttribute('aria-label', this.title ? `Zoom, ${this.title}` : 'Zoom');
    const make = (cls, text, label, act) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = `folio-zoom-${cls}`;
      b.textContent = text;
      if (label) b.setAttribute('aria-label', label);
      b.addEventListener('click', () => { if (this.handle) act(this.handle); });
      return b;
    };
    const out = make('out', '−', 'Zoom out', (h) => h.zoomOut());
    const level = make('level', 'Fit', null, (h) => h.fit());
    const inn = make('in', '+', 'Zoom in', (h) => h.zoomIn());
    box.replaceChildren(out, level, inn);
    return { out, level, inn };
  }

  setZoom({ zoom, fit }) {
    this.zoom = { fit: !!fit, level: zoom };
    this.paint();
  }

  paint() {
    if (this.zoomBox) {
      const { out, level, inn } = this.zoomBox;
      const off = this.status !== 'ready';
      for (const b of [out, level, inn]) b.disabled = off;
      const pct = this.zoom.level == null ? null : `${Math.round(this.zoom.level * 100)}%`;
      level.textContent = this.zoom.fit || !pct ? 'Fit' : pct;
      level.setAttribute('aria-pressed', String(this.zoom.fit));
      level.setAttribute('aria-label', pct ? `Fit to pane, now ${pct}` : 'Fit to pane');
    }
    const b = this.button;
    if (b) {
      b.disabled = this.status !== 'ready';
      b.setAttribute('aria-expanded', String(!!this.surface));
      if (this.handle?.frame) b.setAttribute('aria-controls', this.handle.frame.id);
      else b.removeAttribute('aria-controls');
    }
    this.onChange?.(this);
  }
}
