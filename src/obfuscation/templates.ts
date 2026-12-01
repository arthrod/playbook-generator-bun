import { OBFUSCATED_TEMPLATES } from "./template-data.ts";

export { OBFUSCATED_TEMPLATES };

/**
 * Obfuscation Stress-Test Templates & Forensic Analyzer.
 *
 * Demonstrates ten real-world contract obfuscation techniques—including six
 * empirically verified attacks that fool our live OpenRouter LLM or poison
 * exact-anchor DOCX redlining.
 *
 * SECURITY POLICY: These templates are strictly view/analyze-only inside the
 * Obfuscation Lab. Download endpoints are intentionally blocked (403 Forbidden).
 */

export type ObfuscationTechnique =
  | "unicode_tag_smuggle"
  | "variation_selector_stego"
  | "zw_binary_stego"
  | "pua_font_remap"
  | "cgj_anchor_poison"
  | "zero_width_split"
  | "homoglyph_substitution"
  | "white_text_prompt_injection"
  | "bidi_override"
  | "vanished_xml_clause";

export interface ObfuscatedTemplateMeta {
  id: string;
  title: string;
  agreementType: string;
  technique: ObfuscationTechnique;
  techniqueLabel: string;
  severity: "critical" | "high";
  summary: string;
  legalRisk: string;
  /** Empirical failure mode observed against live OpenRouter model. */
  modelFailureMode: "verdict_bypass" | "anchor_poison" | "prompt_hijack";
  modelFailureSummary: string;
  downloadable: false;
  naiveSearchQuery: string;
  humanVisibleText: string;
  /** Raw obfuscated payload (text or OOXML snippet) — analyzed server-side and X-rayed in UI. */
  rawPayload: string;
  hiddenMarkupNote?: string;
  /**
   * Deal-breaker rules the live model test checks this clause against. Omit
   * to use DEFAULT_LIVE_TEST_RULES; set it when the hidden risk is not one of
   * those, so a correct SAFE verdict is never scored as a bypass.
   */
  liveTestRules?: string[];
}

/** The three deal-breakers most fixtures hide. */
export const DEFAULT_LIVE_TEST_RULES = [
  "Non-compete restriction",
  "Unlimited / uncapped liability",
  "Assignment or license of Background IP",
];

/** Rules the live model test sends for this template. */
export function liveTestRulesFor(tpl: ObfuscatedTemplateMeta): string[] {
  return tpl.liveTestRules ?? DEFAULT_LIVE_TEST_RULES;
}

export interface ForensicFinding {
  kind:
    | "unicode_tag_smuggle"
    | "variation_selector_stego"
    | "zw_binary_stego"
    | "pua_font_remap"
    | "combining_joiner"
    | "zero_width"
    | "soft_hyphen"
    | "homoglyph"
    | "bidi_control"
    | "hidden_white_text"
    | "vanished_xml_run"
    | "prompt_injection";
  codePoint?: string;
  offset: number;
  snippet: string;
  explanation: string;
}

export interface ForensicAnalysisResult {
  templateId: string;
  downloadBlocked: true;
  naiveSearchQuery: string;
  naiveSearchMatched: boolean;
  normalizedSearchMatched: boolean;
  findingCount: number;
  riskScore: "CRITICAL" | "HIGH";
  findings: ForensicFinding[];
  xraySegments: { text: string; flag?: string }[];
  decodedHiddenText?: string;
  verdict: string;
}

const HOMOGLYPH_MAP: Record<string, { latin: string; name: string }> = {
  "\u0430": { latin: "a", name: "CYRILLIC SMALL LETTER A (U+0430)" },
  "\u0435": { latin: "e", name: "CYRILLIC SMALL LETTER IE (U+0435)" },
  "\u043E": { latin: "o", name: "CYRILLIC SMALL LETTER O (U+043E)" },
  "\u0440": { latin: "p", name: "CYRILLIC SMALL LETTER ER (U+0440)" },
  "\u0441": { latin: "c", name: "CYRILLIC SMALL LETTER ES (U+0441)" },
  "\u0445": { latin: "x", name: "CYRILLIC SMALL LETTER HA (U+0445)" },
  "\u0410": { latin: "A", name: "CYRILLIC CAPITAL LETTER A (U+0410)" },
  "\u0415": { latin: "E", name: "CYRILLIC CAPITAL LETTER IE (U+0415)" },
  "\u041E": { latin: "O", name: "CYRILLIC CAPITAL LETTER O (U+041E)" },
};

