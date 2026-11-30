import { afterEach, beforeEach, expect, test } from "bun:test";
import { resolveObjectURL } from "node:buffer";
import { Window, type HTMLInputElement, type HTMLSelectElement } from "happy-dom";
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { getSessionId, saveOpenRouterSettings } from "../../frontend/session_config.ts";
import { logClientEvent, type SessionLogBundle, type SessionLogEntry } from "../../frontend/session_logs.ts";
import { SettingsScreen } from "../../frontend/settings.tsx";

const apiKey = "sk-or-v1-settings-fixture-4321";
const defaultModel = "example/server-model";
const customModel = "example/custom-model";
const statusPath = "/api/settings/status";
const connectionPath = "/api/settings/test";
const logsPath = "/api/session/logs";
let originalGlobals: Record<string, PropertyDescriptor | undefined>;
let win: Window;
let requests: Request[];
let sessionId: string;
let serverKeyConfigured: boolean;
let serverEntries: SessionLogEntry[];
let respondToConnection: () => Promise<Response>;

beforeEach(() => {
  win = new Window({ url: "http://localhost/" });
  requests = [];
  serverKeyConfigured = true;
  serverEntries = [];
  respondToConnection = async () => { throw new Error("Unexpected connection test"); };

  originalGlobals = Object.fromEntries(
    ["document", "window", "fetch"].map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]),
  );
  Object.assign(globalThis, {
    document: win.document,
    window: win,
    fetch: async (input: string, init?: RequestInit) => {
      const request = new Request(new URL(input, win.location.href), init);
      requests.push(request);
      switch (`${request.method} ${new URL(request.url).pathname}`) {
        case `GET ${statusPath}`:
          return Response.json({ serverKeyConfigured, defaultModel, fallbackModels: [] });
        case `POST ${connectionPath}`:
          return respondToConnection();
        case `GET ${logsPath}`:
          return Response.json({ sessionId, count: serverEntries.length, entries: serverEntries });
        case `DELETE ${logsPath}`:
          serverEntries = [];
          return Response.json({ ok: true });
        default:
          throw new Error(`Unexpected request: ${request.method} ${request.url}`);
      }
    },
  });
  sessionId = getSessionId();
  win.document.body.innerHTML = '<div id="root"></div>';
});

afterEach(async () => {
  try {
    await act(() => render(null, root()));
  } finally {
    for (const [name, descriptor] of Object.entries(originalGlobals)) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
    }
    await win.happyDOM.close();
  }
});

function root() {
  const element = win.document.getElementById("root");
  if (!element) throw new Error("Missing test root");
  return element;
}

function button(label: string) {
  const element = [...root().querySelectorAll("button")].find(
    (candidate) => candidate.textContent?.trim() === label,
  );
  if (!element) throw new Error(`Missing button: ${label}`);
  return element;
}

function field(id: string) {
  const input = root().querySelector<HTMLInputElement>(`input[data-testid="${id}"]`);
  if (!input) throw new Error(`Missing input: ${id}`);
  return input;
}

function enter(id: string, value: string) {
  const input = field(id);
  input.value = value;
  input.dispatchEvent(new win.Event("input", { bubbles: true }));
}

function text(id: string) {
  return root().querySelector(`[data-testid="${id}"]`)?.textContent;
}

function settle() {
  return act(async () => { await Bun.sleep(0); });
}

async function mount(navigation: string[] = []) {
  await act(() => render(h(SettingsScreen, {
    onOpenHub: () => navigation.push("hub"),
    onOpenBuilder: () => navigation.push("builder"),
    onOpenProcessor: () => navigation.push("processor"),
    onOpenLibrary: () => navigation.push("library"),
  }), root()));
  await settle();
}

function expectRequest(
  request: Request,
  method: string,
  path: string,
  headers: Record<string, string> = { "x-session-id": sessionId },
) {
  expect(request.method).toBe(method);
  expect(new URL(request.url).pathname).toBe(path);
  expect(Object.fromEntries(request.headers)).toEqual(headers);
  expect(request.body).toBeNull();
}

function connectionRequests() {
  return requests.filter((request) => new URL(request.url).pathname === connectionPath);
}

