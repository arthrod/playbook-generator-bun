import { expect, test } from "bun:test";
import { Window } from "happy-dom";
import { h, render } from "preact";
import { act } from "preact/test-utils";
import {
  foldModelCalls,
  ModelTranscriptPanel,
  openModelTranscript,
  stepLabel,
} from "../../frontend/transcript.tsx";

const playbookPrompt = "PLAYBOOK pb-fund-side-letter\nRule sl-mfn-scope: limit MFN to equal or smaller commitments.";

function entry(seq: number, event: string, detail: Record<string, unknown>) {
  return { seq, timestamp: new Date(1_700_000_000_000 + seq).toISOString(), event, detail };
}

const REQUEST = entry(1, "model.request", {
  callId: 7,
  reviewId: "rev-aaaaaaaa-1",
  model: "test/model",
  schema: "EditOps",
  messages: [
    { role: "system", content: "You are a contract reviewer." },
    { role: "user", content: playbookPrompt },
  ],
});
const RESPONSE = entry(2, "model.response", {
  callId: 7,
  reviewId: "rev-aaaaaaaa-1",
  model: "test/model",
  content: '{"ops":[{"op":"replace","anchor":"any more favorable term"}]}',
  finishReason: "stop",
  usage: { prompt_tokens: 812, completion_tokens: 64 },
  durationMs: 2300,
});
const OTHER = entry(3, "model.request", { callId: 8, reviewId: "rev-bbbbbbbb-2", schema: "ReviewSummary", messages: [] });

test("folds request and reply entries into one call per callId", () => {
  const calls = foldModelCalls([REQUEST, entry(9, "review.queued", {}), RESPONSE]);
  expect([...calls.keys()]).toEqual([7]);
  expect(calls.get(7)).toMatchObject({
    schema: "EditOps",
    reviewId: "rev-aaaaaaaa-1",
    reply: '{"ops":[{"op":"replace","anchor":"any more favorable term"}]}',
    durationMs: 2300,
  });
  expect(calls.get(7)?.messages[1]?.content).toBe(playbookPrompt);
  expect(stepLabel("EditOps")).toBe("Review clauses against the playbook");
  expect(stepLabel(null)).toBe("Model call");
});

test("the panel opens on demand, polls with ?after, and shows the full prompt and reply live", async () => {
  const win = new Window({ url: "http://localhost/" });
  const root = win.document.createElement("div");
  win.document.body.append(root);
  const originals = { window: globalThis.window, document: globalThis.document, fetch: globalThis.fetch };
  const requested: string[] = [];
  let batch = 0;
  try {
    Object.assign(globalThis, { window: win, document: win.document });
    globalThis.fetch = (async (input: string | URL) => {
      requested.push(String(input));
      batch++;
      const entries = batch === 1 ? [REQUEST, OTHER] : batch === 2 ? [RESPONSE] : [];
      return Response.json({ entries });
    }) as typeof fetch;

    await act(() => render(h(ModelTranscriptPanel, {}), root as unknown as HTMLElement));
    expect(root.querySelector("[data-testid='model-transcript']")).toBeNull();

    await act(() => openModelTranscript("rev-aaaaaaaa-1"));
    await act(async () => { await Bun.sleep(0); });
    const panel = root.querySelector("[data-testid='model-transcript']");
    expect(panel?.textContent).toContain("Review clauses against the playbook");
    expect(panel?.textContent).toContain("Waiting for model");
    expect(panel?.textContent).toContain(playbookPrompt);
    expect(panel?.textContent).not.toContain("Write the reviewer summary");

    await act(async () => { await Bun.sleep(1_600); });
    expect(requested[0]).toBe("/api/session/logs?after=0");
    expect(requested[1]).toBe("/api/session/logs?after=3");
    expect(panel?.textContent).toContain('{"ops":[{"op":"replace","anchor":"any more favorable term"}]}');
    expect(panel?.textContent).toContain("812 in / 64 out tokens");
    expect(panel?.textContent).toContain("2.3 s");

    const showAll = [...root.querySelectorAll("button")].find((b) => b.textContent === "Show all");
    await act(() => showAll?.click());
    expect(root.textContent).toContain("Write the reviewer summary");

    const close = [...root.querySelectorAll("button")].find((b) => b.textContent === "Close");
    await act(() => close?.click());
    expect(root.querySelector("[data-testid='model-transcript']")).toBeNull();
  } finally {
    await act(() => render(null, root as unknown as HTMLElement));
    Object.assign(globalThis, originals);
    await win.happyDOM.close();
  }
});
