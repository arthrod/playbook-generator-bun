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

// Fake key-shaped strings built at runtime so secret scanners do not flag the fixture.
const FAKE_KEY_PREFIX = ["sk", "or", "v1"].join("-") + "-";

describe("Session-Exclusive Logs, OpenRouter BYOK Settings & Demo Fixtures", () => {
  test("SessionLogStore strictly isolates Session A from Session B and redacts secrets", () => {
    const store = new SessionLogStore();
    const sidA = "session_alpha_12345";
    const sidB = "session_beta_67890";

    store.record(sidA, "info", `api.extract.start using ${FAKE_KEY_PREFIX}fixture1notarealkey`, {
      apiKey: FAKE_KEY_PREFIX + "fixture1notarealkey",
      authorization: `Bearer ${FAKE_KEY_PREFIX}fixture2notarealkey`,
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
        message: `Failed with Bearer abcdefghijk12345 and ${FAKE_KEY_PREFIX}fixture3notarealkey`,
      },
    }) as { nested: { token: string; message: string } };
    expect(scrubbed.nested.token).toBe("[REDACTED]");
    expect(scrubbed.nested.message).not.toContain("abcdefghijk12345");
    expect(scrubbed.nested.message).not.toContain("sk-or-v1-");
  });

  test("GET/DELETE /api/session/logs enforces X-Session-Id and isolates sessions", async () => {
    const { sessionLogKeyFor } = await import("../../src/server/review-access.ts");
    const appFetch = await getAppFetch();
    const visitor = "v".repeat(43);
    const cookie = `pg_sid=${visitor}`;
    const sid1 = "sess_http_iso_111111";
    const sid2 = "sess_http_iso_222222";
    const key1 = sessionLogKeyFor(visitor, sid1)!;
    const key2 = sessionLogKeyFor(visitor, sid2)!;
    clearSessionLogs(key1);
    clearSessionLogs(key2);

    const missing = await appFetch(new Request("http://localhost/api/session/logs", { headers: { cookie } }));
    expect(missing.status).toBe(400);

    recordSessionLog(key1, "info", "demo.event.one", { file: "small.docx" });
    recordSessionLog(key2, "info", "demo.event.two", { file: "other.docx" });

    const res1 = await appFetch(
      new Request("http://localhost/api/session/logs", {
        headers: { "X-Session-Id": sid1, cookie },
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
        headers: { "X-Session-Id": sid1, cookie },
      }),
    );
    expect(del1.status).toBe(200);
    expect(getSessionLogs(key1)).toHaveLength(0);
    expect(getSessionLogs(key2)).toHaveLength(1);
    clearSessionLogs(key2);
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
    for (const name of ["small.docx", "counterparty-redlined.docx", "not-legal.docx"]) {
      const res = await appFetch(new Request(`http://localhost/api/demo/fixtures/${name}`));
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type") ?? "").toContain("wordprocessingml.document");
      const bytes = new Uint8Array(await res.arrayBuffer());
      expect(bytes.byteLength).toBeGreaterThan(500);
    }

    // Single-segment names reach the route; "../" paths would be normalized away
    // by URL parsing and never test the allowlist.
    for (const name of ["missing.docx", ".env", "constructor", "__proto__"]) {
      const bad = await appFetch(new Request(`http://localhost/api/demo/fixtures/${name}`));
      expect(bad.status).toBe(404);
      expect(await bad.json()).toEqual({ error: "unknown demo fixture" });
    }
  });

  test("POST /api/settings/test is rate-limited like the other model routes", async () => {
    const mod = await import("../../backend/index.http.tsx");
    expect(mod.MODEL_ROUTE_PATHS).toContain("/api/settings/test");
  });

  test("POST /api/settings/test strips the exact BYOK key from upstream errors in the response and the log", async () => {
    const oddKey = "byok-custom-format-0042-zz";
    const upstream = Bun.serve({
      port: 0,
      fetch() {
        return Response.json({ error: { message: `Invalid key ${oddKey}` } }, { status: 401 });
      },
    });
    const savedBase = process.env.OPENROUTER_BASE_URL;
    process.env.OPENROUTER_BASE_URL = `http://127.0.0.1:${upstream.port}/v1`;
    const sessionId = "session_settings_test_0042";
    try {
      const appFetch = await getAppFetch();
      const res = await appFetch(
        new Request("http://localhost/api/settings/test", {
          method: "POST",
          headers: { "x-openrouter-api-key": oddKey, "x-session-id": sessionId },
        }),
      );
      expect(res.status).toBe(400);
      const text = await res.text();
      expect(text).not.toContain(oddKey);
      expect(text).toContain("[REDACTED]");
      expect(JSON.stringify(getSessionLogs(sessionId))).not.toContain(oddKey);
    } finally {
      clearSessionLogs(sessionId);
      if (savedBase === undefined) delete process.env.OPENROUTER_BASE_URL;
      else process.env.OPENROUTER_BASE_URL = savedBase;
      upstream.stop(true);
    }
  });

  test("ephemeral ReviewRuntimeContext stores and wipes BYOK credentials in memory only", () => {
    const reviewId = "rev-byok-test-1";
    setReviewRuntimeContext(reviewId, {
      sessionId: "sess_byok_12345",
      apiKey: FAKE_KEY_PREFIX + "fixture0notarealkey",
      model: "openai/gpt-4o-mini",
    });
    const ctx = getReviewRuntimeContext(reviewId);
    expect(ctx?.apiKey).toBe(FAKE_KEY_PREFIX + "fixture0notarealkey");
    expect(ctx?.model).toBe("openai/gpt-4o-mini");
    expect(ctx?.sessionId).toBe("sess_byok_12345");

    clearReviewRuntimeContext(reviewId);
    expect(getReviewRuntimeContext(reviewId)).toBeUndefined();
  });
});
