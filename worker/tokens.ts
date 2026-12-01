import { init, Tiktoken } from "tiktoken/lite/init";
import wasm from "tiktoken/lite/tiktoken_bg.wasm";
import ranks from "tiktoken/encoders/o200k_base.json";

let tokenizer: Promise<Tiktoken> | undefined;
export async function countTokens(text: string) {
  tokenizer ??= init(imports => WebAssembly.instantiate(wasm, imports)).then(() =>
    new Tiktoken(ranks.bpe_ranks, ranks.special_tokens, ranks.pat_str));
  return (await tokenizer).encode(text, [], []).length;
}
