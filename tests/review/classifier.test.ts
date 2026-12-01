import { describe, expect, it } from "bun:test";
import type {
  ClassificationResult,
  Paragraph,
} from "../../shared/processing_types.ts";
import { getDecisionCatalogSummaries } from "../../playbooks/catalog.ts";
import {
  assertClassification,
  buildClassificationPrompt,
  extractClassificationSample,
  repairClassification,
} from "../../src/review/classifier.ts";
import { FakeLlmProvider } from "../../src/llm/fake.ts";

const CATALOG = getDecisionCatalogSummaries();
const VALID_IDS = CATALOG.map((c) => c.id);

describe("15-way Document Classification Model (src/review/classifier.ts)", () => {
  it("extractClassificationSample returns full document losslessly when within maxChars", () => {
    const paragraphs: Paragraph[] = [
      { id: "p0", index: 0, text: "MUTUAL NON-DISCLOSURE AGREEMENT", sectionPath: [] },
      { id: "p1", index: 1, text: "This Agreement is entered into between Acme Corp and Beta LLC.", sectionPath: ["Recitals"] },
      { id: "p2", index: 2, text: "Governing law shall be the State of Delaware.", sectionPath: ["General"] },
    ];
    const sample = extractClassificationSample(paragraphs, 7500);
    expect(sample).toContain("[p0] MUTUAL NON-DISCLOSURE AGREEMENT");
    expect(sample).toContain("[p1] (Recitals) This Agreement is entered into");
    expect(sample).toContain("[p2] (General) Governing law shall be the State of Delaware.");
    expect(sample).not.toContain("=== OPENING CLAUSES ===");
  });

  it("extractClassificationSample samples opening, deduplicated section outline, and closing within maxChars for long docs", () => {
    const paragraphs: Paragraph[] = [];
    for (let i = 0; i < 80; i++) {
      const section = `Section ${Math.floor(i / 8) + 1}. Clause Group ${Math.floor(i / 8) + 1}`;
      paragraphs.push({
        id: `p${i}`,
        index: i,
        text: `Paragraph ${i} body text with commercial covenants and obligations repeated for length. `.repeat(4),
        sectionPath: [section],
      });
    }
    paragraphs[0].text = "OPENING TITLE: MASTER COMMERCIAL AGREEMENT BETWEEN ALPHA AND OMEGA";
    paragraphs[79].text = "IN WITNESS WHEREOF, the parties execute this agreement under Delaware law.";

    const sample = extractClassificationSample(paragraphs, 4000);
    expect(sample.length).toBeLessThanOrEqual(4000);
    expect(sample).toContain("=== OPENING CLAUSES ===");
    expect(sample).toContain("OPENING TITLE: MASTER COMMERCIAL AGREEMENT");
    expect(sample).toContain("=== SECTION OUTLINE ===");
    expect(sample).toContain("=== CLOSING CLAUSES ===");
    expect(sample).toContain("IN WITNESS WHEREOF");
  });

  it("buildClassificationPrompt lists all 10 catalog playbooks, all 3 non-catalog buckets, and forbids SaaS default", () => {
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
  });

  it("rejects a malformed category and preserves explicit universal routing", () => {
    expect(() => repairClassification({
      category: "not_a_legal_docment",
      detected_document_type: "Recipe",
    }, VALID_IDS)).toThrow("Invalid classification category");
    expect(() => repairClassification({}, VALID_IDS)).toThrow("Invalid classification category");

    const otherAgreement = repairClassification({ category: "other_agreement" }, VALID_IDS);
    expect(otherAgreement.category).toBe("other_agreement");
    expect(otherAgreement.matched_playbook_id).toBeNull();
    expect(otherAgreement.confidence).toBe(0.5);
    expect(() => assertClassification(otherAgreement, VALID_IDS)).not.toThrow();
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

  it("classifies all 13 outcomes accurately (all 10 playbooks + 3 non-catalog buckets)", async () => {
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
        name: "11. Other Agreement",
        filename: "joint-venture.docx",
        sample: "STRATEGIC JOINT VENTURE AGREEMENT. WHEREAS the parties hereby agrees to co-develop regional hospitality venues under Delaware governing law.",
        expectedCategory: "other_agreement",
        expectedPlaybookId: null,
      },
      {
        name: "12. Other Legal Document",
        filename: "non-agreement-legal.docx",
        sample: "INTERNAL LEGAL MEMORANDUM. TO: General Counsel. RE: Nominative Fair Use Defense Under the Lanham Act.",
        expectedCategory: "other_legal_document",
        expectedPlaybookId: null,
      },
      {
        name: "13. Not a Legal Document",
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

it("samples a non-overlapping closing tail from a single long paragraph", () => {
  const opening = "Opening agreement terms.";
  const closing = "IN WITNESS WHEREOF, the parties sign.";
  const paragraph: Paragraph = {
    id: "p1", index: 0, text: `${opening} ${"x".repeat(300)} ${closing}`, sectionPath: [],
  };
  const sample = extractClassificationSample([paragraph], 200);

  expect(sample).toContain(opening);
  expect(sample).toContain("=== CLOSING CLAUSES ===");
  expect(sample.endsWith(closing)).toBe(true);
  expect(sample.length).toBeLessThanOrEqual(200);
  expect(sample.match(/x/g)?.length ?? 0).toBeLessThan(300);
});

it("describes the number of routing outcomes using the supplied catalog", () => {
  const extended = [...CATALOG, {
    id: "pb-franchise", title: "Franchise Agreement", description: "Franchisor and franchisee terms.",
  }];
  const { system } = buildClassificationPrompt("Example franchise", "sample.docx", extended);

  expect(system).toContain('id="pb-franchise"');
  expect(system).toContain("13 specific commercial agreement playbooks");
  expect(system).toContain("16 mutually exclusive outcomes");
});
