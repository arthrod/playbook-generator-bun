import { expect, it } from "bun:test";
import { join } from "node:path";

function runServer(script: string, env: Record<string, string> = {}) {
  return Bun.spawnSync({
    cmd: [process.execPath, "--eval", `
      Bun.serve = () => ({ port: 3000, async stop() {} });
      ${script}
    `],
    cwd: join(import.meta.dir, "..", ".."),
    env: { ...process.env, LLM: "fake", PLAYBOOK_DB_PATH: ":memory:", ...env },
    timeout: 2000,
  });
}

it("falls back to the default worker settings for invalid environment values", () => {
  const child = runServer(`
    const { JobWorker } = await import("./src/jobs/worker.ts");
    JobWorker.prototype.start = function () {
      const { pollIntervalMs, leaseMs, maxAttempts } = this;
      console.log(JSON.stringify([pollIntervalMs, leaseMs, maxAttempts]));
    };
    await import("./backend/server.bun.ts");
  `, { WORKER_POLL_MS: "abc", WORKER_LEASE_MS: "Infinity", WORKER_MAX_ATTEMPTS: "0" });

  expect(child.exitCode).toBe(0);
  expect(child.stdout.toString()).toContain("[150,60000,3]");
});

const hungWorker = `
  const { JobWorker } = await import("./src/jobs/worker.ts");
  JobWorker.prototype.runOnce = () => new Promise(() => {});
  const { getDefaultProcessingRepos } = await import("./backend/index.http.tsx");
  const repos = getDefaultProcessingRepos();
  const close = repos.close.bind(repos);
  repos.close = () => { close(); console.log("repositories closed"); };
  await import("./backend/server.bun.ts");
  setTimeout(() => process.exit(42), 100);
`;

it("closes repositories after the shutdown deadline even if the worker is hung", () => {
  const child = runServer(`
    ${hungWorker}
    const schedule = globalThis.setTimeout;
    globalThis.setTimeout = (callback, delay, ...args) =>
      schedule(callback, delay === 15_000 ? 5 : delay, ...args);
    process.emit("SIGTERM");
  `);

  expect(child.exitCode).toBe(0);
  expect(child.stdout.toString()).toContain("repositories closed");
});

it("forces exit on a second signal while the worker is hung", () => {
  const child = runServer(`
    ${hungWorker}
    process.emit("SIGTERM");
    process.emit("SIGINT");
  `);

  expect(child.exitCode).toBe(0);
});
