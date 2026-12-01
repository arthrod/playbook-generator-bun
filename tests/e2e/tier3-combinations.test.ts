import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import {
  generateCleanNdaDocx,
  generateCounterpartyRedlinedDocx,
  generateNotLegalDocx,
  generateTextPdf,
  inspectDocxZip,
} from "./fixtures.ts";
import {
  DEFAULT_MOCK_API_KEY,
  startTestServer,
  uploadReview,
  waitForReview,
  type CatalogPlaybook,
  type TestServerHandle,
} from "./harness.ts";
import {
  createMockOpenRouterServer,
  type MockOpenRouterHandle,
} from "./mock-openrouter-server.ts";

describe("Tier 3 — Pairwise Feature Combinations E2E Tests (T3.1–T3.4)", () => {
  let mock: MockOpenRouterHandle;
  let server: TestServerHandle;

  beforeAll(async () => {
    mock = createMockOpenRouterServer();
    server = await startTestServer({
      llmMode: "openrouter",
      openRouterBaseUrl: mock.baseUrl,
      openRouterApiKey: DEFAULT_MOCK_API_KEY,
      openRouterModel: "openrouter/free",
    });
  });

  beforeEach(() => {
    mock.reset();
  });

  afterAll(async () => {
    await server?.stop();
    mock?.stop();
  });

  test("T3.1: Counterparty-redlined DOCX + auto-classification + mock OpenRouter preserves revisions and injects global assessment", async () => {
    const upload = await uploadReview(server, {
      fileName: "counterparty-redlined.docx",
      bytes: generateCounterpartyRedlinedDocx(),
    });
    expect(upload.status).toBe(202);
    const review = await waitForReview(server, upload.reviewId!);

    expect(review.selection_mode).toBe("auto");
    expect(review.status).toBe("done");
    expect(review.outcome).toBe("redlined");
    expect(review.classification?.category).toBe("matched_playbook");
    expect(review.classification?.matched_playbook_id).toBe("pb-mutual-nda");
    expect(review.prior_draft?.isCounterpartyResponse).toBe(true);
    expect(review.prior_draft?.authors).toContain("Counterparty Counsel");

    const classifyCalls = mock.requests.filter((r) => r.detectedKind === "classify");
    expect(classifyCalls.length).toBeGreaterThanOrEqual(1);

    const cpChunkCalls = mock.requests.filter(
      (r) => r.detectedKind === "review_chunk_counterparty",
    );
    expect(cpChunkCalls.length).toBeGreaterThanOrEqual(1);

    const docxRes = await fetch(`${server.baseUrl}/api/reviews/${review.id}/docx`, { headers: server.adminHeaders() });
    expect(docxRes.status).toBe(200);
    const inspected = inspectDocxZip(new Uint8Array(await docxRes.arrayBuffer()));
    expect(inspected.trackedChangeAuthors).toContain("Counterparty Counsel");
    expect(inspected.insertionCount + inspected.deletionCount).toBeGreaterThanOrEqual(3);

    const normalizeWs = (s: string) => s.replace(/\s+/g, " ").trim();
    const trimmedGeneral = normalizeWs(review.general_comment ?? "");
    expect(trimmedGeneral.length).toBeGreaterThan(0);
    expect(inspected.comments.some((c) => normalizeWs(c.text) === trimmedGeneral)).toBe(true);
  });

  test("T3.2: Extractable Franchise PDF + auto-classification routes to universal rules with 'reconstructed' warning", async () => {
    const franchisePdf = generateTextPdf("COMMERCIAL FRANCHISE AGREEMENT", [
      "COMMERCIAL FRANCHISE AGREEMENT",
      "This Commercial Franchise Agreement is entered into between Golden Hearth Franchisor LLC and Pacific Coast Franchisee Inc.",
      "1. Territory Grant. Franchisor grants Franchisee an exclusive territory to operate branded dining outlets.",
      "2. Royalties. Franchisee shall pay a continuing monthly royalty equal to six percent of gross sales.",
      "3. Brand Standards. Franchisee shall comply with all brand standards and quality audit requirements.",
    ]);

    const upload = await uploadReview(server, {
      fileName: "franchise.pdf",
      bytes: franchisePdf,
    });
    expect(upload.status).toBe(202);
    const review = await waitForReview(server, upload.reviewId!);

    expect(review.kind).toBe("pdf");
    expect(review.selection_mode).toBe("auto");
    expect(review.status).toBe("done");
    expect(review.outcome).toBe("redlined");
    expect(review.warnings.some((w) => /reconstructed/i.test(w))).toBe(true);
    expect(review.classification?.category).toBe("other_agreement");
    expect(
      review.playbook_id === "pb-universal-other" ||
        review.playbook_id === "default-best-practices",
    ).toBe(true);

    const docxRes = await fetch(`${server.baseUrl}/api/reviews/${review.id}/docx`, { headers: server.adminHeaders() });
    expect(docxRes.status).toBe(200);
    const inspected = inspectDocxZip(new Uint8Array(await docxRes.arrayBuffer()));
    expect(inspected.hasTrackedChanges).toBe(true);

    const pdfRes = await fetch(`${server.baseUrl}/api/reviews/${review.id}/preview.pdf`, { headers: server.adminHeaders() });
    expect(pdfRes.status).toBe(200);
    const pdfBytes = new Uint8Array(await pdfRes.arrayBuffer());
    expect(new TextDecoder().decode(pdfBytes.subarray(0, 5))).toBe("%PDF-");
  });

  test("T3.3: Manual playbook override bypasses classifier even on non-legal document", async () => {
    const upload = await uploadReview(server, {
      fileName: "not-legal.docx",
      bytes: generateNotLegalDocx(),
      playbookId: "pb-mutual-nda",
    });
    expect(upload.status).toBe(202);
    const review = await waitForReview(server, upload.reviewId!);

    expect(review.selection_mode).toBe("manual");
    expect(review.playbook_id).toBe("pb-mutual-nda");
    expect(review.status).toBe("done");
    expect(review.outcome).toBe("redlined");

    const classifyCalls = mock.requests.filter((r) => r.detectedKind === "classify");
    expect(classifyCalls.length).toBe(0);
  });

  test("T3.4: Clean DOCX processed against newly created custom playbook propagates custom rules to LLM prompt", async () => {
    const customPlaybook: CatalogPlaybook = {
      id: "pb-custom-e2e",
      title: "Specialty Quantum NDA Playbook",
      description: "Custom playbook verifying end-to-end rule propagation into chunk prompts.",
      isUniversal: false,
      version: 1,
      record: {
        name: "Specialty Quantum NDA Playbook",
        brief: {
          intent: "full_playbook",
          focus: "",
          name: "Specialty Quantum NDA Playbook",
          audience: "legal",
          our_side: "quantum lab",
          contract_type: "Quantum Hardware NDA",
          granularity: "default",
          notes: "Custom playbook for Tier 3 E2E test.",
          governing_law: "Delaware",
        },
        agreement_type: "Quantum Hardware NDA",
        party_vocabulary: "Quantum Lab / Vendor",
        summary: "Strict hardware schematic protection rules for quantum R&D NDAs.",
        ai_notes: "E2E test fixture playbook.",
        source_excerpt: "Confidential Information.",
        source_filename: "quantum-nda.docx",
        rules: [
          {
            id: "rule-cryogenic-exclusivity",
            topic: "Cryogenic Prototype Exclusivity",
            preferred: "Strict 7-year confidentiality for cryogenic qubit schematics.",
            alternates: [
              {
                rank: 1,
                text: "5-year confidentiality with audit right.",
                risk: "yellow",
              },
            ],
            avoid: "Any residual-knowledge carveout for hardware engineers.",
            risk: "red",
            escalate_when: "Vendor proposes residuals clause.",
            sample_language: "No residual knowledge exception applies to hardware schematics.",
            raise_mode: "proactive",
            source_quote: "Confidential Information.",
            confidence: 0.96,
            rationale: "Hardware schematics require extended protection without residuals exceptions.",
          },
        ],
      },
    };

    const createRes = await fetch(`${server.baseUrl}/api/processing/playbooks`, {
      method: "POST",
      headers: { ...server.adminHeaders(), "content-type": "application/json" },
      body: JSON.stringify(customPlaybook),
    });
    expect(createRes.status).toBe(201);

    const upload = await uploadReview(server, {
      fileName: "small-nda.docx",
      bytes: generateCleanNdaDocx(),
      playbookId: "pb-custom-e2e",
    });
    expect(upload.status).toBe(202);
    const review = await waitForReview(server, upload.reviewId!);

    expect(review.status).toBe("done");
    expect(review.outcome).toBe("redlined");
    expect(review.playbook_id).toBe("pb-custom-e2e");

    const chunkCalls = mock.requests.filter((r) => r.detectedKind === "review_chunk");
    expect(chunkCalls.length).toBeGreaterThanOrEqual(1);
    const combinedPrompt = chunkCalls
      .flatMap((c) => c.messages.map((m) => m.content))
      .join("\n");
    expect(combinedPrompt).toContain("Cryogenic Prototype Exclusivity");
    expect(combinedPrompt).toContain("Strict 7-year confidentiality for cryogenic qubit schematics.");

    const docxRes = await fetch(`${server.baseUrl}/api/reviews/${review.id}/docx`, { headers: server.adminHeaders() });
    expect(docxRes.status).toBe(200);
    const inspected = inspectDocxZip(new Uint8Array(await docxRes.arrayBuffer()));
    expect(inspected.hasTrackedChanges).toBe(true);
  });
});
