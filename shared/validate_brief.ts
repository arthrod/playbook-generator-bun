import type { PlaybookBrief } from "./types";

const INTENTS = new Set([
  "full_playbook",
  "format_only",
  "single_clause",
  "counter_paper",
  "unsure",
]);
const AUDIENCES = new Set([
  "legal",
  "procurement",
  "sales",
  "business",
  "external_counsel",
  "mixed",
]);
const GRANS = new Set(["low", "default", "high"]);

export function validateBrief(b: unknown): PlaybookBrief | string {
  if (!b || typeof b !== "object") return "missing brief";
  const o = b as Record<string, unknown>;
  if (!INTENTS.has(String(o.intent))) return "invalid brief.intent";
  const audience = String(o.audience ?? "legal");
  if (!AUDIENCES.has(audience)) return "invalid brief.audience";
  const gran = String(o.granularity ?? "default");
  if (!GRANS.has(gran)) return "invalid brief.granularity";
  // our_side is free-form (custom roles allowed)
  const our_side = String(o.our_side ?? "unknown").trim() || "unknown";
  return {
    intent: o.intent as PlaybookBrief["intent"],
    focus: String(o.focus ?? ""),
    name: String(o.name ?? "").trim(),
    audience: audience as PlaybookBrief["audience"],
    our_side,
    contract_type: String(o.contract_type ?? ""),
    granularity: gran as PlaybookBrief["granularity"],
    notes: String(o.notes ?? ""),
    governing_law: String(o.governing_law ?? ""),
  };
}

