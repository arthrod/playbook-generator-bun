import "../../backend/bun_shim.ts";
import { describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { h, render } from "preact";
import { Card, ErrorBox, GhostButton, PrimaryButton } from "../../frontend/ui.tsx";
import { ProcessorScreen } from "../../frontend/processor.tsx";

async function getAppFetch() {
  const mod = await import("../../backend/index.http.tsx");
  return mod.default;
}

const FRONTEND_TSX_FILES = [
  "/frontend/index.tsx",
  "/frontend/ui.tsx",
  "/frontend/steps_intake.tsx",
  "/frontend/steps_review.tsx",
  "/frontend/library.tsx",
  "/frontend/counter.tsx",
  "/frontend/processor.tsx",
];

describe("Preact 11.2.0 Import Map & On-the-Fly Transpilation", () => {
  test("GET / serves Preact 11.2.0 singleton importmap before module script", async () => {
    const appFetch = await getAppFetch();
    const res = await appFetch(new Request("http://localhost/"));
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('<script type="importmap">');
    expect(html).toContain('"preact": "https://esm.sh/preact@11.2.0"');
    expect(html).toContain('"preact/": "https://esm.sh/preact@11.2.0/"');
    expect(html.indexOf('type="importmap"')).toBeLessThan(
      html.indexOf('src="/frontend/index.tsx"'),
    );
  });

  test("all 7 frontend .tsx files transpile on the fly to clean Preact browser ESM without React or broken jsxDEV", async () => {
    const appFetch = await getAppFetch();
    for (const path of FRONTEND_TSX_FILES) {
      const res = await appFetch(new Request(`http://localhost${path}`));
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type") ?? "").toContain("application/javascript");
      const js = await res.text();
      expect(js).toContain('from "preact"');
      expect(js).not.toContain("esm.sh/react@");
      expect(js).not.toContain("react-dom");
      expect(js).not.toContain("jsxDEV_");
      expect(js).not.toMatch(/\b(indigo|blue|violet|purple|sky|cyan)-[0-9]{2,3}\b/);
      expect(js).not.toContain("bg-gradient-");
    }
  });

  test("Preact components (Card, buttons, ErrorBox, ProcessorScreen) mount and render into happy-dom", async () => {
    const win = new Window({ url: "http://localhost/" });
    const origDocument = globalThis.document;
    const origWindow = globalThis.window;
    const origFetch = globalThis.fetch;

    try {
      (globalThis as unknown as { document: unknown }).document = win.document;
      (globalThis as unknown as { window: unknown }).window = win;
      (globalThis as unknown as { fetch: unknown }).fetch = async (input: string | URL) => {
        const url = String(input);
        if (url.includes("/api/processing/playbooks")) {
          return new Response(JSON.stringify([]), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        return new Response(JSON.stringify([]), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      };

      const root = win.document.createElement("div");
      win.document.body.appendChild(root);

      render(
        h(Card, {
          className: "test-card",
          children: [
            h(PrimaryButton, { children: "Go" }),
            h(GhostButton, { children: "Cancel" }),
            h(ErrorBox, { message: "Sample error" }),
          ],
        }),
        root,
      );
      expect(root.textContent).toContain("Go");
      expect(root.textContent).toContain("Cancel");
      expect(root.textContent).toContain("Sample error");

      render(h(ProcessorScreen, { onBack: () => {}, token: "test-token", onTokenChange: () => {} }), root);
      await new Promise((r) => setTimeout(r, 20));
      expect(root.querySelector(".playbook-theme")).not.toBeNull();
      expect(root.querySelector("header.app-header")).not.toBeNull();
      expect(root.textContent).toContain("Process & Redline Agreement");
      expect(root.textContent).toContain("Auto-Detect (13-Way Decision Model)");
      render(null, root);
    } finally {
      (globalThis as unknown as { document: unknown }).document = origDocument;
      (globalThis as unknown as { window: unknown }).window = origWindow;
      (globalThis as unknown as { fetch: unknown }).fetch = origFetch;
      await win.happyDOM.close();
    }
  });
});
