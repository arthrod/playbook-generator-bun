import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { deflateRawSync } from "node:zlib";
import {
  buildMultiChunkDocx,
  buildZip,
  crc32,
  generateCleanNdaDocx,
  generateCounterpartyRedlinedDocx,
  generateNonAgreementLegalDocx,
  generateNotLegalDocx,
  generateOtherAgreementDocx,
  generateScannedPdf,
  generateTextPdf,
  inspectDocxZip,
} from "./fixtures.ts";
import { assertStrictJsonSchema } from "./harness.ts";
import {
  createMockOpenRouterServer,
  type MockOpenRouterHandle,
} from "./mock-openrouter-server.ts";

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

/**
 * Helper to build a DEFLATE (method 8) ZIP archive to verify inspectDocxZip handles compressed DOCX output.
 */
function buildDeflateZip(entries: Array<{ name: string; data: Uint8Array }>): Uint8Array {
  interface Item {
    nameBytes: Uint8Array;
    rawLen: number;
    compressed: Uint8Array;
    crc: number;
    offset: number;
  }
  const items: Item[] = [];
  let localSize = 0;
  let cdSize = 0;

  for (const e of entries) {
    const nameBytes = textEncoder.encode(e.name);
    const deflated = deflateRawSync(e.data);
    const compressed = new Uint8Array(deflated.buffer, deflated.byteOffset, deflated.byteLength);
    items.push({
      nameBytes,
      rawLen: e.data.length,
      compressed,
      crc: crc32(e.data),
      offset: localSize,
    });
    localSize += 30 + nameBytes.length + compressed.length;
    cdSize += 46 + nameBytes.length;
  }

  const out = new Uint8Array(localSize + cdSize + 22);
  const view = new DataView(out.buffer);
  let pos = 0;

  for (const item of items) {
    view.setUint32(pos, 0x04034b50, true);
    view.setUint16(pos + 4, 20, true);
    view.setUint16(pos + 6, 0x0800, true);
    view.setUint16(pos + 8, 8, true); // DEFLATE
    view.setUint32(pos + 14, item.crc, true);
    view.setUint32(pos + 18, item.compressed.length, true);
    view.setUint32(pos + 22, item.rawLen, true);
    view.setUint16(pos + 26, item.nameBytes.length, true);
    out.set(item.nameBytes, pos + 30);
    pos += 30 + item.nameBytes.length;
    out.set(item.compressed, pos);
    pos += item.compressed.length;
  }

  const cdOffset = pos;
  for (const item of items) {
    view.setUint32(pos, 0x02014b50, true);
    view.setUint16(pos + 4, 20, true);
    view.setUint16(pos + 6, 20, true);
    view.setUint16(pos + 8, 0x0800, true);
    view.setUint16(pos + 10, 8, true); // DEFLATE
    view.setUint32(pos + 16, item.crc, true);
    view.setUint32(pos + 20, item.compressed.length, true);
    view.setUint32(pos + 24, item.rawLen, true);
    view.setUint16(pos + 28, item.nameBytes.length, true);
    view.setUint32(pos + 42, item.offset, true);
    out.set(item.nameBytes, pos + 46);
    pos += 46 + item.nameBytes.length;
  }

  view.setUint32(pos, 0x06054b50, true);
  view.setUint16(pos + 8, items.length, true);
  view.setUint16(pos + 10, items.length, true);
  view.setUint32(pos + 12, cdSize, true);
  view.setUint32(pos + 16, cdOffset, true);

  return out;
}

