import { DEFAULT_REVIEW_MODEL } from "../shared/model_defaults";
import type { OpenRouterClientOptions } from "../src/llm/client";

/**
 * Every call paid for by this deployment's own OpenRouter key goes through this
 * Cloudflare AI Gateway. Its policy stops all calls once the month's budget is
 * spent. Change the amount in the dashboard: AI > AI Gateway > arthur-law-demos > Policies.
 */
export const GATEWAY_ID = "arthur-law-demos";

/** US dollars per million tokens. Providers above this are never used. */
const MAX_PRICE = { prompt: 0.15, completion: 0.6 };
/** The gateway cannot see OpenRouter's prices, so each call is booked at the highest one allowed. */
const BOOKED_COST = JSON.stringify({ per_token_in: MAX_PRICE.prompt / 1e6, per_token_out: MAX_PRICE.completion / 1e6 });

export interface GatewayBinding {
  gateway(id: string): {
    run(
      request: { provider: string; endpoint: string; headers: Record<string, string>; query: unknown },
      options?: { signal?: AbortSignal; extraHeaders?: Record<string, string> },
    ): Promise<Response>;
  };
}
export interface ModelEnv { OPENROUTER_API_KEY?: string; AI?: GatewayBinding; DB?: import("@cloudflare/workers-types").D1Database }

/** A `fetch` for the OpenAI SDK that sends the request through the capped gateway. */
export function cappedFetch(ai: GatewayBinding): typeof fetch {
  return (async (_url: unknown, init?: RequestInit) => {
    const query = JSON.parse(String(init?.body));
    query.provider = { ...query.provider, data_collection: "deny", max_price: MAX_PRICE };
    return ai.gateway(GATEWAY_ID).run({
      provider: "openrouter",
      endpoint: "v1/chat/completions",
      headers: {
        authorization: new Headers(init?.headers).get("authorization") ?? "",
        "content-type": "application/json",
      },
      query,
    }, { signal: init?.signal ?? undefined, extraHeaders: { "cf-aig-custom-cost": BOOKED_COST } });
  }) as typeof fetch;
}

/** Client options for the deployment's own key. Throws rather than call a model uncapped. */
export function cappedClient(env: ModelEnv): Pick<OpenRouterClientOptions, "apiKey" | "fetch"> {
  if (!env.AI) throw new Error("The AI binding is missing, so spending cannot be capped.");
  return { apiKey: env.OPENROUTER_API_KEY, fetch: cappedFetch(env.AI) };
}

export const isFree = (model: string) => model === "openrouter/free" || model.endsWith(":free");
export const NEEDS_OWN_KEY = "This demo pays only for its default model. Add your own OpenRouter key in Settings to use another one.";

/**
 * Which key and model a request uses. A visitor's own key goes straight to
 * OpenRouter with any model. The deployment's key pays for the default model only.
 */
export function modelAccess(header: (name: string) => string | undefined, env: ModelEnv): (OpenRouterClientOptions & { model: string }) | null {
  const model = header("X-OpenRouter-Model") || DEFAULT_REVIEW_MODEL;
  const rawPersonalKey = header("X-OpenRouter-Api-Key");
  const personalKey = rawPersonalKey?.trim();
  // A present but blank key must not fall through to the deployment secret.
  if (rawPersonalKey && !personalKey) return null;
  if (personalKey) return { apiKey: personalKey, model };
  if (model !== DEFAULT_REVIEW_MODEL && !isFree(model)) return null;
  return { ...cappedClient(env), model };
}

/** The message for a failed model call, and its HTTP status. */
export function modelFailure(err: unknown): { status: 429 | 502; error: string } {
  const status = err && typeof err === "object" && "status" in err ? Number(err.status) : 0;
  if (status !== 429) return { status: 502, error: "The model could not complete this review." };
  const spent = /spend/i.test(err instanceof Error ? err.message : "");
  return { status: 429, error: spent
    ? "This demo has used its AI budget for the month. Add your own OpenRouter key in Settings to continue."
    : "Model capacity reached. Please retry shortly." };
}
