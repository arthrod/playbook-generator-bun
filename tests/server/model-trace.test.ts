import "../../backend/bun_shim.ts";
import { expect, it } from "bun:test";
import { createOpenRouterClient } from "../../src/llm/client.ts";
import { withModelTrace } from "../../src/server/model-trace.ts";
import { clearSessionLogs, getSessionLogs, SessionLogStore } from "../../src/server/session-logs.ts";

function completionServer(content: string, status = 200) {
  return Bun.serve({
    port: 0,
    fetch() {
      if (status !== 200) return Response.json({ error: { message: "upstream exploded" } }, { status });
      return Response.json({
        id: "c1",
        object: "chat.completion",
        created: 0,
        model: "test/model",
        choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
        usage: { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18 },
      });
    },
  });
}

it("records the exact request and reply of every model call made inside a trace", async () => {
  const longPlaybook = "Rule 7: never accept uncapped liability. ".repeat(2_000);
  const reply = JSON.stringify({ ops: [{ op: "comment", anchor: "x" }] });
  const server = completionServer(reply);
  const key = "trace_session_key_0001";
  clearSessionLogs(key);
  try {
    const client = createOpenRouterClient({
      apiKey: "test-key-not-real",
      baseURL: `http://127.0.0.1:${server.port}/v1`,
      maxRetries: 0,
    });
    await withModelTrace({ sessionKey: key, reviewId: "rev-1" }, () =>
      client.chat.completions.create({
        model: "test/model",
        messages: [
          { role: "system", content: "You are a reviewer." },
          { role: "user", content: longPlaybook },
        ],
        response_format: {
          type: "json_schema",
          json_schema: { name: "EditOps", strict: true, schema: { type: "object" } },
        },
      }),
    );
    const entries = getSessionLogs(key);
    const request = entries.find((e) => e.event === "model.request");
    const response = entries.find((e) => e.event === "model.response");
    expect(request?.detail).toMatchObject({
      model: "test/model",
      schema: "EditOps",
      reviewId: "rev-1",
      messages: [
        { role: "system", content: "You are a reviewer." },
        { role: "user", content: longPlaybook },
      ],
    });
    expect(response?.detail).toMatchObject({
      content: reply,
      finishReason: "stop",
      usage: { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18 },
      reviewId: "rev-1",
    });
    expect(response?.detail?.callId).toBe(request?.detail?.callId);
    expect(typeof response?.detail?.durationMs).toBe("number");
  } finally {
    clearSessionLogs(key);
    server.stop(true);
  }
});

it("records a model error and nothing outside a trace", async () => {
  const server = completionServer("", 500);
  const key = "trace_session_key_0002";
  clearSessionLogs(key);
  try {
    const client = createOpenRouterClient({
      apiKey: "test-key-not-real",
      baseURL: `http://127.0.0.1:${server.port}/v1`,
      maxRetries: 0,
    });
    const call = () =>
      client.chat.completions.create({ model: "m", messages: [{ role: "user", content: "hi" }] });
    await expect(call()).rejects.toThrow();
    await expect(withModelTrace({ sessionKey: key }, call)).rejects.toThrow();
    const events = getSessionLogs(key).map((e) => e.event);
    expect(events).toEqual(["model.request", "model.error"]);
  } finally {
    clearSessionLogs(key);
    server.stop(true);
  }
});

it("keeps full entries but bounds each session by bytes, dropping the oldest", () => {
  const store = new SessionLogStore({ maxBytesPerSession: 50_000 });
  const sid = "bounded_session_0001";
  for (let i = 0; i < 10; i++) {
    store.record(sid, "info", "model.request", { i, content: "x".repeat(10_000) });
  }
  const kept = store.list(sid);
  expect(kept.length).toBeLessThan(10);
  expect(kept.at(-1)?.detail?.i).toBe(9);
  expect((kept.at(-1)?.detail?.content as string).length).toBe(10_000);
});

it("numbers entries so a client can fetch only what is new", () => {
  const store = new SessionLogStore();
  const sid = "cursor_session_0001";
  store.record(sid, "info", "a");
  store.record(sid, "info", "b");
  const [first, second] = store.list(sid);
  expect(second!.seq).toBeGreaterThan(first!.seq);
  expect(store.list(sid, first!.seq).map((e) => e.event)).toEqual(["b"]);
});