describe("E2E Test Infrastructure Self-Tests (Offline)", () => {
  let mock: MockOpenRouterHandle;

  mock = createMockOpenRouterServer();

  beforeEach(() => {
    mock.reset();
  });

  afterAll(() => {
    mock.stop();
  });

  test("fixtures: clean NDA, other-agreement, non-agreement-legal, not-legal, and multi-chunk DOCX are valid OOXML ZIPs", () => {
    const clean = inspectDocxZip(generateCleanNdaDocx());
    expect(clean.entries).toContain("[Content_Types].xml");
    expect(clean.entries).toContain("word/document.xml");
    expect(clean.hasTrackedChanges).toBe(false);
    expect(clean.comments.length).toBe(0);
    expect(clean.documentXml).toContain("MUTUAL NON-DISCLOSURE AGREEMENT");

    const other = inspectDocxZip(generateOtherAgreementDocx());
    expect(other.documentXml).toContain("COMMERCIAL FRANCHISE");
    expect(other.hasTrackedChanges).toBe(false);

    const motion = inspectDocxZip(generateNonAgreementLegalDocx());
    expect(motion.documentXml).toContain("MOTION TO DISMISS");

    const recipe = inspectDocxZip(generateNotLegalDocx());
    expect(recipe.documentXml).toContain("COOKIE RECIPE");

    const multi = inspectDocxZip(buildMultiChunkDocx(60));
    const paraMatches = multi.documentXml.match(/<w:p>/g) ?? [];
    expect(paraMatches.length).toBeGreaterThanOrEqual(62);
    expect(multi.documentXml).toContain("Clause Ref MSA-060");
  });

  test("fixtures: counterparty-redlined DOCX contains w:ins, w:del, and word/comments.xml by Counterparty Counsel", () => {
    const cp = inspectDocxZip(generateCounterpartyRedlinedDocx());
    expect(cp.entries).toContain("word/comments.xml");
    expect(cp.hasTrackedChanges).toBe(true);
    expect(cp.insertionCount).toBe(2);
    expect(cp.deletionCount).toBe(1);
    expect(cp.trackedChangeAuthors).toContain("Counterparty Counsel");
    expect(cp.comments.length).toBe(1);
    expect(cp.comments[0].author).toBe("Counterparty Counsel");
    expect(cp.comments[0].text).toContain("five-year survival period");
  });

  test("fixtures: inspectDocxZip parses both STORE (method 0) and DEFLATE (method 8) ZIP archives", () => {
    const docXml =
      '<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:ins w:id="1" w:author="AI Reviewer"><w:r><w:t>Added clause</w:t></w:r></w:ins></w:p></w:body></w:document>';
    const commentsXml =
      '<?xml version="1.0" encoding="UTF-8"?><w:comments xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:comment w:id="0" w:author="AI Reviewer"><w:p><w:r><w:t>General reviewer comment</w:t></w:r></w:p></w:comment></w:comments>';

    const entries = [
      { name: "word/document.xml", data: textEncoder.encode(docXml) },
      { name: "word/comments.xml", data: textEncoder.encode(commentsXml) },
    ];

    const storeRes = inspectDocxZip(buildZip(entries));
    const deflateRes = inspectDocxZip(buildDeflateZip(entries));

    for (const res of [storeRes, deflateRes]) {
      expect(res.hasTrackedChanges).toBe(true);
      expect(res.insertionCount).toBe(1);
      expect(res.trackedChangeAuthors).toEqual(["AI Reviewer"]);
      expect(res.comments.length).toBe(1);
      expect(res.comments[0].text).toBe("General reviewer comment");
    }
  });

  test("fixtures: text.pdf and scanned.pdf are valid PDF 1.4 documents with/without text operators", () => {
    const textPdfBytes = generateTextPdf();
    const textPdfStr = textDecoder.decode(textPdfBytes);
    expect(textPdfStr.startsWith("%PDF-1.4\n")).toBe(true);
    expect(textPdfStr).toContain("xref");
    expect(textPdfStr).toContain("%%EOF");
    expect(textPdfStr).toContain("BT");
    expect(textPdfStr).toContain("Tj");
    expect(textPdfStr).toContain("MUTUAL NON-DISCLOSURE AGREEMENT");

    const scannedPdfBytes = generateScannedPdf();
    const scannedPdfStr = textDecoder.decode(scannedPdfBytes);
    expect(scannedPdfStr.startsWith("%PDF-1.4\n")).toBe(true);
    expect(scannedPdfStr).toContain("xref");
    expect(scannedPdfStr).toContain("%%EOF");
    expect(scannedPdfStr).not.toContain("BT");
    expect(scannedPdfStr).not.toContain("Tj");
  });

  test("mock-openrouter: health, models, both /v1/chat/completions and /chat/completions, and header recording", async () => {
    const healthRes = await fetch(`http://127.0.0.1:${mock.port}/health`);
    expect(healthRes.status).toBe(200);

    const modelsRes = await fetch(`${mock.baseUrl}/models`);
    expect(modelsRes.status).toBe(200);

    const res1 = await fetch(`${mock.baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer sk-or-test-key",
        "http-referer": "https://example.test",
        "x-title": "playbook-generator",
      },
      body: JSON.stringify({
        model: "openrouter/free",
        messages: [{ role: "user", content: "What is a liability cap?" }],
      }),
    });
    expect(res1.status).toBe(200);

    const res2 = await fetch(`http://127.0.0.1:${mock.port}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "openrouter/free",
        messages: [{ role: "user", content: "Help me understand indemnity." }],
      }),
    });
    expect(res2.status).toBe(200);

    expect(mock.requests.length).toBe(2);
    expect(mock.requests[0].path).toBe("/v1/chat/completions");
    expect(mock.requests[0].headers.authorization).toBe("Bearer sk-or-test-key");
    expect(mock.requests[0].headers.httpReferer).toBe("https://example.test");
    expect(mock.requests[0].headers.xTitle).toBe("playbook-generator");
    expect(mock.requests[1].path).toBe("/chat/completions");
  });

  test("mock-openrouter: accurately discriminates all 15 classification routes", async () => {
    const cases: Array<{ sample: string; category: string; matchedId: string | null }> = [
      { sample: "Mutual Non-Disclosure Agreement covering Confidential Information.", category: "matched_playbook", matchedId: "pb-mutual-nda" },
      { sample: "SaaS Master Services Agreement with enterprise subscription schedule.", category: "matched_playbook", matchedId: "pb-saas-msa" },
      { sample: "Commercial Lease Agreement between Landlord and Tenant for demised premises.", category: "matched_playbook", matchedId: "pb-commercial-lease" },
      { sample: "Employment Agreement setting at-will status and annual base salary.", category: "matched_playbook", matchedId: "pb-employment" },
      { sample: "Loan Agreement establishing a senior credit facility between Borrower and Lender.", category: "matched_playbook", matchedId: "pb-loan-credit" },
      { sample: "Data Processing Addendum governing Controller and Processor under GDPR.", category: "matched_playbook", matchedId: "pb-dpa" },
      { sample: "Software License Agreement between Licensor and Licensee.", category: "matched_playbook", matchedId: "pb-software-license" },
      { sample: "Consulting and Independent Contractor Agreement for advisory deliverables.", category: "matched_playbook", matchedId: "pb-consulting-ica" },
      { sample: "Vendor Supply Agreement governing purchase order fulfillment.", category: "matched_playbook", matchedId: "pb-vendor-supply" },
      { sample: "Asset Purchase Agreement for corporate acquisition and merger closing.", category: "matched_playbook", matchedId: "pb-ma-apa" },
      { sample: "Side letter supplementing the limited partnership agreement with most favored nation rights.", category: "matched_playbook", matchedId: "pb-fund-side-letter" },
      { sample: "AI document assistant terms that train machine learning models on customer inputs.", category: "matched_playbook", matchedId: "pb-vendor-data-ai" },
      { sample: "Commercial Franchise Agreement granting exclusive restaurant territory.", category: "other_agreement", matchedId: null },
      { sample: "IN THE UNITED STATES DISTRICT COURT: Defendant's Motion to Dismiss under Rule 12(b)(6).", category: "other_legal_document", matchedId: null },
      { sample: "Chocolate chip cookie recipe: preheat oven to 375F, add flour and 1 teaspoon salt.", category: "not_a_legal_document", matchedId: null },
    ];

    const classifySchema = {
      type: "json_schema",
      json_schema: {
        name: "DocumentClassification",
        strict: true,
        schema: {
          type: "object",
          additionalProperties: false,
          required: ["category", "matched_playbook_id", "detected_document_type", "confidence", "rationale"],
          properties: {
            category: { type: "string" },
            matched_playbook_id: { type: ["string", "null"] },
            detected_document_type: { type: "string" },
            confidence: { type: "number" },
            rationale: { type: "string" },
          },
        },
      },
    };

    for (const c of cases) {
      const res = await fetch(`${mock.baseUrl}/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          model: "openrouter/free",
          response_format: classifySchema,
          messages: [
            { role: "system", content: "Classify into matched_playbook, other_agreement, other_legal_document, not_a_legal_document." },
            { role: "user", content: c.sample },
          ],
        }),
      });
      expect(res.status).toBe(200);
      const data = (await res.json()) as { choices: Array<{ message: { content: string } }> };
      const parsed = JSON.parse(data.choices[0].message.content) as {
        category: string;
        matched_playbook_id: string | null;
      };
      expect(parsed.category).toBe(c.category);
      expect(parsed.matched_playbook_id).toBe(c.matchedId);
    }
  });

  test("mock-openrouter: extracts strictly unique anchors and detects counterparty-turn prompts", async () => {
    const p1Text =
      "The Receiving Party shall hold Confidential Information in strict confidence for three years.";
    const p2Text =
      "Unauthorized disclosure entitles the Disclosing Party to seek equitable injunctive relief.";

    const reviewSchema = {
      type: "json_schema",
      json_schema: {
        name: "ChunkReviewOps",
        strict: true,
        schema: {
          type: "object",
          additionalProperties: false,
          required: ["ops"],
          properties: {
            ops: { type: "array" },
          },
        },
      },
    };

    const res = await fetch(`${mock.baseUrl}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "openrouter/free",
        response_format: reviewSchema,
        messages: [
          {
            role: "system",
            content:
              "This is a counterparty response with tracked changes made by the other party. Perform a global assessment to avoid negotiation ping-pong.",
          },
          {
            role: "user",
            content: JSON.stringify([
              { id: "p1", text: p1Text },
              { id: "p2", text: p2Text },
            ]),
          },
        ],
      }),
    });

    expect(res.status).toBe(200);
    expect(mock.requests[0].detectedKind).toBe("review_chunk_counterparty");

    const data = (await res.json()) as { choices: Array<{ message: { content: string } }> };
    const parsed = JSON.parse(data.choices[0].message.content) as {
      ops: Array<{
        paragraphId: string;
        anchor: string;
        internal_comment: string;
        comment_in_redline: string | null;
      }>;
    };
    expect(parsed.ops.length).toBeGreaterThanOrEqual(2);
    expect(parsed.ops[0].paragraphId).toBe("p1");
    expect(p1Text.indexOf(parsed.ops[0].anchor)).toBeGreaterThanOrEqual(0);
    expect(p1Text.indexOf(parsed.ops[0].anchor)).toBe(p1Text.lastIndexOf(parsed.ops[0].anchor));
    expect(parsed.ops[0].internal_comment).toContain("Global counterparty-turn assessment");
  });

  test("mock-openrouter: tracks maxInFlight concurrency and honors fault injection", async () => {
    mock.setDelayMs(80);
    await Promise.all(
      [1, 2, 3].map(() =>
        fetch(`${mock.baseUrl}/chat/completions`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            model: "openrouter/free",
            messages: [{ role: "user", content: "Concurrent test" }],
          }),
        }),
      ),
    );
    expect(mock.maxInFlight).toBe(3);

    mock.reset();
    mock.setAuthRequired("expected-token");
    const unauth = await fetch(`${mock.baseUrl}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer wrong" },
      body: JSON.stringify({ model: "openrouter/free", messages: [{ role: "user", content: "Hi" }] }),
    });
    expect(unauth.status).toBe(401);

    mock.reset();
    mock.failNext(1, 429);
    const rateLimited = await fetch(`${mock.baseUrl}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "openrouter/free", messages: [{ role: "user", content: "Hi" }] }),
    });
    expect(rateLimited.status).toBe(429);

    mock.reset();
    mock.injectInvalidAnchor({ times: 1 });
    const badAnchorRes = await fetch(`${mock.baseUrl}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "openrouter/free",
        response_format: {
          type: "json_schema",
          json_schema: {
            name: "ChunkOps",
            strict: true,
            schema: { type: "object", properties: { ops: { type: "array" } } },
          },
        },
        messages: [{ role: "user", content: "[p1] This is a sufficiently long contract paragraph for testing anchor extraction." }],
      }),
    });
    const badAnchorData = (await badAnchorRes.json()) as {
      choices: Array<{ message: { content: string } }>;
    };
    expect(badAnchorData.choices[0].message.content).toContain("__NONEXISTENT_ANCHOR_FOR_RETRY_TEST__");
  });

  test("harness: assertStrictJsonSchema validates strict mode requirements", () => {
    expect(() =>
      assertStrictJsonSchema({
        type: "object",
        additionalProperties: false,
        required: ["a"],
        properties: { a: { type: "string" } },
      }),
    ).not.toThrow();

    expect(() =>
      assertStrictJsonSchema({
        type: "object",
        additionalProperties: true,
        required: ["a"],
        properties: { a: { type: "string" } },
      }),
    ).toThrow();
  });

  test("regression (a): classifier with full 10-playbook catalog in user message classifies SaaS MSA with Confidential Information and all 13 categories accurately", async () => {
    const fullCatalog = [
      "Available playbooks:",
      "- pb-mutual-nda: Mutual Non-Disclosure Agreement — Protects Confidential Information exchanged between parties.",
      "- pb-saas-msa: SaaS Master Services Agreement — Cloud software subscription, SLA, and enterprise services.",
      "- pb-commercial-lease: Commercial Lease Agreement — Landlord and tenant lease for demised premises.",
      "- pb-employment: Employment Agreement — At-will employment, base salary, and equity.",
      "- pb-loan-credit: Loan & Credit Agreement — Credit facility between borrower and lender.",
      "- pb-dpa: Data Processing Addendum — GDPR controller and processor data protection terms.",
      "- pb-software-license: Software License Agreement — On-premise software license between licensor and licensee.",
      "- pb-consulting-ica: Consulting / Independent Contractor Agreement — Advisory services and deliverables.",
      "- pb-vendor-supply: Vendor Supply Agreement — Goods supply and purchase order fulfillment.",
      "- pb-ma-apa: M&A Asset Purchase Agreement — Asset purchase, merger, and acquisition terms.",
      "",
      "Document Sample:",
    ].join("\n");

    const classifySchema = {
      type: "json_schema",
      json_schema: {
        name: "DocumentClassification",
        strict: true,
        schema: {
          type: "object",
          additionalProperties: false,
          required: ["category", "matched_playbook_id", "detected_document_type", "confidence", "rationale"],
          properties: {
            category: { type: "string" },
            matched_playbook_id: { type: ["string", "null"] },
            detected_document_type: { type: "string" },
            confidence: { type: "number" },
            rationale: { type: "string" },
          },
        },
      },
    };

    const cases: Array<{ doc: string; category: string; matchedId: string | null }> = [
      {
        doc: "MASTER SERVICES AGREEMENT (SaaS)\nSection 1. Subscription Access.\nSection 5. Confidential Information shall be protected by both parties.",
        category: "matched_playbook",
        matchedId: "pb-saas-msa",
      },
      {
        doc: "MUTUAL NON-DISCLOSURE AGREEMENT\nEach party agrees to protect Confidential Information disclosed by the other party.",
        category: "matched_playbook",
        matchedId: "pb-mutual-nda",
      },
      {
        doc: "COMMERCIAL LEASE AGREEMENT\nLandlord leases the demised premises to Tenant. Section 9. Confidential Information.",
        category: "matched_playbook",
        matchedId: "pb-commercial-lease",
      },
      {
        doc: "EMPLOYMENT AGREEMENT\nAt-will employment with annual base salary and confidentiality obligations.",
        category: "matched_playbook",
        matchedId: "pb-employment",
      },
      {
        doc: "LOAN AGREEMENT\nSenior credit facility between Borrower and Lender.",
        category: "matched_playbook",
        matchedId: "pb-loan-credit",
      },
      {
        doc: "DATA PROCESSING ADDENDUM\nController and Processor obligations under GDPR.",
        category: "matched_playbook",
        matchedId: "pb-dpa",
      },
      {
        doc: "SOFTWARE LICENSE AGREEMENT\nLicensor grants Licensee a non-exclusive license.",
        category: "matched_playbook",
        matchedId: "pb-software-license",
      },
      {
        doc: "CONSULTING AND INDEPENDENT CONTRACTOR AGREEMENT\nConsultant provides advisory services.",
        category: "matched_playbook",
        matchedId: "pb-consulting-ica",
      },
      {
        doc: "VENDOR SUPPLY AGREEMENT\nSupplier fulfills purchase order deliveries.",
        category: "matched_playbook",
        matchedId: "pb-vendor-supply",
      },
      {
        doc: "ASSET PURCHASE AGREEMENT\nCorporate merger and acquisition closing terms.",
        category: "matched_playbook",
        matchedId: "pb-ma-apa",
      },
      {
        doc: "COMMERCIAL FRANCHISE AGREEMENT\nExclusive franchise territory grant.",
        category: "other_agreement",
        matchedId: null,
      },
      {
        doc: "IN THE UNITED STATES DISTRICT COURT\nMotion to Dismiss under Rule 12(b)(6).",
        category: "other_legal_document",
        matchedId: null,
      },
      {
        doc: "CLASSIC CHOCOLATE CHIP COOKIE RECIPE\nPreheat oven to 375F, whisk flour and 1 teaspoon salt.",
        category: "not_a_legal_document",
        matchedId: null,
      },
    ];

    for (const c of cases) {
      const res = await fetch(`${mock.baseUrl}/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          model: "openrouter/free",
          response_format: classifySchema,
          messages: [
            { role: "system", content: "Classify into matched_playbook, other_agreement, other_legal_document, not_a_legal_document." },
            { role: "user", content: `${fullCatalog}\n${c.doc}` },
          ],
        }),
      });
      expect(res.status).toBe(200);
      const data = (await res.json()) as { choices: Array<{ message: { content: string } }> };
      const parsed = JSON.parse(data.choices[0].message.content) as {
        category: string;
        matched_playbook_id: string | null;
      };
      expect(parsed.category).toBe(c.category);
      expect(parsed.matched_playbook_id).toBe(c.matchedId);
    }
  });

  test("regression (b): clean NDA chunk review with 'other party' and playbook 'counterparty' stays review_chunk", async () => {
    const res = await fetch(`${mock.baseUrl}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "openrouter/free",
        response_format: {
          type: "json_schema",
          json_schema: {
            name: "ChunkReviewOps",
            strict: true,
            schema: {
              type: "object",
              additionalProperties: false,
              required: ["ops"],
              properties: { ops: { type: "array" } },
            },
          },
        },
        messages: [
          {
            role: "system",
            content:
              'Review clauses against playbook. party_vocabulary.counterparty = "Receiving Party". Rule: escalate_when "Counterparty requests survival longer than 5 years." Document has no tracked changes.',
          },
          {
            role: "user",
            content: JSON.stringify([
              {
                id: "p1",
                text: "Confidential Information disclosed by one party to the other party shall remain protected for three years.",
              },
            ]),
          },
        ],
      }),
    });
    expect(res.status).toBe(200);
    expect(mock.requests[0].detectedKind).toBe("review_chunk");
  });

  test("regression (c): ReviewSummary schema with { summary } routes to summarize, not review_chunk", async () => {
    const res = await fetch(`${mock.baseUrl}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "openrouter/free",
        response_format: {
          type: "json_schema",
          json_schema: {
            name: "ReviewSummary",
            strict: true,
            schema: {
              type: "object",
              additionalProperties: false,
              required: ["summary"],
              properties: { summary: { type: "string" } },
            },
          },
        },
        messages: [
          { role: "system", content: "Produce a concise review summary for counsel." },
          { role: "user", content: "2 edits applied across 1 chunk." },
        ],
      }),
    });
    expect(res.status).toBe(200);
    expect(mock.requests[0].detectedKind).toBe("summarize");
    const data = (await res.json()) as { choices: Array<{ message: { content: string } }> };
    const parsed = JSON.parse(data.choices[0].message.content) as { summary?: string };
    expect(typeof parsed.summary).toBe("string");
    expect((parsed.summary ?? "").length).toBeGreaterThan(10);
  });

  test("regression (d): JSON paragraph array with keys preceding 'id' extracts real paragraphId and exact-once anchor", async () => {
    const paraText =
      "Provider shall maintain commercially reasonable security controls to protect Customer Data during the Subscription Term.";
    const res = await fetch(`${mock.baseUrl}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "openrouter/free",
        response_format: {
          type: "json_schema",
          json_schema: {
            name: "ChunkReviewOps",
            strict: true,
            schema: {
              type: "object",
              additionalProperties: false,
              required: ["ops"],
              properties: { ops: { type: "array" } },
            },
          },
        },
        messages: [
          { role: "system", content: "Review this contract chunk." },
          {
            role: "user",
            content: JSON.stringify([
              {
                index: 0,
                id: "p1",
                sectionPath: ["1. Security"],
                text: paraText,
              },
            ]),
          },
        ],
      }),
    });
    expect(res.status).toBe(200);
    const data = (await res.json()) as { choices: Array<{ message: { content: string } }> };
    const parsed = JSON.parse(data.choices[0].message.content) as {
      ops: Array<{ paragraphId: string; anchor: string }>;
    };
    expect(parsed.ops.length).toBeGreaterThanOrEqual(1);
    expect(parsed.ops[0].paragraphId).toBe("p1");
    expect(parsed.ops[0].anchor).not.toContain("__NONEXISTENT_ANCHOR");
    expect(paraText.indexOf(parsed.ops[0].anchor)).toBeGreaterThanOrEqual(0);
    expect(paraText.indexOf(parsed.ops[0].anchor)).toBe(paraText.lastIndexOf(parsed.ops[0].anchor));
  });

  test("regression (e): inspectDocxZip ignores self-closing <w:t/> tags inside comments", () => {
    const docXml =
      '<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Body</w:t></w:r></w:p></w:body></w:document>';
    const commentsXml =
      '<?xml version="1.0" encoding="UTF-8"?><w:comments xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:comment w:id="0" w:author="AI Reviewer"><w:p><w:r><w:t/></w:r><w:r><w:t xml:space="preserve">Clean comment text</w:t></w:r></w:p></w:comment></w:comments>';

    const inspected = inspectDocxZip(
      buildZip([
        { name: "word/document.xml", data: textEncoder.encode(docXml) },
        { name: "word/comments.xml", data: textEncoder.encode(commentsXml) },
      ]),
    );
    expect(inspected.comments.length).toBe(1);
    expect(inspected.comments[0].text).toBe("Clean comment text");
  });
});
