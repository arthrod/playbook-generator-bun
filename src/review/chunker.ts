import type { Paragraph } from "../../shared/processing_types.ts";

export const DEFAULT_CHUNK_TOKEN_BUDGET = 3000;
export const PARAGRAPH_SEPARATOR = "\n";

/**
 * Deterministic token estimator (~4 chars per token; 0 for empty string).
 */
export function estimateTokens(text: string): number {
  return estimateTokensForLength(text.length);
}

function estimateTokensForLength(length: number): number {
  return Math.ceil(length / 4);
}

export function formatChunkParagraph(p: Paragraph): string {
  const section = p.sectionPath.length > 0 ? p.sectionPath.join(" > ") : "Document";
  return `Section: ${section}\n[${p.id}] ${p.text}`;
}

export function estimateParagraphTokens(p: Paragraph): number {
  return estimateTokens(formatChunkParagraph(p));
}

/**
 * Splits paragraphs into lossless, order-preserving whole-paragraph chunks
 * bounded by `maxTokens` for the rendered paragraph block.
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
  let currentChars = 0;

  for (const paragraph of paragraphs) {
    const paragraphChars = formatChunkParagraph(paragraph).length;
    const nextChars = currentChars + PARAGRAPH_SEPARATOR.length + paragraphChars;
    if (currentChunk.length > 0 && estimateTokensForLength(nextChars) > maxTokens) {
      chunks.push(currentChunk);
      currentChunk = [];
    }
    currentChars = currentChunk.length > 0 ? nextChars : paragraphChars;
    currentChunk.push(paragraph);
  }

  if (currentChunk.length > 0) {
    chunks.push(currentChunk);
  }

  return chunks;
}
