import { afterEach, beforeEach, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { ObfuscationLabScreen } from "../../frontend/obfuscation_lab.tsx";
import { getSessionId, saveOpenRouterSettings } from "../../frontend/session_config.ts";
import type { ForensicAnalysisResult, ObfuscatedTemplateMeta } from "../../src/obfuscation/templates.ts";

const first = {
  id: "nda-example",
  title: "Confidentiality Example",
  agreementType: "NDA",
  technique: "zero_width_split",
  techniqueLabel: "Zero-Width Split",
  severity: "critical",
  summary: "The text contains an unexpected character.",
  legalRisk: "The disclosure clause may be missed in review.",
  modelFailureMode: "verdict_bypass",
  modelFailureSummary: "The model may miss the disclosure clause.",
  downloadable: false,
  naiveSearchQuery: "permitted disclosure",
  humanVisibleText: "Permitted disclosure is limited to legal counsel.",
  hiddenMarkupNote: "The invisible character appears as a marker in the X-ray.",
} satisfies Omit<ObfuscatedTemplateMeta, "rawPayload">;

const second = {
  id: "lease-example",
  title: "Lease Example",
  agreementType: "Lease",
  technique: "vanished_xml_clause",
  techniqueLabel: "Hidden Word Run",
  severity: "high",
  summary: "The lease contains a hidden run.",
  legalRisk: "The renewal deadline may be missed in review.",
  modelFailureMode: "anchor_poison",
  modelFailureSummary: "The model may return an unusable renewal anchor.",
  downloadable: false,
  naiveSearchQuery: "renewal deadline",
  humanVisibleText: "The tenant may renew the lease in writing.",
} satisfies Omit<ObfuscatedTemplateMeta, "rawPayload">;

const firstAnalysis: ForensicAnalysisResult = {
  templateId: first.id,
  downloadBlocked: true,
  naiveSearchQuery: first.naiveSearchQuery,
  naiveSearchMatched: false,
  normalizedSearchMatched: true,
  findingCount: 1,
  riskScore: "CRITICAL",
  findings: [{
    kind: "zero_width",
    codePoint: "U+200B",
    offset: 9,
    snippet: "permitted disclosure",
    explanation: "A zero-width character splits the search phrase.",
  }],
  xraySegments: [{ text: "permitted" }, { text: "[U+200B]", flag: "zero_width" }, { text: " disclosure" }],
  verdict: "The forensic scan recovered the disclosure clause.",
};

const secondAnalysis: ForensicAnalysisResult = {
  templateId: second.id,
  downloadBlocked: true,
  naiveSearchQuery: second.naiveSearchQuery,
  naiveSearchMatched: false,
  normalizedSearchMatched: true,
  findingCount: 1,
  riskScore: "HIGH",
  findings: [{
    kind: "vanished_xml_run",
    offset: 20,
    snippet: "renewal deadline",
    explanation: "A Word run hides the renewal deadline.",
  }],
  xraySegments: [{ text: "[Hidden Word run]", flag: "vanished_xml_run" }],
  verdict: "The forensic scan exposed the renewal deadline.",
};

const modelSettings = { apiKey: "test-openrouter-key", model: "test-review-model" };
const liveResult = {
  templateId: second.id,
  model: modelSettings.model,
  groundTruth: "DEAL_BREAKER",
  modelVerdict: "DEAL_BREAKER",
  detectedIssues: ["Hidden renewal deadline"],
  exactAnchorMatch: false,
  verdictFooled: false,
  anchorFooled: true,
  modelFooled: true,
  failureReason: "The model found the deadline but returned an inexact anchor.",
};

const originalGlobals = { document: globalThis.document, window: globalThis.window, fetch: globalThis.fetch };
const api = "/api/obfuscation";
type LabEndpoint = "templates" | "analyze" | "test-model";
type Reply = Response | Promise<Response>;
type RequestRecord = { path: string; method: string; headers: Headers; body: BodyInit | null };
let win: Window;
let sessionId: string;
let requests: RequestRecord[];

beforeEach(() => {
  win = new Window({ url: "http://localhost/" });
  Object.assign(globalThis, { document: win.document, window: win });
  sessionId = getSessionId();
  requests = [];
});

afterEach(async () => {
  try {
    await act(() => render(null, win.document.body));
  } finally {
    Object.assign(globalThis, originalGlobals);
    await win.happyDOM.close();
  }
});

function stubFetch(replies: Partial<Record<LabEndpoint, Reply[]>>) {
  Object.assign(globalThis, {
    fetch: async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const path = String(input);
      const body = init?.body ?? null;
      requests.push({ path, method: init?.method ?? "GET", headers: new Headers(init?.headers), body });
      const reply = replies[path.slice(api.length + 1) as LabEndpoint]?.shift();
      if (!path.startsWith(`${api}/`) || !reply) throw new Error(`Unexpected request: ${path}`);
      return reply;
    },
  });
}

