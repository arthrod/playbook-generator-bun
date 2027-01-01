import { describe, expect, it } from "bun:test";
import type {
  ClassificationResult,
  Paragraph,
} from "../../shared/processing_types.ts";
import { getDecisionCatalogSummaries } from "../../playbooks/catalog.ts";
import {
  assertClassification,
  buildClassificationPrompt,
  classificationParts,
  combineClassifications,
  repairClassification,
} from "../../src/review/classifier.ts";
import { FakeLlmProvider } from "../../src/llm/fake.ts";

const CATALOG = getDecisionCatalogSummaries();
const VALID_IDS = CATALOG.map((c) => c.id);

describe("15-way Document Classification Model (src/review/classifier.ts)", () => {
  it("sends the whole document for classification, however long", () => {
    const paragraphs: Paragraph[] = Array.from({ length: 4000 }, (_, i) => ({
      id: `p${i}`,
      index: i,
      text: `Paragraph ${i} sets out commercial covenants, representations, warranties, remedies and notices between the parties to this agreement.`.repeat(2),
      sectionPath: [`Section ${i}`],
    }));
    const parts = classificationParts(paragraphs);
    expect(parts.length).toBeGreaterThan(1);
    const sent = parts.join("");
    const expected = paragraphs.map((p) => `[${p.id}] (${p.sectionPath.join(" > ")}) ${p.text}`).join("\n");
    expect(sent).toBe(expected);
  });

  it("the most specific reading of any part names the document", () => {
    const base = { matched_playbook_id: null, detected_document_type: "x", rationale: "x" };
    const combined = combineClassifications([
      { ...base, category: "not_a_legal_document", confidence: 0.99 },
      { ...base, category: "matched_playbook", matched_playbook_id: "a", confidence: 0.6 },
      { ...base, category: "matched_playbook", matched_playbook_id: "b", confidence: 0.8 },
    ]);
    expect(combined.matched_playbook_id).toBe("b");
  });

  it("buildClassificationPrompt lists all 12 catalog playbooks, all 3 non-catalog buckets, and forbids SaaS default", () => {
    const { system, user } = buildClassificationPrompt(
      "Sample loan facility text between Lender and Borrower.",
      "credit-facility.docx",
      CATALOG,
    );

    expect(CATALOG.length).toBe(12);
    for (const item of CATALOG) {
      expect(system).toContain(item.id);
      expect(system).toContain(item.title);
      expect(system).toContain(item.description);
    }
    expect(system).toContain("other_agreement");
    expect(system).toContain("other_legal_document");
    expect(system).toContain("not_a_legal_document");
    expect(system).toContain("NO SaaS default");
    expect(user).toContain("credit-facility.docx");
    expect(user).toContain("Lender and Borrower");
  });

  it("repairClassification enforces invariants and downgrades unknown/universal matched_playbook_id to other_agreement", () => {
    const unknownMatch = repairClassification(
      {
        category: "matched_playbook",
        matched_playbook_id: "pb-universal-other",
        detected_document_type: "Joint Venture Agreement",
        confidence: 1.4,
        rationale: "Commercial JV.",
      },
      VALID_IDS,
    );
    expect(unknownMatch.category).toBe("other_agreement");
    expect(unknownMatch.matched_playbook_id).toBeNull();
    expect(unknownMatch.confidence).toBe(1);
    expect(() => assertClassification(unknownMatch, VALID_IDS)).not.toThrow();

    const nonMatchedWithId = repairClassification(
      {
        category: "other_legal_document",
        matched_playbook_id: "pb-mutual-nda",
        detected_document_type: "Legal Memo",
        confidence: -0.2,
        rationale: "Internal memo.",
      },
      VALID_IDS,
    );
    expect(nonMatchedWithId.category).toBe("other_legal_document");
    expect(nonMatchedWithId.matched_playbook_id).toBeNull();
    expect(nonMatchedWithId.confidence).toBe(0);
    expect(() => assertClassification(nonMatchedWithId, VALID_IDS)).not.toThrow();

    const badCategory = repairClassification(
      {
        category: "totally_made_up",
        matched_playbook_id: null,
        detected_document_type: "",
        confidence: Number.NaN,
        rationale: "",
      },
      VALID_IDS,
    );
    expect(badCategory.category).toBe("other_agreement");
    expect(badCategory.confidence).toBe(0.5);
    expect(badCategory.detected_document_type.length).toBeGreaterThan(0);
    expect(badCategory.rationale.length).toBeGreaterThan(0);
    expect(() => assertClassification(badCategory, VALID_IDS)).not.toThrow();
  });

  it("assertClassification throws on every invariant violation", () => {
    const validBase: ClassificationResult = {
      category: "matched_playbook",
      matched_playbook_id: "pb-mutual-nda",
      detected_document_type: "Mutual NDA",
      confidence: 0.9,
      rationale: "Contains Disclosing Party and Receiving Party confidentiality terms.",
    };
    expect(() => assertClassification(validBase, VALID_IDS)).not.toThrow();

    expect(() =>
      assertClassification(
        { ...validBase, matched_playbook_id: null },
        VALID_IDS,
      ),
    ).toThrow();
    expect(() =>
      assertClassification(
        { ...validBase, matched_playbook_id: "pb-nonexistent" },
        VALID_IDS,
      ),
    ).toThrow();
    expect(() =>
      assertClassification(
        {
          ...validBase,
          category: "other_agreement",
          matched_playbook_id: "pb-mutual-nda",
        },
        VALID_IDS,
      ),
    ).toThrow();
    expect(() =>
      assertClassification({ ...validBase, confidence: 1.5 }, VALID_IDS),
    ).toThrow();
    expect(() =>
      assertClassification({ ...validBase, confidence: Number.NaN }, VALID_IDS),
    ).toThrow();
    expect(() =>
      assertClassification({ ...validBase, detected_document_type: "   " }, VALID_IDS),
    ).toThrow();
    expect(() =>
      assertClassification({ ...validBase, rationale: "" }, VALID_IDS),
    ).toThrow();
  });

  it("classifies all 15 outcomes accurately (all 12 playbooks + 3 non-catalog buckets)", async () => {
    const fake = new FakeLlmProvider();
    const cases: Array<{
      name: string;
      filename: string;
      sample: string;
      expectedCategory: ClassificationResult["category"];
      expectedPlaybookId: string | null;
    }> = [
      {
        name: "1. Mutual NDA",
        filename: "acme-nda.docx",
        sample: "MUTUAL NON-DISCLOSURE AGREEMENT between Disclosing Party and Receiving Party governing Confidential Information.",
        expectedCategory: "matched_playbook",
        expectedPlaybookId: "pb-mutual-nda",
      },
      {
        name: "2. SaaS MSA",
        filename: "cloud-msa.docx",
        sample: "SAAS SUBSCRIPTION AND MASTER SERVICES AGREEMENT covering cloud software subscription services, SLA uptime commitment, and SOC 2 security.",
        expectedCategory: "matched_playbook",
        expectedPlaybookId: "pb-saas-msa",
      },
      {
        name: "3. Commercial Lease",
        filename: "office-lease.docx",
        sample: "COMMERCIAL OFFICE LEASE AGREEMENT between Landlord and Tenant for leased premises with Base Rent and operating expenses.",
        expectedCategory: "matched_playbook",
        expectedPlaybookId: "pb-commercial-lease",
      },
      {
        name: "4. Employment Agreement",
        filename: "exec-employment.docx",
        sample: "EMPLOYMENT AGREEMENT establishing at-will employment between Employer and Employee, base salary, and severance benefits.",
        expectedCategory: "matched_playbook",
        expectedPlaybookId: "pb-employment",
      },
      {
        name: "5. Loan & Credit Facility",
        filename: "senior-credit.docx",
        sample: "SENIOR CREDIT FACILITY AND LOAN AGREEMENT between Lender and Borrower with SOFR interest, leverage ratio financial covenants, and events of default.",
        expectedCategory: "matched_playbook",
        expectedPlaybookId: "pb-loan-credit",
      },
      {
        name: "6. Data Processing Agreement",
        filename: "gdpr-dpa.docx",
        sample: "DATA PROCESSING AGREEMENT between Data Controller and Data Processor governing personal data, sub-processor lists, and GDPR breach notice.",
        expectedCategory: "matched_playbook",
        expectedPlaybookId: "pb-dpa",
      },
      {
        name: "7. Enterprise Software License",
        filename: "onprem-license.docx",
        sample: "ENTERPRISE SOFTWARE LICENSE AGREEMENT between Licensor and Licensee for self-hosted on-premise software with source code escrow.",
        expectedCategory: "matched_playbook",
        expectedPlaybookId: "pb-software-license",
      },
      {
        name: "8. Independent Contractor / Consulting",
        filename: "consultant-ica.docx",
        sample: "INDEPENDENT CONTRACTOR AND CONSULTING AGREEMENT between Company and Consultant covering milestone deliverables and work made for hire.",
        expectedCategory: "matched_playbook",
        expectedPlaybookId: "pb-consulting-ica",
      },
      {
        name: "9. Vendor Master Supply",
        filename: "supply-procurement.docx",
        sample: "MASTER SUPPLY AGREEMENT AND PROCUREMENT AGREEMENT between Buyer and Supplier for manufacturing purchase orders and FOB delivery and title.",
        expectedCategory: "matched_playbook",
        expectedPlaybookId: "pb-vendor-supply",
      },
      {
        name: "10. M&A Asset Purchase Agreement",
        filename: "project-apollo-apa.docx",
        sample: "ASSET PURCHASE AGREEMENT between Buyer and Seller for Purchased Assets, Excluded Liabilities, and Working Capital Adjustment escrow.",
        expectedCategory: "matched_playbook",
        expectedPlaybookId: "pb-ma-apa",
      },
      {
        name: "11. Private Fund LP Side Letter",
        filename: "lp-side-letter.docx",
        sample: "SIDE LETTER AGREEMENT supplementing the Limited Partnership Agreement. The Limited Partner is entitled to most favored nation treatment and a reduced management fee.",
        expectedCategory: "matched_playbook",
        expectedPlaybookId: "pb-fund-side-letter",
      },
      {
        name: "12. Vendor Data Rights and AI Training",
        filename: "vendor-ai-terms.docx",
        sample: "VENDOR TERMS for an AI document assistant. Vendor may use customer data to train machine learning models and shares inputs with AI model providers under a license to customer data.",
        expectedCategory: "matched_playbook",
        expectedPlaybookId: "pb-vendor-data-ai",
      },
      {
        name: "13. Other Agreement",
        filename: "joint-venture.docx",
        sample: "STRATEGIC JOINT VENTURE AGREEMENT. WHEREAS the parties hereby agrees to co-develop regional hospitality venues under Delaware governing law.",
        expectedCategory: "other_agreement",
        expectedPlaybookId: null,
      },
      {
        name: "14. Other Legal Document",
        filename: "non-agreement-legal.docx",
        sample: "INTERNAL LEGAL MEMORANDUM. TO: General Counsel. RE: Nominative Fair Use Defense Under the Lanham Act.",
        expectedCategory: "other_legal_document",
        expectedPlaybookId: null,
      },
      {
        name: "15. Not a Legal Document",
        filename: "not-legal.docx",
        sample: "Classic Dark Chocolate Cake Recipe. Ingredients: 2 cups flour, 3 tablespoons cocoa. Preheat the oven to 350F and bake for 30 minutes.",
        expectedCategory: "not_a_legal_document",
        expectedPlaybookId: null,
      },
    ];

    for (const tc of cases) {
      const result = await fake.classifyDocument(tc.sample, tc.filename, CATALOG);
      assertClassification(result, VALID_IDS);
      expect(result.category).toBe(tc.expectedCategory);
      expect(result.matched_playbook_id).toBe(tc.expectedPlaybookId);
    }
  });
});
