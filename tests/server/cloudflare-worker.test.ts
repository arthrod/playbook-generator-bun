import { expect, it, mock } from "bun:test";

mock.module("cloudflare:workers", () => ({
  DurableObject: class {
    ctx: unknown;
    env: unknown;
    constructor(ctx: unknown, env: unknown) {
      this.ctx = ctx;
      this.env = env;
    }
  },
}));

const { PlaybookDemoContainer, containerEnv, default: worker } = await import(
  "../../cloudflare/worker.ts"
);

it("passes only the configured secrets and vars into the container environment", () => {
  expect(
    containerEnv({
      PLAYBOOK_DEMO: {} as never,
      OPENROUTER_API_KEY: " server-key ",
      ADMIN_TOKEN: "",
      LLM: "openrouter",
    }),
  ).toEqual({ OPENROUTER_API_KEY: "server-key", LLM: "openrouter" });
});

it("starts the container once, waits for the server, and forwards requests to port 8080", async () => {
  const started: unknown[] = [];
  const forwarded: string[] = [];
  let running = false;
  let probes = 0;
  const container = {
    get running() {
      return running;
    },
    images: { base: "image-ref" },
    start(options: unknown) {
      started.push(options);
      running = true;
    },
    async setInactivityTimeout() {},
    getTcpPort(port: number) {
      expect(port).toBe(8080);
      return {
        async fetch(input: RequestInfo | URL) {
          const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
          if (url.endsWith("/api/mode")) {
            probes += 1;
            return new Response("{}", { status: probes < 2 ? 503 : 200 });
          }
          forwarded.push(url);
          return new Response("ok");
        },
      };
    },
  };
  const env = { PLAYBOOK_DEMO: {} as never, ADMIN_TOKEN: "admin-secret" };
  const storage = new Map<string, unknown>();
  const durable = new PlaybookDemoContainer(
    { container, storage: { get: async (k: string) => storage.get(k), put: async (k: string, v: unknown) => void storage.set(k, v) } } as never,
    env,
  );

  const first = await durable.fetch(new Request("https://demo.example.workers.dev/api/reviews?x=1"));
  const second = await durable.fetch(new Request("https://demo.example.workers.dev/"));

  expect(await first.text()).toBe("ok");
  expect(second.status).toBe(200);
  expect(started).toEqual([
    { image: "image-ref", enableInternet: true, env: { ADMIN_TOKEN: "admin-secret" } },
  ]);
  expect(forwarded).toEqual(["http://container/api/reviews?x=1", "http://container/"]);
});

it("routes every request to the single named Durable Object", async () => {
  const names: string[] = [];
  const env = {
    PLAYBOOK_DEMO: {
      getByName(name: string) {
        names.push(name);
        return { fetch: async () => new Response("from-do") };
      },
    },
  };
  const res = await worker.fetch(new Request("https://demo.example/"), env as never);
  expect(await res.text()).toBe("from-do");
  expect(names).toEqual(["playbook-demo"]);
});

it("replaces a container started by an older deploy, and reuses one started by this deploy", async () => {
  let running = true;
  const events: string[] = [];
  const container = {
    get running() { return running; },
    images: { base: "image-ref" },
    start() { events.push("start"); running = true; },
    async destroy() { events.push("destroy"); running = false; },
    async setInactivityTimeout() {},
    getTcpPort() {
      return { async fetch() { return new Response("{}"); } };
    },
  };
  const storage = new Map<string, unknown>([["containerStartedByVersion", "v-old"]]);
  const ctx = {
    container,
    storage: {
      get: async (k: string) => storage.get(k),
      put: async (k: string, v: unknown) => void storage.set(k, v),
    },
  };
  const durable = new PlaybookDemoContainer(ctx as never, { PLAYBOOK_DEMO: {} as never, CF_VERSION_METADATA: { id: "v-new" } });

  await durable.fetch(new Request("https://demo.example/"));
  expect(events).toEqual(["destroy", "start"]);
  expect(storage.get("containerStartedByVersion")).toBe("v-new");

  await durable.fetch(new Request("https://demo.example/"));
  expect(events).toEqual(["destroy", "start"]);
});
