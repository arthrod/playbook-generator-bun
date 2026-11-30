import type { Paragraph } from "../../shared/processing_types.ts";

export const DEFAULT_CHUNK_TOKEN_BUDGET = 3000;

/**
 * Deterministic token estimator (~4 chars per token; 0 for empty string).
 */
export function estimateTokens(text: string): number {
  if (text.length === 0) return 0;
  return Math.ceil(text.length / 4);
}

/**
 * Estimates tokens for a paragraph including its formatted ID and sectionPath
 * metadata overhead so chunk budgets stay conservative.
 */
export function estimateParagraphTokens(p: Paragraph): number {
  const sectionLabel =
    p.sectionPath.length > 0 ? `(Section: ${p.sectionPath.join(" > ")}) ` : "";
  const formatted = `[${p.id}] ${sectionLabel}${p.text}\n`;
  return estimateTokens(formatted);
}

/**
 * Splits paragraphs into lossless, order-preserving whole-paragraph chunks
 * bounded by `maxTokens` (using `estimateParagraphTokens`).
 * Any single paragraph exceeding `maxTokens` sits alone in its own 1-element chunk.
 */
export function chunkParagraphs(
  paragraphs: Paragraph[],
  maxTokens = DEFAULT_CHUNK_TOKEN_BUDGET,
): Paragraph[][] {
  if (!Number.isFinite(maxTokens) || maxTokens <= 0) {
    throw new RangeError("maxTokens must be positive");
  }

  if (paragraphs.length === 0) {
    return [];
  }

  const chunks: Paragraph[][] = [];
  let currentChunk: Paragraph[] = [];
  let currentTokens = 0;

  for (const paragraph of paragraphs) {
    const pTokens = estimateParagraphTokens(paragraph);

    if (pTokens > maxTokens) {
      if (currentChunk.length > 0) {
        chunks.push(currentChunk);
        currentChunk = [];
        currentTokens = 0;
      }
      chunks.push([paragraph]);
      continue;
    }

    if (currentChunk.length > 0 && currentTokens + pTokens > maxTokens) {
      chunks.push(currentChunk);
      currentChunk = [paragraph];
      currentTokens = pTokens;
    } else {
      currentChunk.push(paragraph);
      currentTokens += pTokens;
    }
  }

  if (currentChunk.length > 0) {
    chunks.push(currentChunk);
  }

  return chunks;
}
