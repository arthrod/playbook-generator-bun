/**
 * Cloudflare entry: a Worker that forwards every request to one Durable
 * Object, which runs the Bun server image (./Dockerfile) on port 8080.
 *
 * One named instance serves all traffic, because review jobs, BYOK runtime
 * contexts and session logs live in that server's memory and SQLite file.
 * Its disk is not durable: reviews disappear when the server is replaced or
 * stops after the inactivity timeout (see docs/CLOUDFLARE.md).
 *
 * Secrets are Worker secrets (`wrangler secret put OPENROUTER_API_KEY`,
 * `wrangler secret put ADMIN_TOKEN`). Worker secrets are not visible to the
 * server process, so they are passed explicitly in start({ env }).
 */
import { DurableObject } from "cloudflare:workers";

const PORT = 8080;
// The Durable Object reaches its own server through getTcpPort(): an in-VM
// socket, not a network hop, and the server speaks plain HTTP on it
// (Cloudflare's documented pattern). TLS terminates at Cloudflare's edge.
const SERVER_ORIGIN = "http://server"; // NOSONAR: in-VM socket, see above
const INACTIVITY_TIMEOUT_MS = 15 * 60 * 1000;
const INSTANCE_NAME = "playbook-demo";

export interface Env {
  PLAYBOOK_DEMO: DurableObjectNamespace<PlaybookDemoContainer>;
  OPENROUTER_API_KEY?: string;
  ADMIN_TOKEN?: string;
  OPENROUTER_MODEL?: string;
  LLM?: string;
  TRUST_PROXY?: string;
  /** Deploy version of this Worker (wrangler.jsonc version_metadata). */
  CF_VERSION_METADATA?: { id: string };
}

const STARTED_BY_KEY = "startedByVersion";

/** Server environment: only variables that are set, so unset ones keep image defaults. */
export function serverEnv(env: Env): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of ["OPENROUTER_API_KEY", "ADMIN_TOKEN", "OPENROUTER_MODEL", "LLM", "TRUST_PROXY"] as const) {
    const value = env[name]?.trim();
    if (value) out[name] = value;
  }
  return out;
}

export class PlaybookDemoContainer extends DurableObject<Env> {
  private starting: Promise<void> | undefined;

  async fetch(request: Request): Promise<Response> {
    this.starting ??= this.startAndWaitForPort().finally(() => {
      this.starting = undefined;
    });
    await this.starting;

    const incoming = new URL(request.url);
    const url = new URL(incoming.pathname + incoming.search, SERVER_ORIGIN);
    const forwarded = new Request(url, request);
    forwarded.headers.delete("host");
    return this.server().getTcpPort(PORT).fetch(forwarded);
  }

  private server(): ServerHandle {
    // `container` is the platform's name for this property; it cannot be renamed.
    const server = this.ctx.container;
    if (!server) throw new Error("The Durable Object has no server image bound");
    return server;
  }

  private async startAndWaitForPort(): Promise<void> {
    const server = this.server();
    // A running server keeps the image it was started with. After a new
    // deploy, replace a server started by an older version, so the new
    // image actually serves instead of waiting for the inactivity timeout.
    const version = this.env.CF_VERSION_METADATA?.id;
    if (server.running && version) {
      const startedBy = await this.ctx.storage.get<string>(STARTED_BY_KEY);
      if (startedBy !== version) {
        await server.destroy();
        for (let i = 0; i < 50 && server.running; i++) {
          await new Promise((resolve) => setTimeout(resolve, 200));
        }
      }
    }
    if (!server.running) {
      server.start({
        image: server.images.base,
        // OpenRouter is reached over the Internet.
        enableInternet: true,
        env: serverEnv(this.env),
      });
      if (version) await this.ctx.storage.put(STARTED_BY_KEY, version);
    }
    await server.setInactivityTimeout(INACTIVITY_TIMEOUT_MS);

    const port = server.getTcpPort(PORT);
    for (let attempt = 0; attempt < 150; attempt++) {
      try {
        const response = await port.fetch(`${SERVER_ORIGIN}/api/mode`, {
          signal: AbortSignal.timeout(1000),
        });
        await response.body?.cancel();
        if (response.ok) return;
      } catch {
        // Not listening yet; retry the readiness probe.
      }
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    throw new Error(`Server did not become ready on port ${PORT}`);
  }
}

export default {
  fetch(request: Request, env: Env): Promise<Response> {
    return env.PLAYBOOK_DEMO.getByName(INSTANCE_NAME).fetch(request);
  },
};
