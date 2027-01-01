import { expect, test } from "bun:test";
import { repairExtract } from "../../shared/catalog";

const base = {
  agreement_type: "NDA",
  party_vocabulary: "disclosing party / recipient",
  summary: "s",
  ai_notes: "",
  intent_suggestion: null,
  intent_suggestion_reason: null,
};

const rule = (preferred: string) => ({
  id: "survival",
  topic: "Trade secret survival",
  preferred,
  alternates: [],
  avoid: "",
  risk: "green",
  sample_language: "",
  escalate_when: "Counsel",
  source_quote: "Trade secrets survive as long as they remain trade secrets.",
  raise_mode: "proactive",
  confidence: 1,
  rationale: "Survival matters.",
});

test("a substantive position that mentions a clause is kept", () => {
  const preferred = "Preserve confidentiality clause protections for trade secrets indefinitely, including after termination.";
  const repaired = repairExtract({ ...base, rules: [rule(preferred)] });
  expect(repaired.rules).toHaveLength(1);
  expect(repaired.rules[0]?.preferred).toBe(preferred);
});

test("a bare section pointer is treated as junk", () => {
  const repaired = repairExtract({ ...base, rules: [rule("Keep section 4 as drafted")] });
  expect(repaired.rules).toHaveLength(0);
});
