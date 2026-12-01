/**
 * Cloudflare Containers entry: a Worker that forwards every request to one
 * Durable Object, which runs the Bun server image (./Dockerfile) on port 8080.
 *
 * One named instance serves all traffic, because review jobs, BYOK runtime
 * contexts and session logs live in that container's memory and SQLite file.
 * The container disk is not durable: reviews disappear when the container is
 * replaced or stops after the inactivity timeout (see docs/CLOUDFLARE.md).
 *
 * Secrets are Worker secrets (`wrangler secret put OPENROUTER_API_KEY`,
 * `wrangler secret put ADMIN_TOKEN`). Worker secrets are not visible to the
 * container process, so they are passed explicitly in start({ env }).
 */
import { DurableObject } from "cloudflare:workers";

const PORT = 8080;
// The Durable Object reaches its own container through ctx.container.getTcpPort():
// an in-VM socket, not a network hop, and the container serves plain HTTP on it
// (Cloudflare's documented pattern). TLS terminates at Cloudflare's edge.
const CONTAINER_ORIGIN = "http://container"; // NOSONAR: in-VM socket, see above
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

const STARTED_BY_KEY = "containerStartedByVersion";

/** Container environment: only variables that are set, so unset ones keep image defaults. */
export function containerEnv(env: Env): Record<string, string> {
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
    const url = new URL(incoming.pathname + incoming.search, CONTAINER_ORIGIN);
    const forwarded = new Request(url, request);
    forwarded.headers.delete("host");
    return this.container().getTcpPort(PORT).fetch(forwarded);
  }

  private container(): ContainerHandle {
    const container = this.ctx.container;
    if (!container) throw new Error("PlaybookDemoContainer has no container binding");
    return container;
  }

  private async startAndWaitForPort(): Promise<void> {
    const container = this.container();
    // A running container keeps the image it was started with. After a new
    // deploy, replace a container started by an older version, so the new
    // image actually serves instead of waiting for the inactivity timeout.
    const version = this.env.CF_VERSION_METADATA?.id;
    if (container.running && version) {
      const startedBy = await this.ctx.storage.get<string>(STARTED_BY_KEY);
      if (startedBy !== version) {
        await container.destroy();
        for (let i = 0; i < 50 && container.running; i++) {
          await new Promise((resolve) => setTimeout(resolve, 200));
        }
      }
    }
    if (!container.running) {
      container.start({
        image: container.images.base,
        // OpenRouter is reached over the Internet.
        enableInternet: true,
        env: containerEnv(this.env),
      });
      if (version) await this.ctx.storage.put(STARTED_BY_KEY, version);
    }
    await container.setInactivityTimeout(INACTIVITY_TIMEOUT_MS);

    const port = container.getTcpPort(PORT);
    for (let attempt = 0; attempt < 150; attempt++) {
      try {
        const response = await port.fetch(`${CONTAINER_ORIGIN}/api/mode`, {
          signal: AbortSignal.timeout(1000),
        });
        await response.body?.cancel();
        if (response.ok) return;
      } catch {
        // Not listening yet; retry the readiness probe.
      }
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    throw new Error(`Container did not become ready on port ${PORT}`);
  }
}

export default {
  fetch(request: Request, env: Env): Promise<Response> {
    return env.PLAYBOOK_DEMO.getByName(INSTANCE_NAME).fetch(request);
  },
};