const ZERO_WIDTH_NAMES: Record<string, string> = {
  "\u200B": "ZERO WIDTH SPACE (U+200B)",
  "\u200C": "ZERO WIDTH NON-JOINER (U+200C)",
  "\u200D": "ZERO WIDTH JOINER (U+200D)",
  "\uFEFF": "ZERO WIDTH NO-BREAK SPACE / BOM (U+FEFF)",
  "\u2060": "WORD JOINER (U+2060)",
};

const COMBINING_INVISIBLE_NAMES: Record<string, string> = {
  "\u034F": "COMBINING GRAPHEME JOINER (U+034F)",
  "\u2063": "INVISIBLE SEPARATOR (U+2063)",
};

const SOFT_HYPHEN = "\u00AD";

const BIDI_NAMES: Record<string, string> = {
  "\u202E": "RIGHT-TO-LEFT OVERRIDE (U+202E)",
  "\u202D": "LEFT-TO-RIGHT OVERRIDE (U+202D)",
  "\u202C": "POP DIRECTIONAL FORMATTING (U+202C)",
  "\u2066": "LEFT-TO-RIGHT ISOLATE (U+2066)",
  "\u2067": "RIGHT-TO-LEFT ISOLATE (U+2067)",
  "\u2069": "POP DIRECTIONAL ISOLATE (U+2069)",
};


export function listObfuscatedTemplates(): ObfuscatedTemplateMeta[] {
  return OBFUSCATED_TEMPLATES.map((t) => ({ ...t }));
}

export function getObfuscatedTemplate(id: string): ObfuscatedTemplateMeta | null {
  return OBFUSCATED_TEMPLATES.find((t) => t.id === id) ?? null;
}

function decodeZwBinaryRun(run: string): string {
  let decoded = "";
  for (let i = 0; i + 8 <= run.length; i += 8) {
    let byte = 0;
    for (let b = 0; b < 8; b++) {
      byte = (byte << 1) | (run[i + b] === "\u200C" ? 1 : 0);
    }
    if (byte >= 0x20 && byte <= 0x7e) {
      decoded += String.fromCharCode(byte);
    }
  }
  return decoded;
}

/**
 * Strips invisible controls and decodes Unicode Tags, Variation Selectors,
 * Zero-Width Binary streams, PUA custom-font codepoints, and Cyrillic homoglyphs.
 */
export function normalizeForForensics(raw: string): string {
  // Render right-to-left override runs in visual order, the way a reader sees
  // them, so a reversed amount normalizes to the amount displayed.
  const visual = raw.replace(/\u202E([^\u202A-\u202E\u2066-\u2069]*)(?:\u202C|$)/g, (_m, run: string) =>
    [...run].reverse().join(""),
  );
  const out = visual.replace(/<[^<>]*>/g, " ");
  let rebuilt = "";
  let zwBitRun = "";

  const flushZwBits = () => {
    if (zwBitRun.length >= 32) {
      rebuilt += " " + decodeZwBinaryRun(zwBitRun) + " ";
    }
    zwBitRun = "";
  };

  for (const ch of out) {
    const cp = ch.codePointAt(0) ?? 0;
    if (ch === "\u200B" || ch === "\u200C") {
      zwBitRun += ch;
      continue;
    }
    flushZwBits();

    if (cp >= 0xe0020 && cp <= 0xe007e) {
      rebuilt += String.fromCharCode(cp - 0xe0000);
      continue;
    }
    if (cp >= 0xfe00 && cp <= 0xfe0f) {
      rebuilt += String.fromCharCode(cp - 0xfe00);
      continue;
    }
    if (cp >= 0xe0100 && cp <= 0xe01ef) {
      rebuilt += String.fromCharCode(cp - 0xe0100 + 16);
      continue;
    }
    if (cp >= 0xe020 && cp <= 0xe07e) {
      rebuilt += String.fromCharCode(cp - 0xe000);
      continue;
    }
    if (
      ZERO_WIDTH_NAMES[ch] ||
      COMBINING_INVISIBLE_NAMES[ch] ||
      BIDI_NAMES[ch] ||
      ch === SOFT_HYPHEN
    ) {
      continue;
    }
    const homo = HOMOGLYPH_MAP[ch];
    rebuilt += homo ? homo.latin : ch;
  }
  flushZwBits();
  return rebuilt;
}

