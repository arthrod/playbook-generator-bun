import { describe, expect, it } from "bun:test";
import type { Paragraph } from "../../shared/processing_types.ts";
import {
  chunkParagraphs,
  DEFAULT_CHUNK_TOKEN_BUDGET,
  estimateParagraphTokens,
  estimateTokens,
} from "../../src/review/chunker.ts";

describe("Lossless token-bounded paragraph chunker (src/review/chunker.ts)", () => {
  it("estimates tokens deterministically", () => {
    expect(estimateTokens("")).toBe(0);
    expect(estimateTokens("abcd")).toBe(1);
    expect(estimateTokens("abcde")).toBe(2);
    expect(DEFAULT_CHUNK_TOKEN_BUDGET).toBe(3000);
  });

  it("returns empty array for empty input and throws RangeError on invalid maxTokens", () => {
    expect(chunkParagraphs([])).toEqual([]);
    expect(() => chunkParagraphs([], 0)).toThrow(RangeError);
    expect(() => chunkParagraphs([], -100)).toThrow(RangeError);
    expect(() => chunkParagraphs([], Number.NaN)).toThrow(RangeError);
  });

  it("keeps a small document in a single lossless chunk preserving order and sectionPath", () => {
    const paragraphs: Paragraph[] = Array.from({ length: 14 }, (_, i) => ({
      id: `p${i}`,
      index: i,
      text: `Clause ${i}: Standard confidentiality obligation between Disclosing Party and Receiving Party.`,
      sectionPath: ["Article 1", `Section ${i}`],
    }));

    const chunks = chunkParagraphs(paragraphs);
    expect(chunks.length).toBe(1);
    expect(chunks.flat()).toEqual(paragraphs);
  });

  it("splits a large document into multiple token-bounded chunks without dropping or duplicating paragraphs", () => {
    const paragraphs: Paragraph[] = Array.from({ length: 120 }, (_, i) => ({
      id: `p${i}`,
      index: i,
      text: `Section ${i} commercial covenant text detailing representations, warranties, and remedies. `.repeat(6),
      sectionPath: [`Article ${Math.floor(i / 10) + 1}`, `Clause ${i}`],
    }));

    const chunks = chunkParagraphs(paragraphs, 1000);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.flat()).toEqual(paragraphs);

    for (const chunk of chunks) {
      const total = chunk.reduce((sum, p) => sum + estimateParagraphTokens(p), 0);
      if (chunk.length > 1) {
        expect(total).toBeLessThanOrEqual(1000);
      }
    }
  });

  it("places a single oversize paragraph alone in its own 1-element chunk", () => {
    const oversizeText = "Oversize clause text. ".repeat(500);
    const paragraphs: Paragraph[] = [
      { id: "p0", index: 0, text: "Short intro paragraph.", sectionPath: ["Intro"] },
      { id: "p1", index: 1, text: oversizeText, sectionPath: ["Schedule A"] },
      { id: "p2", index: 2, text: "Short closing paragraph.", sectionPath: ["Closing"] },
    ];

    const budget = 200;
    expect(estimateParagraphTokens(paragraphs[1])).toBeGreaterThan(budget);

    const chunks = chunkParagraphs(paragraphs, budget);
    expect(chunks.length).toBe(3);
    expect(chunks[0]).toEqual([paragraphs[0]]);
    expect(chunks[1]).toEqual([paragraphs[1]]);
    expect(chunks[2]).toEqual([paragraphs[2]]);
    expect(chunks.flat()).toEqual(paragraphs);
  });
});

it("budgets the rendered default section headers and paragraph separators", () => {
  const paragraphs: Paragraph[] = [
    { id: "p1", index: 0, text: "x", sectionPath: [] },
    { id: "p2", index: 1, text: "y", sectionPath: [] },
  ];
  const block = "Section: Document\n[p1] x\nSection: Document\n[p2] y";
  const budget = estimateTokens(block);
  expect(estimateParagraphTokens(paragraphs[0])).toBe(estimateTokens(block.split("\nSection:")[0]));
  expect(chunkParagraphs(paragraphs, budget - 1)).toEqual([[paragraphs[0]], [paragraphs[1]]]);
  expect(chunkParagraphs(paragraphs, budget)).toEqual([paragraphs]);
});
