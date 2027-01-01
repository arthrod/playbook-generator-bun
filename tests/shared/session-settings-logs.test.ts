import "../../backend/bun_shim.ts";
import { describe, expect, test } from "bun:test";
import {
  clearSessionLogs,
  getSessionLogs,
  recordSessionLog,
  redactSecrets,
  SessionLogStore,
} from "../../src/server/session-logs.ts";
import {
  clearReviewRuntimeContext,
  getReviewRuntimeContext,
  setReviewRuntimeContext,
} from "../../src/server/runtime-context.ts";

async function getAppFetch() {
  const mod = await import("../../backend/index.http.tsx");
  return mod.default;
}

describe("Session-Exclusive Logs, OpenRouter BYOK Settings & Demo Fixtures", () => {
  test("SessionLogStore strictly isolates Session A from Session B and redacts secrets", () => {
    const store = new SessionLogStore();
    const sidA = "session_alpha_12345";
    const sidB = "session_beta_67890";

    store.record(sidA, "info", "api.extract.start using sk-or-v1-supersecretkey999", {
      apiKey: "sk-or-v1-supersecretkey999",
      authorization: "Bearer sk-or-v1-anothersecret123",
      intent: "full_playbook",
    });
    store.record(sidB, "warn", "review.failed", { reason: "timeout" });

    const logsA = store.list(sidA);
    const logsB = store.list(sidB);

    expect(logsA).toHaveLength(1);
    expect(logsB).toHaveLength(1);
    expect(logsA[0]!.event).not.toContain("sk-or-v1-");
    expect(logsA[0]!.event).toContain("[REDACTED]");
    expect(logsA[0]!.detail?.apiKey).toBe("[REDACTED]");
    expect(logsA[0]!.detail?.authorization).toBe("[REDACTED]");
    expect(logsA[0]!.detail?.intent).toBe("full_playbook");
    expect(logsB[0]!.event).toBe("review.failed");
    expect(JSON.stringify(logsB)).not.toContain("full_playbook");

    store.clear(sidA);
    expect(store.list(sidA)).toHaveLength(0);
    expect(store.list(sidB)).toHaveLength(1);
  });

  test("redactSecrets recursively scrubs nested keys and bearer tokens", () => {
    const scrubbed = redactSecrets({
      nested: {
        token: "secret-val",
        message: "Failed with Bearer abcdefghijk12345 and sk-or-v1-mykey12345678",
      },
    }) as { nested: { token: string; message: string } };
    expect(scrubbed.nested.token).toBe("[REDACTED]");
    expect(scrubbed.nested.message).not.toContain("abcdefghijk12345");
    expect(scrubbed.nested.message).not.toContain("sk-or-v1-");
  });

  test("GET/DELETE /api/session/logs enforces X-Session-Id and isolates sessions", async () => {
    const appFetch = await getAppFetch();
    const sid1 = "sess_http_iso_111111";
    const sid2 = "sess_http_iso_222222";
    clearSessionLogs(sid1);
    clearSessionLogs(sid2);

    const missing = await appFetch(new Request("http://localhost/api/session/logs"));
    expect(missing.status).toBe(400);

    recordSessionLog(sid1, "info", "demo.event.one", { file: "small.docx" });
    recordSessionLog(sid2, "info", "demo.event.two", { file: "other.docx" });

    const res1 = await appFetch(
      new Request("http://localhost/api/session/logs", {
        headers: { "X-Session-Id": sid1 },
      }),
    );
    expect(res1.status).toBe(200);
    const body1 = (await res1.json()) as {
      sessionId: string;
      count: number;
      entries: { event: string }[];
    };
    expect(body1.sessionId).toBe(sid1);
    expect(body1.count).toBe(1);
    expect(body1.entries[0]!.event).toBe("demo.event.one");
    expect(JSON.stringify(body1)).not.toContain("demo.event.two");

    const del1 = await appFetch(
      new Request("http://localhost/api/session/logs", {
        method: "DELETE",
        headers: { "X-Session-Id": sid1 },
      }),
    );
    expect(del1.status).toBe(200);
    expect(getSessionLogs(sid1)).toHaveLength(0);
    expect(getSessionLogs(sid2)).toHaveLength(1);
    clearSessionLogs(sid2);
  });

  test("GET /api/settings/status returns safe status without leaking any API key", async () => {
    const appFetch = await getAppFetch();
    const res = await appFetch(new Request("http://localhost/api/settings/status"));
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain("sk-or-v1-");
    const json = JSON.parse(text) as {
      serverKeyConfigured: boolean;
      defaultModel: string;
      fallbackModels: string[];
    };
    expect(typeof json.serverKeyConfigured).toBe("boolean");
    expect(typeof json.defaultModel).toBe("string");
    expect(Array.isArray(json.fallbackModels)).toBe(true);
  });

  test("GET /api/demo/fixtures/:name serves whitelisted DOCX fixtures and rejects unknown names", async () => {
    const appFetch = await getAppFetch();
    for (const name of ["lp-side-letter.docx", "vendor-ai-terms.docx", "small.docx", "counterparty-redlined.docx", "not-legal.docx"]) {
      const res = await appFetch(new Request(`http://localhost/api/demo/fixtures/${name}`));
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type") ?? "").toContain("wordprocessingml.document");
      const bytes = new Uint8Array(await res.arrayBuffer());
      expect(bytes.byteLength).toBeGreaterThan(500);
    }

    const bad = await appFetch(new Request("http://localhost/api/demo/fixtures/../../.env"));
    expect(bad.status).toBe(404);
  });

  test("ephemeral ReviewRuntimeContext stores and wipes BYOK credentials in memory only", () => {
    const reviewId = "rev-byok-test-1";
    setReviewRuntimeContext(reviewId, {
      sessionId: "sess_byok_12345",
      apiKey: "sk-or-v1-ephemeral-test-key",
      model: "openai/gpt-4o-mini",
    });
    const ctx = getReviewRuntimeContext(reviewId);
    expect(ctx?.apiKey).toBe("sk-or-v1-ephemeral-test-key");
    expect(ctx?.model).toBe("openai/gpt-4o-mini");
    expect(ctx?.sessionId).toBe("sess_byok_12345");

    clearReviewRuntimeContext(reviewId);
    expect(getReviewRuntimeContext(reviewId)).toBeUndefined();
  });
});
