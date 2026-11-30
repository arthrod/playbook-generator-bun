import { afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { Window, type File, type HTMLButtonElement, type HTMLInputElement, type HTMLOptionElement } from "happy-dom";
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { ProcessorScreen } from "../../frontend/processor.tsx";
import { STATE_KEY } from "../../frontend/session.ts";
import { getSessionId, saveOpenRouterSettings } from "../../frontend/session_config.ts";
import { getClientLogs } from "../../frontend/session_logs.ts";
import { DEMO_FAMILY_ID, demoPlaybook } from "../../shared/demo_playbook.ts";
import type { ReviewRecord } from "../../shared/processing_types.ts";

// The browser's Word exporter imports a CDN module. These flows never export.
mock.module("../../frontend/exporters.ts", () => {
  function unusedExport(): never {
    throw new Error("Unexpected export in workspace test");
  }
  return {
    downloadDocx: unusedExport,
    downloadMarkdown: unusedExport,
    toMarkdown: unusedExport,
  };
});

const originalGlobals = {
  document: globalThis.document,
  window: globalThis.window,
  localStorage: globalThis.localStorage,
  fetch: globalThis.fetch,
};

let win: Window;

beforeEach(() => {
  win = new Window({ url: "http://localhost/", settings: { disableIframePageLoading: true } });
  Object.assign(globalThis, {
    document: win.document,
    window: win,
    localStorage: win.localStorage,
    fetch: async () => Response.json([]),
  });
  win.document.body.innerHTML = '<div id="root"></div>';
});

afterEach(async () => {
  await act(() => render(null, root()));
  Object.assign(globalThis, originalGlobals);
  await win.happyDOM.close();
});

function root() {
  const element = win.document.getElementById("root");
  if (!element) throw new Error("Missing test root");
  return element;
}

function button(label: string) {
  const element = [...root().querySelectorAll("button")].find(
    (candidate) => !candidate.closest("[hidden]") && candidate.textContent?.trim() === label,
  );
  if (!element) throw new Error(`Missing button: ${label}`);
  return element;
}

function stubFetch(handler: (...args: Parameters<typeof fetch>) => Promise<Response>) {
  Object.assign(globalThis, { fetch: handler });
}

function settle() {
  return act(async () => { await Bun.sleep(0); });
}

function mountProcessor(token = "test-token") {
  const props = { onBack: () => {}, token, onTokenChange: () => {} };
  return act(() => render(h(ProcessorScreen, props), root()));
}

function processorFile() {
  const input = root().querySelector<HTMLInputElement>("#processor-file");
  if (!input) throw new Error("Missing processor file picker");
  return input;
}

function chooseFile(input: HTMLInputElement, file: File) {
  const files = new win.FileList();
  files.push(file);
  input.files = files;
  input.dispatchEvent(new win.Event("change", { bubbles: true }));
}

function chooseProcessorFile(name: string) {
  chooseFile(processorFile(), new win.File(["Document"], name, { type: "application/pdf" }));
}

const queuedReview: ReviewRecord = {
  id: "review-1",
  file_name: "uploaded.pdf",
  kind: "pdf",
  playbook_id: null,
  selection_mode: "auto",
  status: "queued",
  outcome: null,
  classification: null,
  prior_draft: null,
  general_comment: null,
  warnings: [],
  applied_ops: [],
  skipped_ops: [],
  error: null,
  created_at: "2026-11-30",
  updated_at: "2026-11-30",
};

test("preserves the unfinished document when returning from the processor", async () => {
  win.localStorage.setItem(STATE_KEY, JSON.stringify({ stage: "document" }));
  const entry = "../../frontend/index.tsx?processor-navigation";
  await act(async () => { await import(entry); });
  await act(() => button("Playbook Builder").click());

  const nameField = () => root().querySelector<HTMLInputElement>('input[placeholder^="e.g. Term loan"]');
  const textField = () => root().querySelector("textarea");
  const redaction = () => root().querySelector<HTMLInputElement>('input[data-testid="redact-toggle"]');
  const name = nameField();
  const agreement = textField();
  const attachment = root().querySelector<HTMLInputElement>('input[data-testid="file-input"]');
  const redact = redaction();
  if (!name || !agreement || !attachment || !redact) throw new Error("Missing document fields");

  await act(async () => {
    name.value = "Draft loan";
    name.dispatchEvent(new win.Event("input", { bubbles: true }));
    chooseFile(attachment, new win.File(["Unfinished agreement terms."], "loan.txt", { type: "text/plain" }));
    redact.click();
  });
  await act(() => {
    agreement.value = "Edited agreement terms.";
    agreement.dispatchEvent(new win.Event("input", { bubbles: true }));
  });
  expect(root().textContent).toContain("Attached: loan.txt");
  expect(redact.checked).toBe(true);

  await act(() => button("Process & Redline").click());
  expect(root().textContent).toContain("Process & Redline Agreement");
  await act(() => button("Playbook Builder").click());

  expect(nameField()?.value).toBe("Draft loan");
  expect(textField()?.value).toBe("Edited agreement terms.");
  expect(redaction()?.checked).toBe(true);
  expect(root().textContent).toContain("Attached: loan.txt");
});

test.each(["succeeds", "fails"])("keeps the duplicated playbook when a stale extraction %s", async (outcome) => {
  const original = { ...demoPlaybook(), name: "Old draft" };
  const saved = demoPlaybook();
  const extraction = Promise.withResolvers<Response>();
  let extractStarted = false;
  stubFetch(async (input) => {
    switch (String(input)) {
      case "/api/mode":
        return Response.json({ demo: true });
      case "/api/demo-playbook":
        return Response.json({ playbook: { id: 1, family_id: DEMO_FAMILY_ID, version: 1, payload: saved } });
      case "/api/extract":
        extractStarted = true;
        return extraction.promise;
      default:
        throw new Error(`Unexpected request ${input}`);
    }
  });
  win.localStorage.setItem(STATE_KEY, JSON.stringify({
    stage: "elicit",
    brief: { ...original.brief, name: original.name },
    document_text: original.source_excerpt,
    elicitation: { fields: [] },
    elicit_answers: { our_side: "borrower" },
  }));
  const entry = `../../frontend/index.tsx?stale-extraction-${outcome}`;
  await act(async () => { await import(entry); });
  await act(() => button("Playbook Builder").click());
  await act(() => button("Generate playbook positions").click());
  expect(extractStarted).toBe(true);

  await act(() => button("My Playbooks").click());
  await settle();
  await settle();
  const card = root().querySelector<HTMLButtonElement>('button[data-testid="demo-playbook-card"]');
  if (!card) throw new Error("Missing demo playbook");
  await act(() => card.click());
  await act(() => button("Duplicate & edit").click());

  const stored = () => JSON.parse(win.localStorage.getItem(STATE_KEY) ?? "{}");
  expect(stored()).toMatchObject({ stage: "review", brief: { name: saved.name }, rules: saved.rules });
  await act(async () => {
    extraction.resolve(outcome === "succeeds"
      ? Response.json({ rules: [], summary: "Old draft summary" })
      : new Response("Old draft failed", { status: 500 }));
    await Bun.sleep(0);
  });

  expect(stored()).toMatchObject({ stage: "review", brief: { name: saved.name }, rules: saved.rules });
});

test("shares the typed library token with the processor", async () => {
  const authorizations: (string | null)[] = [];
  stubFetch(async (input, init) => {
    if (String(input) === "/api/mode") return Response.json({ demo: false });
    if (String(input).startsWith("/api/playbooks")) {
      authorizations.push(new Headers(init?.headers).get("authorization"));
      return Response.json({ playbooks: [] });
    }
    if (String(input) === "/api/processing/playbooks") return Response.json([]);
    if (String(input) === "/api/reviews") {
      authorizations.push(new Headers(init?.headers).get("authorization"));
      return Response.json([]);
    }
    throw new Error(`Unexpected request ${input}`);
  });
  const entry = "../../frontend/index.tsx?library-token";
  await act(async () => { await import(entry); });
  await act(() => button("My Playbooks").click());
  await settle();

  const token = root().querySelector<HTMLInputElement>("#library-token");
  if (!token) throw new Error("Missing token field");
  expect(button("Open library").disabled).toBe(true);
  await act(() => {
    token.focus();
    token.value = " typed-token ";
    token.dispatchEvent(new win.Event("input", { bubbles: true }));
  });
  expect(button("Open library").disabled).toBe(false);
  await act(() => button("Open library").click());
  expect(authorizations).toEqual(["Bearer typed-token"]);
  await act(() => button("Process & Redline").click());
  expect(authorizations).toEqual(["Bearer typed-token", "Bearer typed-token"]);
});

test("opens in visitor mode and switches to admin access only when an optional token is submitted", async () => {
  const requests: [string, string | null][] = [];
  stubFetch(async (input, init) => {
    if (String(input) === "/api/mode") return Response.json({ demo: false });
    if (String(input) === "/api/settings/status") return Response.json({ serverKeyConfigured: false });
    requests.push([String(input), new Headers(init?.headers).get("authorization")]);
    return Response.json([]);
  });
  const entry = "../../frontend/index.tsx?processor-token";
  await act(async () => { await import(entry); });
  await act(() => button("Process & Redline").click());
  expect(requests).toEqual([
    ["/api/processing/playbooks", null],
    ["/api/reviews", null],
  ]);
  expect(root().textContent).toContain("Showing your uploads only");
  expect(root().textContent).toContain("Admin token (optional) - shows all reviews");

  const token = root().querySelector<HTMLInputElement>('#processor-token[type="password"]');
  if (!token) throw new Error("Missing processor token field");
  await act(() => {
    token.value = " processor-secret ";
    token.dispatchEvent(new win.Event("input", { bubbles: true }));
  });
  expect(requests).toHaveLength(2);
  await act(() => button("Enable admin access").click());
  expect(requests.slice(2)).toEqual([
    ["/api/processing/playbooks", null],
    ["/api/reviews", "Bearer processor-secret"],
  ]);
  expect(root().textContent).toContain("Admin: all reviews");
  expect(JSON.stringify(Object.values(win.localStorage))).not.toContain("processor-secret");
  await act(() => button("Forget access token").click());
  expect(requests.slice(4)).toEqual([
    ["/api/processing/playbooks", null],
    ["/api/reviews", null],
  ]);
  expect(root().textContent).toContain("Showing your uploads only");
});

test("loads a Demo Hub fixture in visitor mode and uploads it with session and admin headers", async () => {
  const settings = saveOpenRouterSettings({ apiKey: "test-key", model: "test-model" });
  const requests: { path: string; init?: RequestInit }[] = [];
  stubFetch(async (input, init) => {
    const path = String(input);
    if (path === "/api/mode") return Response.json({ demo: false });
    if (path === "/api/settings/status") return Response.json({ serverKeyConfigured: false });
    requests.push({ path, init });
    if (path === "/api/demo/fixtures/small.docx") return new Response("Sample document");
    if (init?.method === "POST") return Response.json({ reviewId: queuedReview.id });
    return Response.json([]);
  });
  const entry = "../../frontend/index.tsx?processor-demo-fixture";
  await act(async () => { await import(entry); });
  await act(() => button("Load Clean NDA →").click());
  await settle();
  const fixture = requests.find(({ path }) => path === "/api/demo/fixtures/small.docx");
  expect(fixture).toBeDefined();
  expect(new Headers(fixture?.init?.headers).get("authorization")).toBeNull();
  expect(root().textContent).toContain("small.docx");
  expect(requests.some(({ path }) => path === "/api/reviews")).toBe(true);

  const token = root().querySelector<HTMLInputElement>("#processor-token");
  if (!token) throw new Error("Missing processor token field");
  await act(() => {
    token.value = "test-admin";
    token.dispatchEvent(new win.Event("input", { bubbles: true }));
  });
  await act(() => button("Enable admin access").click());
  await act(() => button("Submit for Processing").click());
  await settle();

  const upload = requests.find(({ path, init }) => path === "/api/reviews" && init?.method === "POST");
  const headers = new Headers(upload?.init?.headers);
  expect(headers.get("authorization")).toBe("Bearer test-admin");
  expect(headers.get("x-session-id")).toBe(getSessionId());
  expect(headers.get("x-openrouter-api-key")).toBe(settings.apiKey);
  expect(headers.get("x-openrouter-model")).toBe(settings.model);
  const form = upload?.init?.body;
  expect(form instanceof FormData && form.get("file")).toMatchObject({ name: "small.docx" });
  expect(getClientLogs().map(({ event }) => event)).toContain("processor.upload.queued");
});

test("explains a rejected admin token", async () => {
  stubFetch(async (input) => String(input) === "/api/reviews"
    ? new Response(null, { status: 401 })
    : Response.json([]));
  await mountProcessor();
  await settle();
  expect(root().querySelector('[role="alert"]')?.textContent).toContain("Admin access token was rejected");
});

test("lists and uploads reviews without a token after the initial request establishes the visitor session", async () => {
  const firstList = Promise.withResolvers<Response>();
  const requests: [string, string | null, string | null][] = [];
  stubFetch(async (input, init) => {
    if (String(input) !== "/api/reviews") return Response.json([]);
    const headers = new Headers(init?.headers);
    requests.push([init?.method ?? "GET", headers.get("authorization"), headers.get("x-session-id")]);
    if (requests.length === 1) return firstList.promise;
    if (init?.method === "POST") return Response.json({ reviewId: queuedReview.id }, { status: 202 });
    return Response.json([{ ...queuedReview, status: "done", outcome: "skipped_non_agreement" }]);
  });

  await mountProcessor("");
  const session = getSessionId();
  expect(requests).toEqual([["GET", null, session]]);
  await act(() => chooseProcessorFile(queuedReview.file_name));
  expect(button("Submit for Processing").disabled).toBe(true);
  expect(button("Refresh").disabled).toBe(true);
  await act(async () => {
    firstList.resolve(Response.json([]));
    await Bun.sleep(0);
  });

  await act(() => button("Submit for Processing").click());
  await settle();
  expect(requests).toEqual([["GET", null, session], ["POST", null, session], ["GET", null, session]]);
  expect(root().textContent).toContain(queuedReview.file_name);
  expect(root().textContent).toContain("Skipped (Non-Agreement)");
});

test("authorizes review listing, upload, and detail polling", async () => {
  const detail = Promise.withResolvers<void>();
  const requests: [string, string, string | null][] = [];
  let uploaded = false;
  stubFetch(async (input, init) => {
    const path = String(input);
    if (path === "/api/processing/playbooks") return Response.json([]);
    requests.push([path, init?.method ?? "GET", new Headers(init?.headers).get("authorization")]);
    if (path === "/api/reviews/review-1") {
      detail.resolve();
      return Response.json({ ...queuedReview, status: "done", outcome: "skipped_non_agreement" });
    }
    if (init?.method === "POST") {
      uploaded = true;
      return Response.json({ reviewId: queuedReview.id }, { status: 202 });
    }
    return Response.json(uploaded ? [queuedReview] : []);
  });

  await mountProcessor();
  await act(() => chooseProcessorFile(queuedReview.file_name));
  await act(() => button("Submit for Processing").click());
  await settle();
  expect(requests).toContainEqual(["/api/reviews", "GET", "Bearer test-token"]);
  expect(requests).toContainEqual(["/api/reviews", "POST", "Bearer test-token"]);
  await act(async () => {
    await Promise.race([detail.promise, Bun.sleep(2000)]);
    await Bun.sleep(0);
  });
  expect(requests).toContainEqual(["/api/reviews/review-1", "GET", "Bearer test-token"]);
  expect(requests.every(([, , authorization]) => authorization === "Bearer test-token")).toBe(true);
  expect(root().textContent).toContain("Skipped (Non-Agreement)");
});

test("uses authenticated object URLs for artifacts and revokes them on selection change and unmount", async () => {
  const reviews: ReviewRecord[] = [
    { ...queuedReview, status: "done", outcome: "redlined" },
    { ...queuedReview, id: "review-2", file_name: "second.pdf", status: "done", outcome: "redlined" },
  ];
  const requests: [string, string | null][] = [];
  stubFetch(async (input, init) => {
    const path = String(input);
    if (path === "/api/processing/playbooks") return Response.json([]);
    if (path === "/api/reviews") return Response.json(reviews);
    requests.push([path, new Headers(init?.headers).get("authorization")]);
    const pdf = path.endsWith("/preview.pdf");
    return new Response(path, { headers: { "content-type": pdf ? "application/pdf" : "application/vnd.openxmlformats-officedocument.wordprocessingml.document" } });
  });

  let nextUrl = 0;
  const createUrl = spyOn(URL, "createObjectURL").mockImplementation(() => `blob:http://localhost/${++nextUrl}`);
  const revokeUrl = spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  const links = () => ({
    docx: root().querySelector("a[download]")?.getAttribute("href") ?? "",
    pdf: root().querySelector('a[target="_blank"]')?.getAttribute("href") ?? "",
  });
  try {
    await mountProcessor();
    await settle();
    await settle();
    expect(requests).toContainEqual(["/api/reviews/review-1/docx", "Bearer test-token"]);
    expect(requests).toContainEqual(["/api/reviews/review-1/preview.pdf", "Bearer test-token"]);
    const first = links();
    expect(first.docx).toStartWith("blob:");
    expect(first.pdf).toStartWith("blob:");
    await act(() => button("Show Inline PDF").click());
    expect(root().querySelector("iframe")?.getAttribute("src")).toBe(first.pdf);

    const secondRow = root().querySelectorAll<HTMLButtonElement>(".pb-review-row")[1];
    if (!secondRow) throw new Error("Missing second review");
    await act(() => secondRow.click());
    await settle();
    expect(revokeUrl).toHaveBeenCalledWith(first.docx);
    expect(revokeUrl).toHaveBeenCalledWith(first.pdf);
    expect(root().querySelector("iframe")).toBeNull();
    const second = links();
    expect(second.docx).toStartWith("blob:");
    expect(second.pdf).toStartWith("blob:");
    expect(second).not.toEqual(first);
    expect(requests).toContainEqual(["/api/reviews/review-2/docx", "Bearer test-token"]);
    expect(requests).toContainEqual(["/api/reviews/review-2/preview.pdf", "Bearer test-token"]);

    await act(() => render(null, root()));
    expect(revokeUrl).toHaveBeenCalledWith(second.docx);
    expect(revokeUrl).toHaveBeenCalledWith(second.pdf);
    expect(revokeUrl).toHaveBeenCalledTimes(4);
  } finally {
    createUrl.mockRestore();
    revokeUrl.mockRestore();
  }
});

test("reports an unavailable PDF preview renderer", async () => {
  stubFetch(async (input) => {
    switch (String(input)) {
      case "/api/reviews":
        return Response.json([{ ...queuedReview, status: "done", outcome: "redlined" }]);
      case "/api/reviews/review-1/preview.pdf":
        return Response.json({ error: "preview renderer unavailable" }, { status: 503 });
      default:
        return Response.json([]);
    }
  });
  await mountProcessor();
  await settle();
  await settle();
  expect(root().querySelector('[role="alert"]')?.textContent).toContain("PDF preview renderer is unavailable");
});

test("reports catalog failures and retries without disabling auto-detect", async () => {
  let catalogRequests = 0;
  stubFetch(async (input) => {
    if (String(input) === "/api/reviews") return Response.json([]);
    if (String(input) !== "/api/processing/playbooks") throw new Error(`Unexpected request ${input}`);
    catalogRequests++;
    if (catalogRequests === 1) return new Response(null, { status: 503 });
    if (catalogRequests === 2) throw new TypeError("Network unavailable");
    return Response.json([{ id: "nda", title: "NDA" }]);
  });

  await mountProcessor();
  await settle();
  const selector = root().querySelector("#processor-playbook");
  expect(selector?.querySelector('option[value=""]')?.textContent).toContain("Auto-Detect");
  expect(root().textContent).toContain("Could not load playbook catalog");
  expect(root().textContent).toContain("503");

  await act(() => button("Retry catalog").click());
  await settle();
  expect(root().textContent).toContain("Network unavailable");
  expect(selector?.querySelector<HTMLOptionElement>('option[value=""]')?.disabled).toBe(false);

  await act(() => button("Retry catalog").click());
  await settle();
  expect(selector?.querySelector('option[value="nda"]')?.textContent).toBe("NDA");
  expect(root().textContent).not.toContain("Could not load playbook catalog");
  expect(catalogRequests).toBe(3);
});

test("ignores a stale queue snapshot received after an upload refresh", async () => {
  const initialSnapshot = Promise.withResolvers<Response>();
  let reads = 0;
  stubFetch(async (input, init) => {
    if (String(input) === "/api/processing/playbooks") return Response.json([]);
    if (String(input) !== "/api/reviews") throw new Error(`Unexpected request ${input}`);
    if (init?.method === "POST") return Response.json({ reviewId: queuedReview.id });
    return ++reads === 1 ? initialSnapshot.promise : Response.json([queuedReview]);
  });

  await mountProcessor();
  await act(() => chooseProcessorFile(queuedReview.file_name));
  await act(() => button("Submit for Processing").click());
  await settle();
  expect(root().textContent).toContain("Recent Reviews (1)");

  initialSnapshot.resolve(Response.json([]));
  await settle();
  expect(root().textContent).toContain("Recent Reviews (1)");
  expect(root().querySelector('.pb-review-row[aria-current="true"]')?.textContent).toContain(queuedReview.file_name);
});

test("locks the file picker during upload and clears the completed selection", async () => {
  const upload = Promise.withResolvers<Response>();
  let uploadStarted = false;
  stubFetch(async (input, init) => {
    if (String(input) === "/api/processing/playbooks") return Response.json([]);
    if (String(input) !== "/api/reviews") throw new Error(`Unexpected request ${input}`);
    if (init?.method === "POST") {
      uploadStarted = true;
      return upload.promise;
    }
    return Response.json([]);
  });

  await mountProcessor();
  await act(() => chooseProcessorFile("uploading.pdf"));
  await act(() => button("Submit for Processing").click());
  expect(uploadStarted).toBe(true);
  expect(processorFile().disabled).toBe(true);
  expect(processorFile().files[0]?.name).toBe("uploading.pdf");

  upload.resolve(Response.json({ reviewId: queuedReview.id }));
  await settle();
  expect(processorFile().disabled).toBe(false);
  expect(processorFile().files.length).toBe(0);
  expect(button("Submit for Processing").disabled).toBe(true);
});

test("recovers an accepted upload when queue refreshes fail", async () => {
  const retry = Promise.withResolvers<void>();
  const recovery = Promise.withResolvers<void>();
  let reads = 0;
  let uploads = 0;
  stubFetch(async (input, init) => {
    if (String(input) === "/api/processing/playbooks") return Response.json([]);
    if (String(input) !== "/api/reviews") throw new Error(`Unexpected request ${input}`);
    if (init?.method === "POST") {
      uploads++;
      return Response.json({ reviewId: queuedReview.id }, { status: 202 });
    }
    switch (++reads) {
      case 1:
        return Response.json([]);
      case 2:
        return new Response(null, { status: 503 });
      case 3:
        retry.resolve();
        throw new TypeError("Network interrupted");
      default:
        recovery.resolve();
        return Response.json([
          { ...queuedReview, id: "previous", file_name: "previous.pdf", status: "done" },
          { ...queuedReview, status: "done" },
        ]);
    }
  });

  await mountProcessor();
  await act(() => chooseProcessorFile(queuedReview.file_name));
  await act(() => button("Submit for Processing").click());
  await settle();
  expect(root().textContent).toContain("Could not refresh reviews");
  expect(root().textContent).toContain("Upload accepted");

  await act(async () => { await retry.promise; await Bun.sleep(0); });
  expect(root().textContent).toContain("Network interrupted");
  await act(async () => { await recovery.promise; await Bun.sleep(0); });
  expect(root().textContent).not.toContain("Could not refresh reviews");
  expect(root().textContent).not.toContain("Upload accepted");
  expect(root().querySelector('.pb-review-row[aria-current="true"]')?.textContent).toContain(queuedReview.file_name);
  expect(uploads).toBe(1);
}, 8_000);