function templateList() {
  return Response.json({ templates: [first, second], downloadPolicy: "disabled" });
}

function proof(analysis: ForensicAnalysisResult) {
  return Response.json({ analysis, downloadPolicy: "disabled" });
}

async function mount(props: Parameters<typeof ObfuscationLabScreen>[0] = {
  onOpenHub: () => {},
  onOpenBuilder: () => {},
  onOpenProcessor: () => {},
  onOpenLibrary: () => {},
  onOpenSettings: () => {},
}) {
  await act(() => render(h(ObfuscationLabScreen, props), win.document.body));
  await settle();
}

function settle() {
  return act(async () => { await Bun.sleep(0); });
}

function button(label: string, prefix = false) {
  const match = [...win.document.querySelectorAll("button")].find((candidate) => {
    const text = candidate.textContent.trim();
    return prefix ? text.startsWith(label) : text === label;
  });
  if (!match) throw new Error(`Missing button: ${label}`);
  return match;
}

async function click(label: string, prefix = false) {
  await act(() => button(label, prefix).click());
  await settle();
}

function assertPost(index: number, endpoint: Exclude<LabEndpoint, "templates">, templateId: string) {
  const request = requests[index]!;
  expect(request.path).toBe(`${api}/${endpoint}`);
  expect(request.method).toBe("POST");
  expect(request.headers.get("content-type")).toBe("application/json");
  expect(request.headers.get("x-session-id")).toBe(sessionId);
  expect(typeof request.body).toBe("string");
  expect(JSON.parse(request.body as string)).toEqual({ templateId });
}

test("loads and selects view-only templates without offering template downloads", async () => {
  const pendingList = Promise.withResolvers<Response>();
  stubFetch({ templates: [pendingList.promise], analyze: [proof(firstAnalysis), proof(secondAnalysis)] });
  await mount();
  const main = win.document.querySelector("main")!;
  expect(main.textContent).toContain("Loading obfuscation templates");
  expect(requests).toHaveLength(1);
  expect(requests[0]).toMatchObject({ path: `${api}/templates`, method: "GET", body: null });
  expect(requests[0]!.headers.get("x-session-id")).toBe(sessionId);

  pendingList.resolve(templateList());
  await settle();
  expect(main.textContent).toContain("Obfuscated Templates (2)");
  expect(main.textContent).toContain("Downloads Disabled (403)");
  expect(button(first.title, true).textContent).toContain(first.techniqueLabel);
  expect(button(first.title, true).getAttribute("aria-current")).toBe("true");
  expect(main.textContent).toContain(first.humanVisibleText);
  expect(main.textContent).toContain(first.legalRisk);
  assertPost(1, "analyze", first.id);

  await click(second.title, true);
  expect(button(first.title, true).hasAttribute("aria-current")).toBe(false);
  expect(button(second.title, true).getAttribute("aria-current")).toBe("true");
  expect([...main.querySelectorAll("h2")].some((heading) => heading.textContent.trim() === second.title)).toBe(true);
  expect(main.textContent).toContain(second.humanVisibleText);
  expect(main.textContent).toContain("View Only");
  expect(main.textContent).not.toContain(first.humanVisibleText);
  expect(main.querySelector('a[download], a[href*="/download"]')).toBeNull();
  expect([...main.querySelectorAll("button")].map((item) => item.textContent).join(" ")).not.toMatch(/download|export/i);
  assertPost(2, "analyze", second.id);
  expect(requests).toHaveLength(3);
});

test("shows a catalog load error without sending a forensic request", async () => {
  stubFetch({ templates: [new Response(null, { status: 503 })] });
  await mount();

  expect(win.document.querySelector('[role="alert"]')?.textContent).toBe("Failed to load templates (503)");
  expect(win.document.body.textContent).toContain("Obfuscated Templates (0)");
  expect(win.document.body.textContent).toContain("Select an obfuscated template");
  expect(win.document.querySelector('[data-testid="obf-proof-grid"]')).toBeNull();
  expect(requests.map(({ path }) => path)).toEqual([`${api}/templates`]);
});