test("saves masked BYOK settings, restores them on return, and clears the key and model", async () => {
  await mount();
  expect(text("settings-key-status")).toBe("Server Default Key");
  expect(field("settings-openrouter-model").placeholder).toBe(defaultModel);
  expect(field("settings-openrouter-key").type).toBe("password");
  expect(text("session-log-count")).toBe("0 events");
  expect(root().textContent).toContain("No events recorded in this session yet.");
  expectRequest(requests[0]!, "GET", statusPath);

  const preset = root().querySelector<HTMLSelectElement>("#settings-model-preset")!;
  await act(() => {
    enter("settings-openrouter-key", ` ${apiKey} `);
    preset.value = "openai/gpt-4o-mini";
    preset.dispatchEvent(new win.Event("change", { bubbles: true }));
  });
  expect(field("settings-openrouter-model").value).toBe("openai/gpt-4o-mini");

  await act(() => button("Show").click());
  expect(field("settings-openrouter-key").type).toBe("text");
  expect(field("settings-openrouter-key").value).toBe(` ${apiKey} `);
  await act(() => button("Hide").click());
  expect(field("settings-openrouter-key").type).toBe("password");

  await act(() => enter("settings-openrouter-model", customModel));
  expect(preset.selectedOptions[0]?.textContent).toBe(`Custom (${customModel})`);
  await act(() => button("Save Settings").click());
  expect(text("settings-key-status")).toBe("BYOK Key Active");
  expect(text("settings-saved-notice")).toBe("Saved OpenRouter key (sk-or-v1••••4321) for this browser session.");
  expect(root().textContent).not.toContain(apiKey);
  expect(connectionRequests()).toHaveLength(0);

  await act(() => render(null, root()));
  await mount();
  expect(field("settings-openrouter-key").type).toBe("password");
  expect(field("settings-openrouter-key").value).toBe(apiKey);
  expect(field("settings-openrouter-model").value).toBe(customModel);

  await act(() => button("Clear Key").click());
  expect(field("settings-openrouter-key").value).toBe("");
  expect(field("settings-openrouter-model").value).toBe("");
  expect(text("settings-key-status")).toBe("Server Default Key");
  expect(text("settings-saved-notice")).toBe("Cleared custom OpenRouter key and model override for this session.");

  await act(() => button("Save Settings").click());
  expect(text("settings-saved-notice")).toBe("Saved settings (using server default OpenRouter key).");
  await settle();
});

test("tests unsaved BYOK credentials through headers and reports the connected model", async () => {
  serverKeyConfigured = false;
  const connection = Promise.withResolvers<Response>();
  respondToConnection = () => connection.promise;
  await mount();
  expect(text("settings-key-status")).toBe("No Key Configured");

  await act(() => {
    enter("settings-openrouter-key", ` ${apiKey} `);
    enter("settings-openrouter-model", ` ${customModel} `);
  });
  await act(() => button("Test Connection").click());
  expect(button("Testing…").disabled).toBe(true);
  expect(connectionRequests()).toHaveLength(1);
  expectRequest(connectionRequests()[0]!, "POST", connectionPath, {
    "x-session-id": sessionId,
    "x-openrouter-api-key": apiKey,
    "x-openrouter-model": customModel,
  });

  connection.resolve(Response.json({ ok: true, mode: "byok", model: customModel, availableModels: 3 }));
  await settle();
  expect(button("Test Connection").disabled).toBe(false);
  expect(text("settings-test-result")).toBe(
    `Connected to OpenRouter (BYOK key) — model "${customModel}" ready (3 models reachable).`,
  );
});

test("shows rejected credentials and network errors, then retries with the server default", async () => {
  saveOpenRouterSettings({ apiKey, model: customModel });
  respondToConnection = async () => Response.json({ error: "OpenRouter rejected the key." }, { status: 401 });
  await mount();
  await act(() => button("Test Connection").click());
  await settle();
  expect(text("settings-test-result")).toBe("OpenRouter rejected the key.");

  await act(() => button("Clear Key").click());
  expect(text("settings-test-result")).toBeUndefined();
  respondToConnection = async () => { throw new TypeError("Network unavailable"); };
  await act(() => button("Test Connection").click());
  await settle();
  expect(root().querySelector('[role="alert"]')?.textContent).toBe("Network unavailable");
  expect(button("Test Connection").disabled).toBe(false);

  respondToConnection = async () => Response.json({ ok: true, mode: "server-default", model: defaultModel, availableModels: 1 });
  await act(() => button("Test Connection").click());
  await settle();
  expect(root().querySelector('[role="alert"]')).toBeNull();
  expect(text("settings-test-result")).toContain(`(server default key) — model "${defaultModel}" ready`);
  const attempts = connectionRequests();
  expect(attempts).toHaveLength(3);
  expectRequest(attempts[1]!, "POST", connectionPath);
  expectRequest(attempts[2]!, "POST", connectionPath);
});

