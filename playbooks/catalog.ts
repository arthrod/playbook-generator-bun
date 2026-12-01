import type { PlaybookRecord, PlaybookRule } from "../shared/types.ts";
import type {
  CatalogPlaybook,
  DecisionCatalogSummary,
  RedlineRule,
} from "../shared/processing_types.ts";

import pbMutualNda from "./pb-mutual-nda.json";
import pbSaasMsa from "./pb-saas-msa.json";
import pbCommercialLease from "./pb-commercial-lease.json";
import pbEmployment from "./pb-employment.json";
import pbLoanCredit from "./pb-loan-credit.json";
import pbDpa from "./pb-dpa.json";
import pbSoftwareLicense from "./pb-software-license.json";
import pbConsultingIca from "./pb-consulting-ica.json";
import pbVendorSupply from "./pb-vendor-supply.json";
import pbMaApa from "./pb-ma-apa.json";
import pbFundSideLetter from "./pb-fund-side-letter.json";
import pbVendorDataAi from "./pb-vendor-data-ai.json";
import pbUniversalOther from "./pb-universal-other.json";

export const UNIVERSAL_PLAYBOOK_ID = "pb-universal-other" as const;
export const UNIVERSAL_PLAYBOOK_ALIAS = "default-best-practices" as const;

const CATALOG_PLAYBOOKS: readonly CatalogPlaybook[] = [
  pbMutualNda as CatalogPlaybook,
  pbSaasMsa as CatalogPlaybook,
  pbCommercialLease as CatalogPlaybook,
  pbEmployment as CatalogPlaybook,
  pbLoanCredit as CatalogPlaybook,
  pbDpa as CatalogPlaybook,
  pbSoftwareLicense as CatalogPlaybook,
  pbConsultingIca as CatalogPlaybook,
  pbVendorSupply as CatalogPlaybook,
  pbMaApa as CatalogPlaybook,
  pbFundSideLetter as CatalogPlaybook,
  pbVendorDataAi as CatalogPlaybook,
  pbUniversalOther as CatalogPlaybook,
];

const CATALOG_BY_ID = new Map<string, CatalogPlaybook>(
  CATALOG_PLAYBOOKS.map((pb) => [pb.id, pb]),
);

/**
 * Returns all 13 catalog playbooks (12 specific agreements + 1 universal fallback).
 */
export function getCatalogPlaybooks(): CatalogPlaybook[] {
  return [...CATALOG_PLAYBOOKS];
}

/**
 * Resolves a catalog playbook by ID.
 * Maps alias `"default-best-practices"` -> `"pb-universal-other"`.
 * Returns `null` if not found.
 */
export function getCatalogPlaybookById(id: string): CatalogPlaybook | null {
  const normalized =
    id === UNIVERSAL_PLAYBOOK_ALIAS ? UNIVERSAL_PLAYBOOK_ID : id;
  return CATALOG_BY_ID.get(normalized) ?? null;
}

/**
 * Returns ONLY the 12 specific (non-universal) playbooks as compact
 * `{ id, title, description }` summaries for the 15-way Decision Model.
 * (The universal playbook corresponds to category `"other_agreement"`.)
 */
export function getDecisionCatalogSummaries(): DecisionCatalogSummary[] {
  return CATALOG_PLAYBOOKS.filter((pb) => !pb.isUniversal).map((pb) => ({
    id: pb.id,
    title: pb.title,
    description: pb.description,
  }));
}

function formatRuleGuidance(rule: PlaybookRule): string {
  const parts: string[] = [`Preferred (${rule.risk}): ${rule.preferred}`];
  if (rule.alternates.length > 0) {
    const alts = [...rule.alternates]
      .sort((a, b) => a.rank - b.rank)
      .map((a) => `[#${a.rank} ${a.risk}] ${a.text}`)
      .join(" | ");
    parts.push(`Alternates: ${alts}`);
  }
  if (rule.avoid.trim()) {
    parts.push(`Avoid (deal-breaker): ${rule.avoid}`);
  }
  if (rule.escalate_when.trim()) {
    parts.push(`Escalate when: ${rule.escalate_when}`);
  }
  if (rule.sample_language.trim()) {
    parts.push(`Sample language: "${rule.sample_language}"`);
  }
  return parts.join("\n");
}

/**
 * Converts a `CatalogPlaybook` or `PlaybookRecord`'s ACC rules into `RedlineRule[]`
 * for chunked redlining prompts.
 */
export function playbookRecordToRedlineRules(
  pb: CatalogPlaybook | PlaybookRecord,
): RedlineRule[] {
  const record: PlaybookRecord = "record" in pb ? pb.record : pb;
  return record.rules.map((rule) => ({
    id: rule.id,
    title: rule.topic,
    guidance: formatRuleGuidance(rule),
    severity: rule.risk === "red" ? "must" : "should",
    risk: rule.risk,
    preferred: rule.preferred,
    alternates: rule.alternates,
    avoid: rule.avoid,
    escalate_when: rule.escalate_when,
    sample_language: rule.sample_language,
    raise_mode: rule.raise_mode,
  }));
}
