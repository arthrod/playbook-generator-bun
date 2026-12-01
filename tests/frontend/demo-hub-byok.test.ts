import { expect, mock, test } from "bun:test";
import { Window } from "happy-dom";
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { DemoHubScreen } from "../../frontend/demo_hub.tsx";
import { ProcessorScreen } from "../../frontend/processor.tsx";
import { SettingsScreen } from "../../frontend/settings.tsx";
import {
  buildSessionHeaders,
  loadOpenRouterSettings,
  saveOpenRouterSettings,
  subscribeSettings,
} from "../../frontend/session_config.ts";
import {
  buildSessionLogBundle,
  clearSessionLogsAll,
  getClientLogs,
  logClientEvent,
} from "../../frontend/session_logs.ts";
import {
  callElicitBrief, callExtract, callHelp, callReviewCounter, callSubmit, emptySession,
} from "../../frontend/session.ts";
import type { PlaybookRecord } from "../../shared/types.ts";

// This browser entry imports a CDN Word exporter that these flows never use.
mock.module("../../frontend/exporters.ts", () => {
  const unusedExport = () => { throw new Error("Unexpected export in frontend test"); };
  return { downloadDocx: unusedExport, downloadMarkdown: unusedExport, toMarkdown: unusedExport };
});

function settle() {
  return act(async () => { await Bun.sleep(0); });
}

async function withDom(run: (root: HTMLElement, win: Window) => Promise<void> | void) {
  const win = new Window({ url: "http://localhost/" });
  const root = win.document.createElement("div");
  root.id = "root";
  win.document.body.append(root);
  const originals = {
    window: globalThis.window,
    document: globalThis.document,
    localStorage: globalThis.localStorage,
    fetch: globalThis.fetch,
  };
  try {
    Object.assign(globalThis, { window: win, document: win.document, localStorage: win.localStorage });
    await run(root as unknown as HTMLElement, win);
  } finally {
    try {
      await act(() => render(null, root as unknown as HTMLElement));
    } finally {
      Object.assign(globalThis, originals);
      await win.happyDOM.close();
    }
  }
}

function mockFetch(fn: (path: string, init?: RequestInit) => Response | Promise<Response>) {
  globalThis.fetch = (async (input: string | URL, init?: RequestInit) =>
    fn(String(input), init)) as typeof fetch;
}

function deferredResponse() {
  return Promise.withResolvers<Response>();
}

function click(root: ParentNode, label: string) {
  const button = [...root.querySelectorAll("button")].find((candidate) =>
    !candidate.closest("[hidden]") && candidate.textContent?.trim() === label);
  expect(button).toBeDefined();
  button!.click();
}

function input(field: HTMLInputElement, value: string, win: Window) {
  field.value = value;
  field.dispatchEvent(new win.Event("input", { bubbles: true }) as unknown as Event);
}

const noop = () => {};
const settingsProps = {
  onOpenHub: noop, onOpenBuilder: noop, onOpenProcessor: noop, onOpenLibrary: noop,
};
const hubProps = {
  onOpenBuilder: noop, onOpenProcessor: noop, onOpenCounterDemo: noop,
  onOpenLibrary: noop, onOpenSettings: noop,
};

test("client logs share trailing-punctuation redaction and stop at depth five", async () => {
  await withDom(() => {
    logClientEvent("info", "Bearer abcdefghij- .", {
      token: "arbitrary credential",
      detail: [{ value: "sk-or-v1-abcdefgh-" }],
      a: { b: { c: { d: { e: { f: "too deep" } } } } },
    });
    expect(getClientLogs()[0]).toMatchObject({
      event: "[REDACTED] .",
      detail: {
        token: "[REDACTED]",
        detail: [{ value: "[REDACTED]" }],
        a: { b: { c: { d: { e: { f: "[TRUNCATED]" } } } } },
      },
    });
  });
});

