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

  test("GET/DELETE /api/session/logs binds X-Session-Id to the visitor cookie", async () => {
    const appFetch = await getAppFetch();
    const sharedTab = "sess_http_iso_shared_tab";

    const missing = await appFetch(new Request("http://localhost/api/session/logs"));
    expect(missing.status).toBe(400);

    const first = await appFetch(new Request("http://localhost/api/session/logs", {
      headers: { "X-Session-Id": sharedTab },
    }));
    expect(first.status).toBe(200);
    const cookieA = first.headers.get("set-cookie")?.match(/pg_sid=([A-Za-z0-9_-]{43})/)?.[1];
    expect(cookieA).toBeTruthy();

    const recorded = await appFetch(new Request("http://localhost/api/obfuscation/templates/obf-bidi-cap/download", {
      headers: { "X-Session-Id": sharedTab, cookie: `pg_sid=${cookieA}` },
    }));
    expect(recorded.status).toBe(403);

    const own = await appFetch(new Request("http://localhost/api/session/logs", {
      headers: { "X-Session-Id": sharedTab, cookie: `pg_sid=${cookieA}` },
    }));
    expect(own.status).toBe(200);
    const ownBody = (await own.json()) as { sessionId: string; entries: { event: string }[] };
    expect(ownBody.sessionId).toBe(sharedTab);
    expect(ownBody.entries.length).toBeGreaterThan(0);

    const strangerNoCookie = await appFetch(new Request("http://localhost/api/session/logs", {
      headers: { "X-Session-Id": sharedTab },
    }));
    expect(strangerNoCookie.status).toBe(200);
    expect(((await strangerNoCookie.json()) as { entries: unknown[] }).entries).toEqual([]);
    const cookieB = strangerNoCookie.headers.get("set-cookie")?.match(/pg_sid=([A-Za-z0-9_-]{43})/)?.[1];
    expect(cookieB).toBeTruthy();
    expect(cookieB).not.toBe(cookieA);

    const strangerRead = await appFetch(new Request("http://localhost/api/session/logs", {
      headers: { "X-Session-Id": sharedTab, cookie: `pg_sid=${cookieB}` },
    }));
    expect(((await strangerRead.json()) as { entries: unknown[] }).entries).toEqual([]);

    const strangerDelete = await appFetch(new Request("http://localhost/api/session/logs", {
      method: "DELETE",
      headers: { "X-Session-Id": sharedTab, cookie: `pg_sid=${cookieB}` },
    }));
    expect(strangerDelete.status).toBe(200);

    const stillThere = await appFetch(new Request("http://localhost/api/session/logs", {
      headers: { "X-Session-Id": sharedTab, cookie: `pg_sid=${cookieA}` },
    }));
    expect(((await stillThere.json()) as { entries: unknown[] }).entries.length).toBe(ownBody.entries.length);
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
