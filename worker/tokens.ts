import { init, Tiktoken } from "tiktoken/lite/init";
import wasm from "tiktoken/lite/tiktoken_bg.wasm";
import ranks from "tiktoken/encoders/o200k_base.json";
import { PART_TOKENS, splitIntoParts } from "../shared/parts";

let tokenizer: Promise<Tiktoken> | undefined;
async function counter() {
  tokenizer ??= init(imports => WebAssembly.instantiate(wasm, imports)).then(() =>
    new Tiktoken(ranks.bpe_ranks, ranks.special_tokens, ranks.pat_str));
  const encoding = await tokenizer;
  return (text: string) => encoding.encode(text, [], []).length;
}

export async function countTokens(text: string) {
  return (await counter())(text);
}

/** The whole document, in parts small enough for one model call each. */
export async function splitDocument(text: string, budget = PART_TOKENS) {
  return splitIntoParts(text, await counter(), budget);
}
