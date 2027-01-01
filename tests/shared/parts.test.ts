import { expect, test } from "bun:test";
import { PART_TOKENS, splitIntoParts } from "../../shared/parts.ts";
import { countTokens, splitDocument } from "../../src/tokens.ts";

test("a document that fits is sent whole and unchanged", () => {
  expect(splitDocument("  Clause 1.\r\n\n")).toEqual(["  Clause 1.\r\n\n"]);
});

test("a long agreement is split by tokens and loses nothing", () => {
  const text = Array.from({ length: 12_000 }, (_, i) => `${i}. The Borrower shall deliver notice to the Administrative Agent within ${i} days.\n`).join("");
  const parts = splitDocument(text);
  expect(parts.length).toBeGreaterThan(1);
  expect(parts.join("") === text).toBe(true);
  for (const part of parts) expect(countTokens(part)).toBeLessThanOrEqual(PART_TOKENS);
});

test("text without line ends, or without spaces, is still split without loss", () => {
  for (const text of ["shall indemnify ".repeat(200), "§é漢😀".repeat(200), `short\n${"word ".repeat(300)}\nend`]) {
    const parts = splitIntoParts(text, countTokens, 50);
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.join("")).toBe(text);
    for (const part of parts) expect(countTokens(part)).toBeLessThanOrEqual(50);
  }
});
