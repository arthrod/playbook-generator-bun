import { get_encoding, type Tiktoken } from "tiktoken";
import { PART_TOKENS, splitIntoParts } from "../shared/parts.ts";

let encoding: Tiktoken | undefined;

/** Exact token count (o200k_base). The Worker has its own loader in worker/tokens.ts. */
export function countTokens(text: string): number {
  encoding ??= get_encoding("o200k_base");
  return encoding.encode(text, [], []).length;
}

export const splitDocument = (text: string, budget = PART_TOKENS): string[] => splitIntoParts(text, countTokens, budget);