test("session logs report server failures and Settings shows a failed clear", async () => {
  await withDom(async (root) => {
    const responses = [
      () => Response.json({ entries: [] }),
      () => new Response("failed", { status: 503 }),
      () => { throw new Error("offline"); },
    ];
    const results: unknown[] = [];
    for (const response of responses) {
      mockFetch(response);
      results.push(await clearSessionLogsAll(), (await buildSessionLogBundle()).serverLogsAvailable);
    }
    mockFetch(() => new Response("invalid JSON"));
    results.push((await buildSessionLogBundle()).serverLogsAvailable);
    mockFetch((_path, init) => init?.method === "DELETE"
      ? new Response(null, { status: 503 }) : Response.json({ entries: [] }));
    await act(() => render(h(SettingsScreen, settingsProps), root));
    await act(() => click(root, "Clear Session Logs"));
    await settle();
    expect({ results, notice: root.textContent?.includes("Could not clear server logs") })
      .toEqual({ results: [true, true, false, false, false, false, false], notice: true });
  });
});

test("Settings rejects invalid key and model without writing or notifying", async () => {
  await withDom(async (root, win) => {
    const saved = saveOpenRouterSettings({ apiKey: "  saved-key  ", model: " saved/model " });
    let changes = 0;
    const unsub = subscribeSettings(() => changes++);
    try {
      mockFetch(() => Response.json({ entries: [] }));
      await act(() => render(h(SettingsScreen, settingsProps), root));
      const key = root.querySelector<HTMLInputElement>("#settings-openrouter-key")!;
      await act(() => input(key, "bad\u200Bkey", win));
      await act(() => click(root, "Save Settings"));
      expect(root.textContent).toContain("printable ASCII");
      expect(() => saveOpenRouterSettings({ apiKey: "valid", model: "bad model" })).toThrow();
      expect(loadOpenRouterSettings()).toEqual(saved);
      expect(changes).toBe(0);
      expect(saveOpenRouterSettings({ apiKey: " ", model: "" })).toEqual({ apiKey: "", model: "" });
    } finally {
      unsub();
    }
  });
});

test("only LLM API callers opt in to saved OpenRouter headers", async () => {
  await withDom(async () => {
    saveOpenRouterSettings({ apiKey: "saved-key", model: "saved/model" });
    const calls: Array<[string, string | null, string | null]> = [];
    mockFetch((path, init) => {
      const headers = new Headers(init?.headers);
      calls.push([path, headers.get("X-OpenRouter-Api-Key"), headers.get("X-OpenRouter-Model")]);
      return new Response("test response", { status: 400 });
    });
    const brief = emptySession().brief;
    await Promise.allSettled([
      callElicitBrief(brief, "document"),
      callExtract(brief, "document", null),
      callReviewCounter([], "counter draft"),
      callHelp(brief, "question"),
      callSubmit({} as PlaybookRecord, null),
      buildSessionLogBundle(),
    ]);
    expect(calls).toEqual([
      ["/api/elicit-brief", "saved-key", "saved/model"],
      ["/api/extract", "saved-key", "saved/model"],
      ["/api/review-counter", "saved-key", "saved/model"],
      ["/api/help", "saved-key", "saved/model"],
      ["/api/submit", null, null],
      ["/api/session/logs", null, null],
    ]);
    expect(buildSessionHeaders({ Authorization: "Bearer admin" })).toEqual({
      Authorization: "Bearer admin",
      "X-Session-Id": expect.any(String),
    });
  });
});

test("failed Test Connection sends unsaved values and leaves the saved settings untouched", async () => {
  await withDom(async (root, win) => {
    saveOpenRouterSettings({ apiKey: "saved-key", model: "saved/model" });
    let sent: Headers | undefined;
    mockFetch((path, init) => {
      if (path === "/api/settings/test") {
        sent = new Headers(init?.headers);
        return Response.json({ error: "Test rejected" }, { status: 401 });
      }
      return Response.json({ entries: [] });
    });
    await act(() => render(h(SettingsScreen, settingsProps), root));
    await act(() => input(root.querySelector("#settings-openrouter-key")!, " draft-key ", win));
    await act(() => input(root.querySelector("[data-testid='settings-openrouter-model']")!, " draft/model ", win));
    const before = win.sessionStorage.getItem("pb_openrouter_settings_v1");
    await act(() => click(root, "Test Connection"));
    await settle();
    expect(root.textContent).toContain("Test rejected");
    expect(sent?.get("X-Session-Id")).toBeTruthy();
    expect(sent?.get("X-OpenRouter-Api-Key")).toBe("draft-key");
    expect(sent?.get("X-OpenRouter-Model")).toBe("draft/model");
    expect(win.sessionStorage.getItem("pb_openrouter_settings_v1")).toBe(before);
    expect(loadOpenRouterSettings()).toEqual({ apiKey: "saved-key", model: "saved/model" });
  });
});