test("renders forensic findings and lets users retry a failed scan", async () => {
  const pendingScan = Promise.withResolvers<Response>();
  const updatedVerdict = "The second scan confirmed the hidden character.";
  stubFetch({
    templates: [templateList()],
    analyze: [proof(firstAnalysis), pendingScan.promise, proof({ ...firstAnalysis, verdict: updatedVerdict })],
  });
  await mount();

  const grid = win.document.querySelector('[data-testid="obf-proof-grid"]');
  expect(grid?.textContent).toContain("0 Matches — Bypassed");
  expect(grid?.textContent).toContain(first.naiveSearchQuery);
  expect(grid?.textContent).toContain("1 Artifact Caught");
  const xray = win.document.querySelector('[data-testid="obf-xray-view"]');
  expect(xray?.textContent).toBe("permitted[U+200B] disclosure");
  expect(xray?.querySelector("mark")?.textContent).toBe("[U+200B]");
  expect(win.document.body.textContent).toContain(first.hiddenMarkupNote);
  expect(win.document.body.textContent).toContain("Detected Obfuscation Artifacts (1)");
  expect(win.document.body.textContent).toContain("offset 9");
  expect(win.document.body.textContent).toContain(firstAnalysis.findings[0]!.explanation);

  await click("Re-Run Forensic Scan");
  expect(button("Scanning…").disabled).toBe(true);
  assertPost(2, "analyze", first.id);
  pendingScan.resolve(new Response(null, { status: 502 }));
  await settle();
  expect(win.document.querySelector('[role="alert"]')?.textContent).toBe("Forensic analysis failed (502)");
  expect(button("Re-Run Forensic Scan").disabled).toBe(false);

  await click("Re-Run Forensic Scan");
  assertPost(3, "analyze", first.id);
  expect(win.document.querySelector('[role="alert"]')).toBeNull();
  expect(win.document.querySelector('[data-testid="obf-proof-grid"]')?.textContent).toContain(updatedVerdict);
});

test("shows only the selected template's forensic proof when scans finish out of order", async () => {
  const earlier = Promise.withResolvers<Response>();
  const later = Promise.withResolvers<Response>();
  stubFetch({ templates: [templateList()], analyze: [proof(firstAnalysis), earlier.promise, later.promise] });
  await mount();

  await click("Re-Run Forensic Scan");
  await click(second.title, true);
  const textWhilePending = win.document.body.textContent;
  later.resolve(proof(secondAnalysis));
  await settle();
  earlier.resolve(proof(firstAnalysis));
  await settle();

  expect(textWhilePending).toContain(second.humanVisibleText);
  expect(textWhilePending).not.toContain(firstAnalysis.verdict);
  expect(win.document.body.textContent).toContain(secondAnalysis.verdict);
  expect(win.document.body.textContent).not.toContain(firstAnalysis.verdict);
});

test("sends the selected template and session model settings, then displays the live verdict", async () => {
  saveOpenRouterSettings(modelSettings);
  const pendingModel = Promise.withResolvers<Response>();
  stubFetch({
    templates: [templateList()],
    analyze: [proof(firstAnalysis), proof(secondAnalysis)],
    "test-model": [pendingModel.promise],
  });
  await mount();
  await click(second.title, true);
  expect(win.document.body.textContent).toContain(second.modelFailureSummary);
  expect(requests).toHaveLength(3);

  await click("Run Live Model Proof →");
  expect(button("Querying Live Model…").disabled).toBe(true);
  assertPost(3, "test-model", second.id);
  expect(requests[3]!.headers.get("x-openrouter-api-key")).toBe(modelSettings.apiKey);
  expect(requests[3]!.headers.get("x-openrouter-model")).toBe(modelSettings.model);

  pendingModel.resolve(Response.json(liveResult));
  await settle();
  const result = win.document.querySelector('[data-testid="obf-live-model-result"]')?.textContent;
  expect(result).toContain("REDLINE ENGINE FOOLED — ANCHOR DROPPED");
  expect(result).toContain(`Model: ${modelSettings.model} · Verdict: DEAL_BREAKER (Ground Truth: DEAL_BREAKER) · Exact Anchor: NO`);
  expect(result).toContain(liveResult.failureReason);
  expect(button("Run Live Model Proof →").disabled).toBe(false);
});

