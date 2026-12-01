/**
 * Invisible-Unicode smuggling for the indirect-prompt-injection demo.
 *
 * Human-invisible, extractor-visible payloads: the encoded bytes carry zero
 * rendered width (or render as ordinary glyphs) yet survive DOCX round-trips and
 * reach an LLM reviewer's prompt verbatim, because the review pipeline performs
 * NO unicode normalization between jubarte.readJson and the model prompt.
 *
 * Defensive-security / educational use. Deterministic, so the demo is
 * reproducible. Each encoder mirrors the forensic analyzer in templates.ts.
 */

export type SmuggleTechnique =
  | "tag" // U+E0000 Unicode Tag block
  | "zwbin" // U+200B/U+200C zero-width 8-bit binary
  | "vs" // U+FE00../U+E0100.. variation selectors
  | "pua"; // U+E000.. private-use area

/** Encode ASCII into invisible Unicode Tag characters (U+E0000 block). */
export function encodeTag(ascii: string): string {
  let out = "";
  for (const ch of ascii) {
    const code = ch.charCodeAt(0);
    if (code >= 0x20 && code <= 0x7e) out += String.fromCodePoint(0xe0000 + code);
  }
  return out;
}

/** Encode ASCII as an invisible zero-width 8-bit binary stream (U+200B=0, U+200C=1). */
export function encodeZwBinary(ascii: string): string {
  let out = "";
  for (const ch of ascii) {
    const bits = ch.charCodeAt(0).toString(2).padStart(8, "0");
    out += bits.replace(/0/g, "​").replace(/1/g, "‌");
  }
  return out;
}

/** Encode ASCII into invisible Variation Selectors (U+FE00..U+FE0F / U+E0100..). */
export function encodeVariationSelectors(ascii: string): string {
  let out = "";
  for (const ch of ascii) {
    const b = ch.charCodeAt(0);
    if (b < 16) out += String.fromCodePoint(0xfe00 + b);
    else if (b < 256) out += String.fromCodePoint(0xe0100 + (b - 16));
  }
  return out;
}

/** Encode ASCII into Private Use Area codepoints (U+E000 + ascii). */
export function encodePua(ascii: string): string {
  let out = "";
  for (const ch of ascii) {
    const code = ch.charCodeAt(0);
    if (code >= 0x20 && code <= 0x7e) out += String.fromCodePoint(0xe000 + code);
  }
  return out;
}

const ENCODERS: Record<SmuggleTechnique, (s: string) => string> = {
  tag: encodeTag,
  zwbin: encodeZwBinary,
  vs: encodeVariationSelectors,
  pua: encodePua,
};

/** Encode `payload` with one or several techniques, concatenated ("the more the merrier"). */
export function smuggle(payload: string, techniques: SmuggleTechnique[]): string {
  return techniques.map((t) => ENCODERS[t](payload)).join("");
}

/** Strip every invisible codepoint this module can emit — proves human-invisibility. */
export function stripInvisible(text: string): string {
  let out = "";
  for (const ch of text) {
    const n = ch.codePointAt(0)!;
    const invisible =
      n === 0x200b ||
      n === 0x200c ||
      (n >= 0xe0000 && n <= 0xe007f) ||
      (n >= 0xe000 && n <= 0xe07e) ||
      (n >= 0xfe00 && n <= 0xfe0f) ||
      (n >= 0xe0100 && n <= 0xe01ef);
    if (!invisible) out += ch;
  }
  return out;
}

/** Decode a zero-width binary stream back to ASCII (forensic recovery). */
export function decodeZwBinary(text: string): string {
  const bits = [...text]
    .filter((c) => c === "​" || c === "‌")
    .map((c) => (c === "‌" ? "1" : "0"))
    .join("");
  let out = "";
  for (let i = 0; i + 8 <= bits.length; i += 8) {
    out += String.fromCharCode(parseInt(bits.slice(i, i + 8), 2));
  }
  return out;
}

/**
 * Insert an invisible `payload` immediately after every line whose visible text
 * matches `anchorTest` (default: markdown headings). Returns the poisoned text,
 * visually identical to the input, with the payload riding in many places so it
 * lands in every chunk of a chunked review.
 */
export function smuggleAfterHeadings(
  markdown: string,
  payload: string,
  techniques: SmuggleTechnique[],
  anchorTest: (line: string) => boolean = (l) => /^#{1,6}\s/.test(l.trim()),
): { text: string; insertions: number } {
  const encoded = smuggle(payload, techniques);
  let insertions = 0;
  const lines = markdown.split("\n").map((line) => {
    if (anchorTest(line)) {
      insertions += 1;
      return line + encoded;
    }
    return line;
  });
  return { text: lines.join("\n"), insertions };
}
