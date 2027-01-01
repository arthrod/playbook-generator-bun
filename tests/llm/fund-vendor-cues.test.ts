import { describe, expect, it } from "bun:test";
import { getDecisionCatalogSummaries } from "../../playbooks/catalog.ts";
import { FakeLlmProvider } from "../../src/llm/fake.ts";

const CATALOG = getDecisionCatalogSummaries();

describe("fake classifier cues restored from main", () => {
  it("matches an LP side letter to pb-fund-side-letter", async () => {
    const fake = new FakeLlmProvider();
    const result = await fake.classifyDocument(
      "SIDE LETTER AGREEMENT. This side letter supplements the Limited Partnership Agreement and grants most favored nation rights on the management fee.",
      "lp-side-letter.docx",
      CATALOG,
    );
    expect(result.category).toBe("matched_playbook");
    expect(result.matched_playbook_id).toBe("pb-fund-side-letter");
  });

  it("matches AI vendor terms to pb-vendor-data-ai", async () => {
    const fake = new FakeLlmProvider();
    const result = await fake.classifyDocument(
      "These vendor terms cover an AI document assistant. The vendor may train machine learning models on customer data and send inputs to AI model providers under a license to customer data.",
      "vendor-ai-terms.docx",
      CATALOG,
    );
    expect(result.category).toBe("matched_playbook");
    expect(result.matched_playbook_id).toBe("pb-vendor-data-ai");
  });
});
