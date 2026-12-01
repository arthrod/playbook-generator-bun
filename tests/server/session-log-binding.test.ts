import "../../backend/bun_shim.ts";
import { expect, it } from "bun:test";

const appFetch = (await import("../../backend/index.http.tsx")).default;

function cookieFrom(res: Response): string {
  const value = res.headers.get("set-cookie")?.match(/pg_sid=([A-Za-z0-9_-]{43})/)?.[1];
  if (!value) throw new Error("expected a pg_sid cookie");
  return `pg_sid=${value}`;
}

async function logs(sessionId: string, cookie?: string, method = "GET") {
  return appFetch(
    new Request("http://localhost/api/session/logs", {
      method,
      headers: { "x-session-id": sessionId, ...(cookie ? { cookie } : {}) },
    }),
  );
}

it("binds server session logs to the browser's pg_sid cookie, not to X-Session-Id alone", async () => {
  const sessionId = "shared_session_id_0042";

  // Browser A records an event (settings/status test call logs nothing, so use a 400 path that logs).
  const first = await logs(sessionId);
  const cookieA = cookieFrom(first);
  const recorded = await appFetch(
    new Request("http://localhost/api/obfuscation/templates/obf-bidi-cap/download", {
      headers: { "x-session-id": sessionId, cookie: cookieA },
    }),
  );
  expect(recorded.status).toBe(403);

  const ownRead = (await (await logs(sessionId, cookieA)).json()) as { entries: unknown[] };
  expect(ownRead.entries.length).toBeGreaterThan(0);

  // Same X-Session-Id, different browser (no cookie, or another cookie): nothing to read.
  const stranger = await logs(sessionId);
  expect(((await stranger.json()) as { entries: unknown[] }).entries).toEqual([]);
  const cookieB = cookieFrom(stranger);
  expect(cookieB).not.toBe(cookieA);

  // A stranger's DELETE does not clear A's logs.
  await logs(sessionId, cookieB, "DELETE");
  const stillThere = (await (await logs(sessionId, cookieA)).json()) as { entries: unknown[] };
  expect(stillThere.entries.length).toBe(ownRead.entries.length);
});
