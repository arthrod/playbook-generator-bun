import { describe, expect, it } from "bun:test";
import { assertPlaybookRecord } from "../../shared/catalog.ts";
import {
  getCatalogPlaybookById,
  getCatalogPlaybooks,
  getDecisionCatalogSummaries,
  playbookRecordToRedlineRules,
  UNIVERSAL_PLAYBOOK_ALIAS,
  UNIVERSAL_PLAYBOOK_ID,
} from "../../playbooks/catalog.ts";

describe("playbooks/catalog.ts (12 specific + 1 universal ACC playbooks)", () => {
  it("exposes 13 playbooks: 12 specific + 1 universal fallback", () => {
    const all = getCatalogPlaybooks();
    expect(all.length).toBe(13);

    const specific = all.filter((p) => !p.isUniversal);
    const universal = all.filter((p) => p.isUniversal);
    expect(specific.length).toBe(12);
    expect(universal.length).toBe(1);
    expect(universal[0].id).toBe(UNIVERSAL_PLAYBOOK_ID);

    const uniqueIds = new Set(all.map((p) => p.id));
    expect(uniqueIds.size).toBe(13);
    expect(uniqueIds.has("pb-fund-side-letter")).toBe(true);
    expect(uniqueIds.has("pb-vendor-data-ai")).toBe(true);
  });

  it("resolves alias default-best-practices to pb-universal-other and returns null for unknown IDs", () => {
    const aliased = getCatalogPlaybookById(UNIVERSAL_PLAYBOOK_ALIAS);
    expect(aliased).not.toBeNull();
    expect(aliased?.id).toBe(UNIVERSAL_PLAYBOOK_ID);
    expect(aliased?.isUniversal).toBe(true);

    expect(getCatalogPlaybookById("pb-mutual-nda")?.title).toBe(
      "Mutual Non-Disclosure Agreement",
    );
    expect(getCatalogPlaybookById("does-not-exist")).toBeNull();
  });

  it("returns exactly 12 non-universal summaries for the 15-way Decision Model", () => {
    const summaries = getDecisionCatalogSummaries();
    expect(summaries.length).toBe(12);
    for (const s of summaries) {
      expect(s.id).not.toBe(UNIVERSAL_PLAYBOOK_ID);
      expect(s.title.trim().length).toBeGreaterThan(3);
      expect(s.description.trim().length).toBeGreaterThan(20);
    }
  });

  it("limits the loan assignment consent exception to a continuing default", () => {
    const loan = getCatalogPlaybookById("pb-loan-credit");
    const assignment = loan?.record.rules.find((rule) => rule.id === "loan-assignment-dqs");

    expect(assignment?.sample_language).toMatch(
      /while no payment or bankruptcy event of default is continuing, lender shall not assign .* without borrower's prior written consent/i,
    );
    expect(assignment?.sample_language).toContain(
      "Under no circumstances may Lender assign or sell a participation to any Disqualified Institution.",
    );
  });

  it("passes assertPlaybookRecord for all 13 playbooks with 6-8 substantive rules and zero SaaS leakage on non-SaaS agreements", () => {
    const all = getCatalogPlaybooks();
    for (const pb of all) {
      expect(() => assertPlaybookRecord(pb.record)).not.toThrow();
      expect(pb.record.rules.length).toBeGreaterThanOrEqual(6);
      expect(pb.record.rules.length).toBeLessThanOrEqual(8);
      expect(pb.record.agreement_type?.trim().length).toBeGreaterThan(0);
      expect(pb.record.party_vocabulary?.trim().length).toBeGreaterThan(0);

      // Every playbook should have at least 1 red rule so severity:"must" is exercised
      const redCount = pb.record.rules.filter((r) => r.risk === "red").length;
      expect(redCount).toBeGreaterThanOrEqual(1);

      const ruleIds = new Set(pb.record.rules.map((r) => r.id));
      expect(ruleIds.size).toBe(pb.record.rules.length);

      for (const r of pb.record.rules) {
        expect(r.preferred.trim().length).toBeGreaterThan(20);
        expect(r.alternates.length).toBeGreaterThanOrEqual(1);
        expect(r.avoid.trim().length).toBeGreaterThan(10);
        expect(r.sample_language.trim().length).toBeGreaterThan(20);
        expect(r.escalate_when.trim().length).toBeGreaterThan(10);
        expect(r.source_quote.trim().length).toBeGreaterThan(10);
      }

      // Varied customers rule: no SaaS default leakage on non-SaaS playbooks
      if (pb.id !== "pb-saas-msa") {
        expect(JSON.stringify(pb)).not.toMatch(/\bSaaS\b/i);
      }
    }
  });

  it("converts CatalogPlaybook and PlaybookRecord into RedlineRule[] cleanly", () => {
    const nda = getCatalogPlaybookById("pb-mutual-nda");
    expect(nda).not.toBeNull();
    const rulesFromCatalog = playbookRecordToRedlineRules(nda!);
    const rulesFromRecord = playbookRecordToRedlineRules(nda!.record);

    expect(rulesFromCatalog.length).toBe(nda!.record.rules.length);
    expect(rulesFromRecord.length).toBe(nda!.record.rules.length);

    for (const r of rulesFromCatalog) {
      expect(r.severity).toBe(r.risk === "red" ? "must" : "should");
      expect(r.guidance).toContain("Preferred");
      expect(r.guidance).toContain("Avoid");
    }
  });
});