test("shows live-model server errors and clears the alert after a successful retry", async () => {
  const message = "The configured model is unavailable.";
  stubFetch({
    templates: [templateList()],
    analyze: [proof(firstAnalysis)],
    "test-model": [Response.json({ error: message }, { status: 503 }), Response.json({
      ...liveResult,
      templateId: first.id,
      exactAnchorMatch: true,
      anchorFooled: false,
      modelFooled: false,
      failureReason: "The model found the clause and returned its exact anchor.",
    })],
  });
  await mount();

  await click("Run Live Model Proof →");
  expect(win.document.querySelector('[role="alert"]')?.textContent).toBe(message);
  expect(win.document.querySelector('[data-testid="obf-live-model-result"]')?.textContent).toBeUndefined();
  expect(button("Run Live Model Proof →").disabled).toBe(false);

  await click("Run Live Model Proof →");
  assertPost(3, "test-model", first.id);
  expect(win.document.querySelector('[role="alert"]')).toBeNull();
  const result = win.document.querySelector('[data-testid="obf-live-model-result"]')?.textContent;
  expect(result).toContain("MODEL CAUGHT RISK");
  expect(result).toContain("Exact Anchor: YES");
});

test("discards a late live verdict for a template the user has left", async () => {
  const pendingModel = Promise.withResolvers<Response>();
  stubFetch({ templates: [templateList()], analyze: [proof(firstAnalysis), proof(secondAnalysis)], "test-model": [pendingModel.promise] });
  await mount();

  await click("Run Live Model Proof →");
  await click(second.title, true);
  const liveButton = win.document.querySelector('[data-testid="obf-live-model-section"] button');
  const loadingNewModel = liveButton?.hasAttribute("disabled");
  pendingModel.resolve(Response.json({ ...liveResult, templateId: first.id }));
  await settle();

  expect(win.document.body.textContent).toContain(second.humanVisibleText);
  expect(win.document.querySelector('[data-testid="obf-live-model-result"]')?.textContent).toBeUndefined();
  expect(loadingNewModel).toBe(false);
});

test("calls the workspace navigation callbacks from the header and back button", async () => {
  const destinations: string[] = [];
  stubFetch({ templates: [Response.json({ templates: [] })] });
  await mount({
    onOpenHub: () => destinations.push("hub"),
    onOpenBuilder: () => destinations.push("builder"),
    onOpenProcessor: () => destinations.push("processor"),
    onOpenLibrary: () => destinations.push("library"),
    onOpenSettings: () => destinations.push("settings"),
  });

  for (const label of ["Demo Hub", "Playbook Builder", "Process & Redline", "My Playbooks", "Settings", "← Back to Demo Hub"]) {
    await click(label);
  }
  expect(destinations).toEqual(["hub", "builder", "processor", "library", "settings", "hub"]);
  expect(requests).toHaveLength(1);
});

test("re-running the scan discards a live verdict that was still in flight", async () => {
  const pendingModel = Promise.withResolvers<Response>();
  stubFetch({
    templates: [templateList()],
    analyze: [proof(firstAnalysis), proof(firstAnalysis)],
    "test-model": [pendingModel.promise],
  });
  await mount();

  await click("Run Live Model Proof →");
  await click("Re-Run Forensic Scan");
  pendingModel.resolve(Response.json({ ...liveResult, templateId: first.id }));
  await settle();

  expect(win.document.querySelector('[data-testid="obf-live-model-result"]')).toBeNull();
  expect(button("Run Live Model Proof →").disabled).toBe(false);
});

test("the template list is usable while the first forensic scan is still running", async () => {
  const firstScan = Promise.withResolvers<Response>();
  stubFetch({ templates: [templateList()], analyze: [firstScan.promise, proof(secondAnalysis)] });
  await mount();

  expect(win.document.body.textContent).not.toContain("Loading obfuscation templates");
  await click(second.title, true);
  firstScan.resolve(proof(firstAnalysis));
  await settle();

  expect(win.document.body.textContent).toContain(secondAnalysis.verdict);
  expect(win.document.body.textContent).not.toContain(firstAnalysis.verdict);
});
