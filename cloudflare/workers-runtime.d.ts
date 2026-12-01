// The subset of the Workers runtime types cloudflare/worker.ts uses, so the
// repo typechecks without pulling @cloudflare/workers-types into the image.
interface ContainerHandle {
  readonly running: boolean;
  readonly images: { readonly base: unknown };
  start(options: { image: unknown; enableInternet?: boolean; env?: Record<string, string> }): void;
  setInactivityTimeout(ms: number): Promise<void>;
  getTcpPort(port: number): { fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> };
}

interface DurableObjectState {
  readonly container?: ContainerHandle;
}

interface DurableObjectStub {
  fetch(request: Request): Promise<Response>;
}

interface DurableObjectNamespace<_T = unknown> {
  getByName(name: string): DurableObjectStub;
}

declare module "cloudflare:workers" {
  export abstract class DurableObject<Env = unknown> {
    protected ctx: DurableObjectState;
    protected env: Env;
    constructor(ctx: DurableObjectState, env: Env);
  }
}