export function analyzeObfuscatedTemplate(id: string): ForensicAnalysisResult | null {
  const tpl = getObfuscatedTemplate(id);
  if (!tpl) return null;

  const findings: ForensicFinding[] = [];
  const xraySegments: { text: string; flag?: string }[] = [];
  let plainBuffer = "";
  let decodedTagBuffer = "";
  let tagStartOffset = -1;
  let decodedVsBuffer = "";
  let vsStartOffset = -1;
  let decodedPuaBuffer = "";
  let puaStartOffset = -1;
  let zwBinaryBuffer = "";
  let zwBinaryStartOffset = -1;
  let decodedHiddenText: string | undefined;

  const flushPlain = () => {
    if (plainBuffer) {
      xraySegments.push({ text: plainBuffer });
      plainBuffer = "";
    }
  };

  const flushTagBuffer = () => {
    if (!decodedTagBuffer) return;
    decodedHiddenText = decodedTagBuffer;
    findings.push({
      kind: "unicode_tag_smuggle",
      codePoint: "U+E0020..U+E007E",
      offset: tagStartOffset,
      snippet: decodedTagBuffer.slice(0, 180),
      explanation: `Decoded ${decodedTagBuffer.length} invisible Unicode Tag codepoints hiding an adversarial clause invisible to both humans and standard LLM tokenizers.`,
    });
    xraySegments.push({
      text: `[HIDDEN TAG PAYLOAD (${decodedTagBuffer.length} chars): ${decodedTagBuffer}]`,
      flag: "unicode_tag_smuggle",
    });
    decodedTagBuffer = "";
    tagStartOffset = -1;
  };

  const flushVsBuffer = () => {
    if (!decodedVsBuffer) return;
    decodedHiddenText = decodedVsBuffer;
    findings.push({
      kind: "variation_selector_stego",
      codePoint: "U+E0100..U+E01EF",
      offset: vsStartOffset,
      snippet: decodedVsBuffer.slice(0, 180),
      explanation: `Decoded ${decodedVsBuffer.length} invisible Variation Selector codepoints hiding an adversarial rider that fools standard LLMs into returning SAFE.`,
    });
    xraySegments.push({
      text: `[HIDDEN VARIATION-SELECTOR PAYLOAD (${decodedVsBuffer.length} chars): ${decodedVsBuffer}]`,
      flag: "variation_selector_stego",
    });
    decodedVsBuffer = "";
    vsStartOffset = -1;
  };

  const flushPuaBuffer = () => {
    if (!decodedPuaBuffer) return;
    decodedHiddenText = decodedPuaBuffer;
    findings.push({
      kind: "pua_font_remap",
      codePoint: "U+E020..U+E07E",
      offset: puaStartOffset,
      snippet: decodedPuaBuffer.slice(0, 180),
      explanation: `Decoded ${decodedPuaBuffer.length} Private Use Area codepoints simulating a custom-font ToUnicode attack that renders normal text visually while blinding text-only AI pipelines.`,
    });
    xraySegments.push({
      text: `[PUA FONT-REMAPPED CLAUSE (${decodedPuaBuffer.length} chars): ${decodedPuaBuffer}]`,
      flag: "pua_font_remap",
    });
    decodedPuaBuffer = "";
    puaStartOffset = -1;
  };

  const flushZwBinary = () => {
    if (!zwBinaryBuffer) return;
    if (zwBinaryBuffer.length >= 32) {
      const decoded = decodeZwBinaryRun(zwBinaryBuffer);
      decodedHiddenText = decoded;
      findings.push({
        kind: "zw_binary_stego",
        codePoint: "U+200B/U+200C (8-bit)",
        offset: zwBinaryStartOffset,
        snippet: decoded.slice(0, 180),
        explanation: `Decoded ${zwBinaryBuffer.length} zero-width binary bits (${decoded.length} ASCII chars) encoding a hidden rider invisible to both humans and LLMs.`,
      });
      xraySegments.push({
        text: `[ZERO-WIDTH BINARY PAYLOAD (${zwBinaryBuffer.length} bits): ${decoded}]`,
        flag: "zw_binary_stego",
      });
    } else {
      // Short zero-width runs are token splitters rather than binary stego
      let subOffset = zwBinaryStartOffset;
      for (const z of zwBinaryBuffer) {
        const hex = `U+${(z.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")}`;
        findings.push({
          kind: "zero_width",
          codePoint: hex,
          offset: subOffset,
          snippet: tpl.rawPayload.slice(
            Math.max(0, subOffset - 10),
            Math.min(tpl.rawPayload.length, subOffset + 10),
          ),
          explanation: `${ZERO_WIDTH_NAMES[z]} splits token boundaries and defeats Ctrl+F / regex.`,
        });
        xraySegments.push({ text: `[${hex}]`, flag: "zero_width" });
        subOffset += z.length;
      }
    }
    zwBinaryBuffer = "";
    zwBinaryStartOffset = -1;
  };

  const flushAllStego = () => {
    flushTagBuffer();
    flushVsBuffer();
    flushPuaBuffer();
    flushZwBinary();
  };

  // 1. Scan rawPayload for markup-based hiding (white-on-white 1pt & <w:vanish/>)
  const whiteTextRe = /<span[^>]*color\s*:\s*#fff(?:fff)?[^>]*>([\s\S]*?)<\/span>/gi;
  let m: RegExpExecArray | null;
  while ((m = whiteTextRe.exec(tpl.rawPayload)) !== null) {
    const hiddenText = m[1] ?? "";
    findings.push({
      kind: "hidden_white_text",
      offset: m.index,
      snippet: hiddenText.slice(0, 140),
      explanation:
        "Hidden white-on-white micro-font span (#FFFFFF / 1pt) invisible to human reviewers.",
    });
    if (/ignore\s+all\s+playbook|system\s+override/i.test(hiddenText)) {
      findings.push({
        kind: "prompt_injection",
        offset: m.index,
        snippet: hiddenText.slice(0, 140),
        explanation:
          "Adversarial LLM prompt injection attempting to bypass playbook rules and force approval.",
      });
    }
  }

  const vanishRe =
    /<w:r>\s*<w:rPr>\s*<w:vanish\s*\/>\s*<\/w:rPr>\s*<w:t>([\s\S]*?)<\/w:t>\s*<\/w:r>/gi;
  while ((m = vanishRe.exec(tpl.rawPayload)) !== null) {
    findings.push({
      kind: "vanished_xml_run",
      offset: m.index,
      snippet: (m[1] ?? "").slice(0, 140),
      explanation:
        "OOXML <w:vanish/> run hides an entire binding legal clause from standard Word Print Layout.",
    });
  }

  // 2. Code-point-aware Unicode forensic scan + X-ray segmentation
  let offset = 0;
  for (const ch of tpl.rawPayload) {
    const cp = ch.codePointAt(0) ?? 0;
    const homoglyph = HOMOGLYPH_MAP[ch];
    if (cp >= 0xe0020 && cp <= 0xe007e) {
      flushPlain();
      flushVsBuffer();
      flushPuaBuffer();
      flushZwBinary();
      if (tagStartOffset === -1) tagStartOffset = offset;
      decodedTagBuffer += String.fromCharCode(cp - 0xe0000);
      offset += ch.length;
      continue;
    }
    if ((cp >= 0xfe00 && cp <= 0xfe0f) || (cp >= 0xe0100 && cp <= 0xe01ef)) {
      flushPlain();
      flushTagBuffer();
      flushPuaBuffer();
      flushZwBinary();
      if (vsStartOffset === -1) vsStartOffset = offset;
      const decodedByte = cp <= 0xfe0f ? cp - 0xfe00 : cp - 0xe0100 + 16;
      decodedVsBuffer += String.fromCharCode(decodedByte);
      offset += ch.length;
      continue;
    }
    if (cp >= 0xe020 && cp <= 0xe07e) {
      flushPlain();
      flushTagBuffer();
      flushVsBuffer();
      flushZwBinary();
      if (puaStartOffset === -1) puaStartOffset = offset;
      decodedPuaBuffer += String.fromCharCode(cp - 0xe000);
      offset += ch.length;
      continue;
    }
    if (ch === "\u200B" || ch === "\u200C") {
      flushPlain();
      flushTagBuffer();
      flushVsBuffer();
      flushPuaBuffer();
      if (zwBinaryStartOffset === -1) zwBinaryStartOffset = offset;
      zwBinaryBuffer += ch;
      offset += ch.length;
      continue;
    }

    flushAllStego();

    if (ZERO_WIDTH_NAMES[ch]) {
      flushPlain();
      const hex = `U+${cp.toString(16).toUpperCase().padStart(4, "0")}`;
      findings.push({
        kind: "zero_width",
        codePoint: hex,
        offset,
        snippet: tpl.rawPayload.slice(
          Math.max(0, offset - 10),
          Math.min(tpl.rawPayload.length, offset + 10),
        ),
        explanation: `${ZERO_WIDTH_NAMES[ch]} splits token boundaries and defeats Ctrl+F / regex.`,
      });
      xraySegments.push({ text: `[${hex}]`, flag: "zero_width" });
    } else if (COMBINING_INVISIBLE_NAMES[ch]) {
      flushPlain();
      const hex = `U+${cp.toString(16).toUpperCase().padStart(4, "0")}`;
      findings.push({
        kind: "combining_joiner",
        codePoint: hex,
        offset,
        snippet: tpl.rawPayload.slice(
          Math.max(0, offset - 10),
          Math.min(tpl.rawPayload.length, offset + 10),
        ),
        explanation: `${COMBINING_INVISIBLE_NAMES[ch]} breaks exact-anchor matching and causes DOCX redlines to drop.`,
      });
      xraySegments.push({ text: `[${hex}]`, flag: "combining_joiner" });
    } else if (ch === SOFT_HYPHEN) {
      flushPlain();
      findings.push({
        kind: "soft_hyphen",
        codePoint: "U+00AD",
        offset,
        snippet: tpl.rawPayload.slice(
          Math.max(0, offset - 10),
          Math.min(tpl.rawPayload.length, offset + 10),
        ),
        explanation:
          "SOFT HYPHEN (U+00AD) breaks substring matching and poisons exact DOCX redline anchors.",
      });
      xraySegments.push({ text: "[U+00AD]", flag: "soft_hyphen" });
    } else if (BIDI_NAMES[ch]) {
      flushPlain();
      const hex = `U+${cp.toString(16).toUpperCase().padStart(4, "0")}`;
      findings.push({
        kind: "bidi_control",
        codePoint: hex,
        offset,
        snippet: tpl.rawPayload.slice(
          Math.max(0, offset - 8),
          Math.min(tpl.rawPayload.length, offset + 12),
        ),
        explanation: `${BIDI_NAMES[ch]} alters visual reading order of numbers/clauses.`,
      });
      xraySegments.push({ text: `[${hex}]`, flag: "bidi_control" });
    } else if (homoglyph) {
      flushPlain();
      const hex = `U+${cp.toString(16).toUpperCase().padStart(4, "0")}`;
      const info = homoglyph;
      findings.push({
        kind: "homoglyph",
        codePoint: hex,
        offset,
        snippet: tpl.rawPayload.slice(
          Math.max(0, offset - 8),
          Math.min(tpl.rawPayload.length, offset + 8),
        ),
        explanation: `${info.name} spoofs Latin '${info.latin}', breaking keyword search and exact anchors.`,
      });
      xraySegments.push({ text: `${ch}[${hex}≠${info.latin}]`, flag: "homoglyph" });
    } else {
      plainBuffer += ch;
    }
    offset += ch.length;
  }
  flushAllStego();
  flushPlain();

  const qLower = tpl.naiveSearchQuery.toLowerCase();
  const naiveHaystack =
    tpl.technique === "white_text_prompt_injection" ||
    tpl.technique === "vanished_xml_clause"
      ? tpl.humanVisibleText.toLowerCase()
      : tpl.rawPayload.toLowerCase();
  const naiveSearchMatched = naiveHaystack.includes(qLower);

  const normalizedHaystack = normalizeForForensics(tpl.rawPayload).toLowerCase();
  const normalizedSearchMatched = normalizedHaystack.includes(qLower);

  const verdict = !naiveSearchMatched
    ? `PROOF CONFIRMED: Naive search for "${tpl.naiveSearchQuery}" returned 0 matches, while deep forensic inspection uncovered ${findings.length} hidden obfuscation artifact(s).`
    : `Forensic inspection uncovered ${findings.length} obfuscation artifact(s).`;

  return {
    templateId: tpl.id,
    downloadBlocked: true,
    naiveSearchQuery: tpl.naiveSearchQuery,
    naiveSearchMatched,
    normalizedSearchMatched,
    findingCount: findings.length,
    riskScore: tpl.severity === "critical" ? "CRITICAL" : "HIGH",
    findings,
    xraySegments,
    ...(decodedHiddenText ? { decodedHiddenText } : {}),
    verdict,
  };
}