test("Demo Hub reports loading, failure and readiness, and aborts status on unmount", async () => {
  await withDom(async (root) => {
    for (const outcome of ["http-error", "network-error", "ready"]) {
      const pending = deferredResponse();
      let signal: AbortSignal | null | undefined;
      mockFetch((_path, init) => {
        signal = init?.signal;
        return pending.promise;
      });
      await act(() => render(h(DemoHubScreen, hubProps), root));
      const loading = root.textContent?.includes("Checking server key…");
      await act(() => {
        if (outcome === "network-error") pending.reject(new Error("offline"));
        else if (outcome === "http-error") pending.resolve(new Response(null, { status: 503 }));
        else pending.resolve(Response.json({ serverKeyConfigured: true, defaultModel: "openrouter/free" }));
      });
      await settle();
      const finished = root.textContent?.includes(outcome === "ready"
        ? "Server Default Key" : "Server status unavailable");
      await act(() => render(null, root));
      expect({ loading, finished, aborted: signal?.aborted })
        .toEqual({ loading: true, finished: true, aborted: true });
    }
  });
});

function mockCounterRequests() {
  const requests: ReturnType<typeof deferredResponse>[] = [];
  mockFetch((path) => {
    if (path !== "/api/demo-playbook") return Response.json({ entries: [] });
    const pending = deferredResponse();
    requests.push(pending);
    return pending.promise;
  });
  return requests;
}

function demoResponse(name: string) {
  return Response.json({ playbook: { name, payload: { name, rules: [] } } });
}

test.each(["success", "failure"])("stale Counter demo %s cannot override navigation", async (outcome) => {
  await withDom(async (root) => {
    const requests = mockCounterRequests();
    const entry = `../../frontend/index.tsx?byok-stale-counter-${outcome}`;
    await act(async () => { await import(entry); });
    await act(() => click(root, "Launch Counterparty Review →"));
    await act(() => click(root, "Settings"));
    requests[0]!.resolve(outcome === "success" ? demoResponse("Stale counter") : new Response(null, { status: 503 }));
    await settle();
    expect(root.querySelector("[data-testid='settings-screen']")).not.toBeNull();
  });
});

test.each(["success", "failure"])("a second Counter demo click wins over a stale %s", async (outcome) => {
  await withDom(async (root) => {
    const requests = mockCounterRequests();
    const entry = `../../frontend/index.tsx?byok-second-counter-${outcome}`;
    await act(async () => { await import(entry); });
    await act(() => click(root, "Launch Counterparty Review →"));
    await act(() => click(root, "Launch Counterparty Review →"));
    requests[1]!.resolve(demoResponse("Latest counter"));
    await settle();
    requests[0]!.resolve(outcome === "success" ? demoResponse("Stale counter") : new Response(null, { status: 503 }));
    await settle();
    expect(root.textContent).toContain("Latest counter");
  });
});

test("Back to Library opens Library from a Counter demo launched on the hub", async () => {
  await withDom(async (root) => {
    const requests = mockCounterRequests();
    const entry = "../../frontend/index.tsx?byok-close-counter";
    await act(async () => { await import(entry); });
    await act(() => click(root, "Launch Counterparty Review →"));
    requests[0]!.resolve(demoResponse("Close counter"));
    await settle();
    const close = root.querySelector<HTMLElement>("[data-testid='counter-close']")!;
    await act(() => close.click());
    expect(root.querySelector("[data-testid='library-screen']")).not.toBeNull();
  });
});