const serverEntry: SessionLogEntry = {
  timestamp: "2026-01-01T12:00:00.000Z",
  source: "server",
  level: "warn",
  event: "review.delayed",
};

test("downloads a session-scoped JSON bundle with client and server events and redacted credentials", async () => {
  saveOpenRouterSettings({ apiKey, model: customModel });
  logClientEvent("error", "review.failed", { message: `Rejected ${apiKey}` });
  serverEntries = [serverEntry];
  const downloads: { filename: string; href: string }[] = [];
  win.document.addEventListener("click", (event) => {
    const link = event.target;
    if (link instanceof win.HTMLAnchorElement && link.download) {
      event.preventDefault();
      downloads.push({ filename: link.download, href: link.href });
    }
  });

  await mount();
  expect(text("session-log-count")).toBe("2 events");
  expect(root().textContent).toContain("review.delayed");
  expect(root().textContent).toContain("review.failed");
  expectRequest(requests[0]!, "GET", statusPath);
  expectRequest(requests[1]!, "GET", logsPath);

  const downloadStart = requests.length;
  await act(() => button("Download Session Logs (.json)").click());
  await settle();
  expect(button("Download Session Logs (.json)").disabled).toBe(false);
  expect(text("session-log-count")).toBe("3 events");
  const downloadRequests = requests.slice(downloadStart);
  expect(downloadRequests.length).toBeGreaterThan(0);
  for (const request of downloadRequests) expectRequest(request, "GET", logsPath);
  expect(downloads).toHaveLength(1);
  const { filename, href } = downloads[0]!;
  try {
    expect(filename).toStartWith(`playbook-session-${sessionId.slice(0, 8)}-`);
    expect(filename).toEndWith(".json");
    const blob = resolveObjectURL(href);
    if (!blob) throw new Error("No blob was created for the session log download");
    expect(blob.type).toBe("application/json;charset=utf-8");
    const json = await blob.text();
    expect(json).not.toContain(apiKey);
    const bundle = JSON.parse(json) as SessionLogBundle;
    expect(bundle).toMatchObject({
      sessionId,
      inferenceMode: "byok",
      modelOverride: customModel,
      clientCount: 2,
      serverCount: 1,
      totalCount: 3,
    });
    expect(bundle.entries).toContainEqual(serverEntry);
    expect(bundle.entries).toContainEqual(expect.objectContaining({
      source: "client", event: "review.failed", detail: { message: "Rejected [REDACTED]" },
    }));
  } finally {
    URL.revokeObjectURL(href);
  }
});

test("clears the current session's client and server logs and refreshes the preview", async () => {
  saveOpenRouterSettings({ apiKey, model: customModel });
  logClientEvent("info", "review.started");
  serverEntries = [serverEntry];
  await mount();
  expect(text("session-log-count")).toBe("2 events");

  const clearStart = requests.length;
  await act(() => button("Clear Session Logs").click());
  await settle();
  const clearRequests = requests.slice(clearStart);
  const deleteIndex = clearRequests.findIndex((request) => request.method === "DELETE");
  expect(deleteIndex).toBeGreaterThanOrEqual(0);
  expectRequest(clearRequests[deleteIndex]!, "DELETE", logsPath);
  expectRequest(clearRequests[deleteIndex + 1]!, "GET", logsPath);
  expect(text("session-log-count")).toMatch(/^1 events?$/);
  expect(root().textContent).toContain("session.logs.cleared");
  expect(root().textContent).not.toContain("review.started");
  expect(root().textContent).not.toContain("review.delayed");
});

test("opens each workspace from Settings and returns to the demo hub", async () => {
  const navigation: string[] = [];
  await mount(navigation);
  expect(button("Settings").getAttribute("aria-current")).toBe("page");

  await act(() => {
    button("Demo Hub").click();
    button("Playbook Builder").click();
    button("Process & Redline").click();
    button("My Playbooks").click();
    button("← Back to Demo Hub").click();
  });
  expect(navigation).toEqual(["hub", "builder", "processor", "library", "hub"]);
});
