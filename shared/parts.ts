/** Tokens of agreement text sent in one model call. Longer documents are sent in several parts. */
export const PART_TOKENS = 100_000;

export type CountTokens = (text: string) => number;

/** Where a piece that is still too long is divided: at line ends, then between words. */
const BOUNDARIES = [/(?<=\n)/, /(?<=\s)/];

/**
 * Splits a document into parts of at most `budget` tokens. Nothing is dropped:
 * joining the parts gives back the exact text.
 */
export function splitIntoParts(text: string, count: CountTokens, budget = PART_TOKENS, level = 0): string[] {
  if (count(text) <= budget) return [text];
  const boundary = BOUNDARIES[level];
  const pieces = boundary ? text.split(boundary) : halves(text);
  if (pieces.length === 1) return boundary ? splitIntoParts(text, count, budget, level + 1) : pieces;

  const parts: string[] = [];
  let current = "";
  let used = 0;
  for (const piece of pieces) {
    const tokens = count(piece);
    if (current && used + tokens > budget) {
      parts.push(current);
      current = "";
      used = 0;
    }
    if (tokens > budget) {
      parts.push(...splitIntoParts(piece, count, budget, level + 1));
    } else {
      current += piece;
      used += tokens;
    }
  }
  if (current) parts.push(current);
  return parts;
}

/** Text with no line ends or spaces: divide it in two, never inside a code point. */
function halves(text: string): string[] {
  const points = Array.from(text);
  const middle = Math.floor(points.length / 2);
  return [points.slice(0, middle).join(""), points.slice(middle).join("")].filter(Boolean);
}