test("Builder preserves an unsaved input through a round trip to Settings", async () => {
  await withDom(async (root, win) => {
    const entry = "../../frontend/index.tsx?byok-builder-draft";
    mockFetch(() => Response.json({ entries: [] }));
    await act(async () => { await import(entry); });
    await act(() => click(root, "Playbook Builder"));
    await act(() => click(root, "Continue — paste document"));
    const nameSelector = "input[placeholder^='e.g. Term loan positions']";
    await act(() => input(root.querySelector(nameSelector)!, "Draft loan playbook", win));
    await act(() => click(root, "Settings"));
    await act(() => click(root, "Playbook Builder"));
    expect(root.querySelector<HTMLInputElement>(nameSelector)?.value).toBe("Draft loan playbook");
  });
});

test("Processor disables the file picker until the fixture request finishes", async () => {
  await withDom(async (root) => {
    const pending = deferredResponse();
    mockFetch((path) => path.startsWith("/api/demo/fixtures/") ? pending.promise : Response.json([]));
    await act(() => render(h(ProcessorScreen, {
      onBack: noop, token: "admin", onTokenChange: noop, initialFixture: "small.docx",
    }), root));
    const file = root.querySelector<HTMLInputElement>("#processor-file")!;
    expect(file.disabled).toBe(true);
    pending.resolve(new Response("fixture"));
    await settle();
    // The sample then runs on its own; the picker frees up once that upload ends.
    await settle();
    expect(file.disabled).toBe(false);
  });
});

test("Processor sends BYOK headers on upload only", async () => {
  await withDom(async (root) => {
    saveOpenRouterSettings({ apiKey: "saved-key", model: "saved/model" });
    const calls: Array<[string, string, string | null, string | null]> = [];
    mockFetch((path, init) => {
      const method = init?.method ?? "GET";
      const headers = new Headers(init?.headers);
      calls.push([path, method, headers.get("X-OpenRouter-Api-Key"), headers.get("X-OpenRouter-Model")]);
      if (path.startsWith("/api/demo/fixtures/")) return new Response("fixture");
      if (method === "POST") return Response.json({ reviewId: "queued" }, { status: 202 });
      return Response.json([]);
    });
    await act(() => render(h(ProcessorScreen, {
      onBack: noop, token: "admin", onTokenChange: noop, initialFixture: "small.docx",
    }), root));
    // Arriving with a sample submits it without a click on "Submit for Processing".
    await settle();
    await settle();
    expect(calls).toContainEqual(["/api/demo/fixtures/small.docx", "GET", null, null]);
    expect(calls).toContainEqual(["/api/processing/playbooks", "GET", null, null]);
    expect(calls).toContainEqual(["/api/reviews", "GET", null, null]);
    expect(calls.filter(([, , key, model]) => key !== null || model !== null))
      .toEqual([["/api/reviews", "POST", "saved-key", "saved/model"]]);
  });
});

test("shared Preact smoke test guarantees unmount and DOM teardown on failure", async () => {
  const source = await Bun.file(new URL("../shared/preact-frontend.test.ts", import.meta.url)).text();
  expect(source).toMatch(/const root = win\.document\.createElement\("div"\);\s+win\.document\.body\.appendChild\(root\);\s+try \{/);
  expect(source).toMatch(/} finally \{\s+try \{\s+render\(null, root\);\s+} finally \{[\s\S]+document = origDocument;[\s\S]+window = origWindow;[\s\S]+fetch = origFetch;\s+await win\.happyDOM\.close\(\);/);
});

test("Demo Hub counts the Obfuscation Lab card in the workflow heading only when it is shown", async () => {
  await withDom(async (root) => {
    mockFetch(() => Response.json({ serverKeyConfigured: true, defaultModel: "m", fallbackModels: [] }));
    await act(() => render(h(DemoHubScreen, hubProps), root));
    expect(root.textContent).toContain("Interactive Demonstrations (4 Workflows)");
    await act(() => render(h(DemoHubScreen, { ...hubProps, onOpenObfuscation: () => {} }), root));
    expect(root.textContent).toContain("Interactive Demonstrations (5 Workflows)");
    expect(root.textContent).toContain("Obfuscation Stress-Test Lab");
  });
});
