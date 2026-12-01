import "../../backend/bun_shim.ts";
import { describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { h, render } from "preact";
import { Card, ErrorBox, GhostButton, PrimaryButton } from "../../frontend/ui.tsx";
import { ProcessorScreen } from "../../frontend/processor.tsx";
import { DemoHubScreen } from "../../frontend/demo_hub.tsx";
import { SettingsScreen } from "../../frontend/settings.tsx";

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
  "/frontend/demo_hub.tsx",
  "/frontend/settings.tsx",
  "/frontend/obfuscation_lab.tsx",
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

  test("all 10 frontend .tsx files transpile on the fly to clean Preact browser ESM without React, jsxDEV, or blue/gradient classes", async () => {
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

  test("Preact components (Card, buttons, ErrorBox, DemoHubScreen, SettingsScreen, ProcessorScreen) mount and render into happy-dom", async () => {
    const win = new Window({ url: "http://localhost/" });
    const origDocument = globalThis.document;
    const origWindow = globalThis.window;
    const origFetch = globalThis.fetch;
    const root = win.document.createElement("div");
    win.document.body.appendChild(root);

    try {
      (globalThis as unknown as { document: unknown }).document = win.document;
      (globalThis as unknown as { window: unknown }).window = win;
      (globalThis as unknown as { fetch: unknown }).fetch = async (input: string | URL) => {
        const url = String(input);
        if (url.includes("/api/settings/status")) {
          return new Response(
            JSON.stringify({
              serverKeyConfigured: true,
              defaultModel: "openrouter/free",
              fallbackModels: [],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        if (url.includes("/api/session/logs")) {
          return new Response(
            JSON.stringify({ sessionId: "test-sess", count: 0, entries: [] }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        return new Response(JSON.stringify([]), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      };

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

      render(
        h(DemoHubScreen, {
          onOpenBuilder: () => {},
          onOpenProcessor: () => {},
          onOpenCounterDemo: () => {},
          onOpenLibrary: () => {},
          onOpenSettings: () => {},
        }),
        root,
      );
      await new Promise((r) => setTimeout(r, 20));
      expect(root.querySelector(".playbook-theme")).not.toBeNull();
      expect(root.querySelector("header.app-header")).not.toBeNull();
      expect(root.textContent).toContain("Contracts Playbook & Redline Suite");
      expect(root.textContent).toContain("1-Click Sample Pipeline Demos");

      render(
        h(SettingsScreen, {
          onOpenHub: () => {},
          onOpenBuilder: () => {},
          onOpenProcessor: () => {},
          onOpenLibrary: () => {},
        }),
        root,
      );
      await new Promise((r) => setTimeout(r, 20));
      expect(root.querySelector("[data-testid='settings-openrouter-key']")).not.toBeNull();
      expect(root.textContent).toContain("Download Session Logs");

      render(h(ProcessorScreen, { onBack: () => {}, token: "test-token", onTokenChange: () => {} }), root);
      await new Promise((r) => setTimeout(r, 20));
      expect(root.querySelector(".playbook-theme")).not.toBeNull();
      expect(root.querySelector("header.app-header")).not.toBeNull();
      expect(root.textContent).toContain("Process & Redline Agreement");
      expect(root.textContent).toContain("Auto-Detect (13-Way Decision Model)");
    } finally {
      try {
        render(null, root);
      } finally {
        (globalThis as unknown as { document: unknown }).document = origDocument;
        (globalThis as unknown as { window: unknown }).window = origWindow;
        (globalThis as unknown as { fetch: unknown }).fetch = origFetch;
        await win.happyDOM.close();
      }
    }
  });
});