it("an API model route records its full exchange under the caller's session, readable with ?after", async () => {
  const { spyOn } = await import("bun:test");
  const { sessionLogKeyFor } = await import("../../src/server/review-access.ts");
  const appFetch = (await import("../../backend/index.http.tsx")).default;
  const server = completionServer("A residuals clause lets the recipient keep what it remembers.");
  const savedBase = process.env.OPENROUTER_BASE_URL;
  const savedKey = process.env.OPENROUTER_API_KEY;
  process.env.OPENROUTER_BASE_URL = `http://127.0.0.1:${server.port}/v1`;
  process.env.OPENROUTER_API_KEY = "test-key-not-real";
  const realNow = Date.now.bind(Date);
  const clock = spyOn(Date, "now").mockImplementation(() => realNow() + 7 * 24 * 3_600_000);
  const visitor = "w".repeat(43);
  const tab = "help_trace_tab_0001";
  const key = sessionLogKeyFor(visitor, tab)!;
  clearSessionLogs(key);
  try {
    const headers = { "content-type": "application/json", "x-session-id": tab, cookie: `pg_sid=${visitor}` };
    const res = await appFetch(new Request("http://localhost/api/help", {
      method: "POST",
      headers,
      body: JSON.stringify({ brief: { name: "NDA" }, question: "What is a residuals clause?" }),
    }));
    expect(res.status).toBe(200);
    const logs = (await (await appFetch(new Request("http://localhost/api/session/logs", { headers }))).json()) as {
      entries: { seq: number; event: string; detail?: Record<string, unknown> }[];
    };
    const request = logs.entries.find((e) => e.event === "model.request");
    const response = logs.entries.find((e) => e.event === "model.response");
    expect(JSON.stringify(request?.detail?.messages)).toContain("What is a residuals clause?");
    expect(response?.detail?.content).toBe("A residuals clause lets the recipient keep what it remembers.");
    const after = await appFetch(new Request(`http://localhost/api/session/logs?after=${request!.seq}`, { headers }));
    const newer = ((await after.json()) as { entries: { event: string }[] }).entries.map((e) => e.event);
    expect(newer).not.toContain("model.request");
    expect(newer).toContain("model.response");
  } finally {
    clock.mockRestore();
    clearSessionLogs(key);
    if (savedBase === undefined) delete process.env.OPENROUTER_BASE_URL;
    else process.env.OPENROUTER_BASE_URL = savedBase;
    if (savedKey === undefined) delete process.env.OPENROUTER_API_KEY;
    else process.env.OPENROUTER_API_KEY = savedKey;
    server.stop(true);
  }
});

it("model calls made while processing a review are tagged with the review ID", async () => {
  const { readFileSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { createRepos } = await import("../../src/db/repo/index.ts");
  const { FakeLlmProvider } = await import("../../src/llm/fake.ts");
  const { createReviewPipeline } = await import("../../src/pipeline/review-pipeline.ts");
  const { setReviewRuntimeContext, clearReviewRuntimeContext } = await import("../../src/server/runtime-context.ts");
  const server = completionServer("{}");
  const repos = createRepos(":memory:");
  const key = "review_trace_key_0001";
  clearSessionLogs(key);
  try {
    repos.playbooks.seedCatalog();
    const review = repos.reviews.create({ file_name: "small.docx", kind: "docx", selection_mode: "manual", playbook_id: "pb-universal-other" });
    repos.blobs.put(review.id, "input", new Uint8Array(readFileSync(join(import.meta.dir, "../../fixtures/small.docx"))));
    const client = createOpenRouterClient({ apiKey: "test-key-not-real", baseURL: `http://127.0.0.1:${server.port}/v1`, maxRetries: 0 });
    const llm = new FakeLlmProvider({ scriptedSummary: "Clean." });
    llm.reviewChunk = async () => {
      await client.chat.completions.create({ model: "m", messages: [{ role: "user", content: "chunk prompt" }] });
      return [];
    };
    setReviewRuntimeContext(review.id, { sessionId: key });
    await createReviewPipeline({ repos, llm, maxChunkTokens: 30_000 })(review.id);
    const tagged = getSessionLogs(key).filter((e) => e.event.startsWith("model."));
    expect(tagged.length).toBeGreaterThanOrEqual(2);
    expect(tagged.every((e) => e.detail?.reviewId === review.id)).toBe(true);
    clearReviewRuntimeContext(review.id);
  } finally {
    clearSessionLogs(key);
    repos.close();
    server.stop(true);
  }
});
