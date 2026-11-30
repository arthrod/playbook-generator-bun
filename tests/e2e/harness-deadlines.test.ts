import { expect, spyOn, test } from "bun:test";
import { existsSync } from "node:fs";
import { startTestServer, waitForReview } from "./harness.ts";

// Hold the response past the polling budget unless the caller cancels it.
async function delayedResponse(response: Response, signal?: AbortSignal | null) {
  return new Promise<Response>((resolve, reject) => {
    const timer = setTimeout(() => resolve(response), 150);
    signal?.addEventListener("abort", () => {
      clearTimeout(timer);
      reject(signal.reason);
    }, { once: true });
  });
}

function stallFetch(response: Response) {
  const fetch = spyOn(globalThis, "fetch");
  return fetch.mockImplementation(Object.assign(
    (_input: Parameters<typeof globalThis.fetch>[0], init?: RequestInit) =>
      delayedResponse(response, init?.signal),
    { preconnect: globalThis.fetch.preconnect },
  ));
}

test("startup cancels a stalled readiness request and cleans up the child", async () => {
  const serve = spyOn(Bun, "serve").mockReturnValue({
    port: 12345,
    stop() {},
  } as ReturnType<typeof Bun.serve>);
  let killed = false;
  const spawn = spyOn(Bun, "spawn").mockReturnValue({
    exitCode: null,
    exited: Promise.resolve(0),
    stdout: null,
    stderr: null,
    kill() { killed = true; },
  } as unknown as ReturnType<typeof Bun.spawn>);
  const fetch = stallFetch(new Response("ready"));
  try {
    const startup = startTestServer({ startupTimeoutMs: 30 }).then(async (server) => {
      await server.stop();
      return server;
    });
    await expect(startup).rejects.toThrow("Timed out waiting for server");
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(killed).toBe(true);
    expect(spawn.mock.calls[0]?.[1]?.env?.ADMIN_TOKEN).toBeTruthy();
    const dbPath = spawn.mock.calls[0]?.[1]?.env?.PLAYBOOK_DB_PATH ?? "";
    expect(dbPath).toEndWith("playbook.sqlite");
    expect(existsSync(dbPath.replace(/playbook\.sqlite$/, ""))).toBe(false);
  } finally {
    fetch.mockRestore();
    spawn.mockRestore();
    serve.mockRestore();
  }
});

test("review polling cancels a stalled request and reports the review timeout", async () => {
  const fetch = stallFetch(Response.json({ status: "done" }));
  const server = {
    baseUrl: "http://localhost:12345",
    adminHeaders: () => ({ authorization: "Bearer test-token" }),
  };
  try {
    await expect(waitForReview(server, "test-review", { timeoutMs: 30 }))
      .rejects.toThrow("Timed out after 30ms waiting for review test-review");
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0]?.[1]?.headers).toEqual(server.adminHeaders());
  } finally {
    fetch.mockRestore();
  }
});
