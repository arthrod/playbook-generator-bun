import { WorkerEntrypoint } from "cloudflare:workers";
import { DEFAULT_REVIEW_MODEL } from "../shared/model_defaults";
import { createOpenRouterClient } from "../src/llm/client";
import { cappedClient, type ModelEnv } from "./spending";

/** Models the other demos may use. Both are cheaper than the price ceiling in spending.ts. */
const MODELS = [DEFAULT_REVIEW_MODEL, "openai/gpt-oss-20b"];

export interface ChatInput {
  model: string;
  messages: { role: "system" | "user"; content: string }[];
  response_format?: unknown;
}
export type ChatResult =
  | { ok: true; text: string; inputTokens: number; outputTokens: number }
  | { ok: false; status: number; budget: boolean };

/**
 * Model calls for the Client Intake and Prompting demos, over service bindings.
 * It has no public address. One key and one monthly budget serve all three demos.
 */
export class ModelGateway extends WorkerEntrypoint<ModelEnv> {
  async chat({ model, messages, response_format }: ChatInput): Promise<ChatResult> {
    if (!MODELS.includes(model)) return { ok: false, status: 400, budget: false };
    try {
      const completion = await createOpenRouterClient({ ...cappedClient(this.env), trace: false }).chat.completions.create({
        model, messages, ...(response_format ? { response_format, provider: { require_parameters: true } } : {}),
      } as Parameters<ReturnType<typeof createOpenRouterClient>["chat"]["completions"]["create"]>[0] & { stream?: false });
      const choice = completion.choices?.[0];
      // A cut-off answer is a failure, never a result.
      if (choice?.finish_reason === "length" || !choice?.message?.content) return { ok: false, status: 502, budget: false };
      return { ok: true, text: choice.message.content,
        inputTokens: completion.usage?.prompt_tokens ?? 0, outputTokens: completion.usage?.completion_tokens ?? 0 };
    } catch (err) {
      const status = err && typeof err === "object" && "status" in err ? Number(err.status) : 502;
      return { ok: false, status, budget: status === 429 && /spend/i.test(err instanceof Error ? err.message : "") };
    }
  }
}
