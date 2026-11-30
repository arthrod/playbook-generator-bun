import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildMultiChunkDocx,
  generateCleanNdaDocx,
  generateCounterpartyRedlinedDocx,
  generateNonAgreementLegalDocx,
  generateNotLegalDocx,
  generateOtherAgreementDocx,
  generateTextPdf,
  getFixture,
  inspectDocxZip,
} from "./fixtures.ts";
import {
  assertStrictJsonSchema,
  DEFAULT_MOCK_API_KEY,
  runPriorDraftCli,
  startTestServer,
  uploadReview,
  waitForReview,
  type CatalogPlaybook,
  type PriorDraftAssessment,
  type ReviewRecord,
  type TestServerHandle,
} from "./harness.ts";
import {
  createMockOpenRouterServer,
  type MockOpenRouterHandle,
} from "./mock-openrouter-server.ts";

const EXPECTED_PLAYBOOK_IDS = [
  "pb-mutual-nda",
  "pb-saas-msa",
  "pb-commercial-lease",
  "pb-employment",
  "pb-loan-credit",
  "pb-dpa",
  "pb-software-license",
  "pb-consulting-ica",
  "pb-vendor-supply",
  "pb-ma-apa",
];

describe("Tier 1 — Isolated Feature Happy-Path E2E Tests (F1–F12)", () => {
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

  test("isolates a processed visitor upload from a second browser session", async () => {
    const url = `${server.baseUrl}/api/reviews`;
    const form = new FormData();
    form.append("file", new Blob([generateCleanNdaDocx().slice()]), "visitor-nda.docx");
    const upload = await fetch(url, { method: "POST", body: form });
    expect(upload.status).toBe(202);
    const { reviewId } = (await upload.json()) as { reviewId: string };
    const ownerCookie = upload.headers.get("set-cookie")?.split(";")[0] ?? "";
    expect(ownerCookie).toMatch(/^pg_sid=[A-Za-z0-9_-]{43}$/);
    expect((await waitForReview(server, reviewId)).outcome).toBe("redlined");

    const otherList = await fetch(url);
    expect(otherList.status).toBe(200);
    expect(await otherList.json()).toEqual([]);
    const otherCookie = otherList.headers.get("set-cookie")?.split(";")[0] ?? "";
    expect(otherCookie).toMatch(/^pg_sid=[A-Za-z0-9_-]{43}$/);
    const docx = `${url}/${reviewId}/docx`;
    expect((await fetch(docx, { headers: { Cookie: otherCookie } })).status).toBe(404);
    expect((await fetch(docx, { headers: { Cookie: ownerCookie } })).status).toBe(200);
  });

  test("T1.1 (F1): OpenRouter SDK wire protocol sends Bearer key, configured model, and strict JSON schema", async () => {
    const upload = await uploadReview(server, {
      fileName: "small-nda.docx",
      bytes: getFixture("small-nda.docx"),
    });
    expect(upload.status).toBe(202);
    expect(upload.reviewId).toBeTruthy();

    const review = await waitForReview(server, upload.reviewId!);
    expect(review.status).toBe("done");
    expect(review.outcome).toBe("redlined");

    expect(mock.requests.length).toBeGreaterThanOrEqual(2);
    for (const req of mock.requests) {
      expect(req.headers.authorization).toBe(`Bearer ${DEFAULT_MOCK_API_KEY}`);
      expect(req.model).toBe("openrouter/free");
    }

    const structuredRequests = mock.requests.filter(
      (r) => r.detectedKind === "classify" || r.detectedKind === "review_chunk",
    );
    expect(structuredRequests.length).toBeGreaterThanOrEqual(2);
    for (const req of structuredRequests) {
      expect(req.responseFormat?.type).toBe("json_schema");
      expect(req.responseFormat?.json_schema?.strict).toBe(true);
      const schema = req.responseFormat?.json_schema?.schema;
      expect(schema).toBeObject();
      assertStrictJsonSchema(schema!);
    }
  });

  test("T1.2 (F3, F10): Seeded 10+1 playbook catalog is readable via /api/processing/playbooks", async () => {
    const listRes = await fetch(`${server.baseUrl}/api/processing/playbooks`);
    expect(listRes.status).toBe(200);
    const playbooks = (await listRes.json()) as CatalogPlaybook[];
    expect(Array.isArray(playbooks)).toBe(true);
    expect(playbooks.length).toBeGreaterThanOrEqual(11);

    const ids = new Set(playbooks.map((p) => p.id));
    for (const expectedId of EXPECTED_PLAYBOOK_IDS) {
      expect(ids.has(expectedId)).toBe(true);
    }

    const universal = playbooks.find(
      (p) => p.id === "pb-universal-other" || p.isUniversal === true,
    );
    expect(universal).toBeDefined();
    expect(universal?.isUniversal).toBe(true);

    const ndaRes = await fetch(`${server.baseUrl}/api/processing/playbooks/pb-mutual-nda`);
    expect(ndaRes.status).toBe(200);
    const nda = (await ndaRes.json()) as CatalogPlaybook;
    expect(nda.id).toBe("pb-mutual-nda");
    expect(nda.title.length).toBeGreaterThan(0);
    expect(nda.description.length).toBeGreaterThan(0);
    expect(nda.record.rules.length).toBeGreaterThanOrEqual(6);
  });

  test("T1.3a (F4): 13-way auto-classification matches specialized playbook (pb-mutual-nda)", async () => {
    const upload = await uploadReview(server, {
      fileName: "small-nda.docx",
      bytes: generateCleanNdaDocx(),
    });
    expect(upload.status).toBe(202);
    const review = await waitForReview(server, upload.reviewId!);

    expect(review.selection_mode).toBe("auto");
    expect(review.status).toBe("done");
    expect(review.outcome).toBe("redlined");
    expect(review.classification?.category).toBe("matched_playbook");
    expect(review.classification?.matched_playbook_id).toBe("pb-mutual-nda");
    expect(review.playbook_id).toBe("pb-mutual-nda");
  });

  test("T1.3b (F4): 13-way auto-classification routes other_agreement to universal rules", async () => {
    const upload = await uploadReview(server, {
      fileName: "other-agreement.docx",
      bytes: generateOtherAgreementDocx(),
    });
    expect(upload.status).toBe(202);
    const review = await waitForReview(server, upload.reviewId!);

    expect(review.selection_mode).toBe("auto");
    expect(review.status).toBe("done");
    expect(review.outcome).toBe("redlined");
    expect(review.classification?.category).toBe("other_agreement");
    expect(review.classification?.matched_playbook_id).toBeNull();
    expect(
      review.playbook_id === "pb-universal-other" ||
        review.playbook_id === "default-best-practices",
    ).toBe(true);

    const docxRes = await fetch(`${server.baseUrl}/api/reviews/${review.id}/docx`, { headers: server.adminHeaders() });
    expect(docxRes.status).toBe(200);
    const docxBytes = new Uint8Array(await docxRes.arrayBuffer());
    const inspected = inspectDocxZip(docxBytes);
    expect(inspected.entries).toContain("word/document.xml");
  });

  test("T1.3c (F4): 13-way auto-classification halts non-agreement legal document with explanation", async () => {
    const upload = await uploadReview(server, {
      fileName: "non-agreement-legal.docx",
      bytes: generateNonAgreementLegalDocx(),
    });
    expect(upload.status).toBe(202);
    const review = await waitForReview(server, upload.reviewId!);

    expect(review.status).toBe("done");
    expect(review.outcome).toBe("skipped_non_agreement");
    expect(review.classification?.category).toBe("other_legal_document");
    expect((review.general_comment ?? "").trim().length).toBeGreaterThan(0);

    const docxRes = await fetch(`${server.baseUrl}/api/reviews/${review.id}/docx`, { headers: server.adminHeaders() });
    expect(docxRes.status).toBe(409);
  });

  test("T1.3d (F4): 13-way auto-classification rejects non-legal document with warning/explanation", async () => {
    const upload = await uploadReview(server, {
      fileName: "not-legal.docx",
      bytes: generateNotLegalDocx(),
    });
    expect(upload.status).toBe(202);
    const review = await waitForReview(server, upload.reviewId!);

    expect(review.status).toBe("done");
    expect(review.outcome).toBe("rejected_not_legal");
    expect(review.classification?.category).toBe("not_a_legal_document");
    const hasNotice =
      review.warnings.length > 0 || (review.general_comment ?? "").trim().length > 0;
    expect(hasNotice).toBe(true);

    const docxRes = await fetch(`${server.baseUrl}/api/reviews/${review.id}/docx`, { headers: server.adminHeaders() });
    expect(docxRes.status).toBe(409);
  });

  test("T1.4a/b/c (F5): Prior-draft CLI script accurately assesses clean DOCX, counterparty-redlined DOCX, and PDF", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "pb-cli-e2e-"));
    try {
      const cleanPath = join(tmp, "clean.docx");
      const redlinedPath = join(tmp, "counterparty.docx");
      const pdfPath = join(tmp, "contract.pdf");
      writeFileSync(cleanPath, generateCleanNdaDocx());
      writeFileSync(redlinedPath, generateCounterpartyRedlinedDocx());
      writeFileSync(pdfPath, generateTextPdf());

      // Clean DOCX
      const cleanRes = await runPriorDraftCli(cleanPath);
      expect(cleanRes.exitCode).toBe(0);
      const cleanJson = JSON.parse(cleanRes.stdout) as PriorDraftAssessment;
      expect(cleanJson.sourceKind).toBe("docx");
      expect(cleanJson.isCounterpartyResponse).toBe(false);
      expect(cleanJson.hasTrackChanges).toBe(false);
      expect(cleanJson.hasComments).toBe(false);

      // Counterparty-redlined DOCX
      const cpRes = await runPriorDraftCli(redlinedPath);
      expect(cpRes.exitCode).toBe(0);
      const cpJson = JSON.parse(cpRes.stdout) as PriorDraftAssessment;
      expect(cpJson.sourceKind).toBe("docx");
      expect(cpJson.isCounterpartyResponse).toBe(true);
      expect(cpJson.hasTrackChanges).toBe(true);
      expect(cpJson.changeCount).toBeGreaterThanOrEqual(1);
      expect(cpJson.hasComments).toBe(true);
      expect(cpJson.commentCount).toBeGreaterThanOrEqual(1);
      expect(cpJson.authors).toContain("Counterparty Counsel");

      // PDF
      const pdfRes = await runPriorDraftCli(pdfPath);
      expect(pdfRes.exitCode).toBe(0);
      const pdfJson = JSON.parse(pdfRes.stdout) as PriorDraftAssessment;
      expect(pdfJson.sourceKind).toBe("pdf");
      expect(pdfJson.isCounterpartyResponse).toBe(false);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("T1.5 (F6): Counterparty-redlined DOCX triggers counterparty-turn prompting and preserves existing revisions", async () => {
    const upload = await uploadReview(server, {
      fileName: "counterparty-redlined.docx",
      bytes: generateCounterpartyRedlinedDocx(),
      playbookId: "pb-mutual-nda",
    });
    expect(upload.status).toBe(202);
    const review = await waitForReview(server, upload.reviewId!);

    expect(review.status).toBe("done");
    expect(review.outcome).toBe("redlined");
    expect(review.prior_draft?.isCounterpartyResponse).toBe(true);

    const cpChunkCalls = mock.requests.filter(
      (r) => r.detectedKind === "review_chunk_counterparty",
    );
    expect(cpChunkCalls.length).toBeGreaterThanOrEqual(1);

    const docxRes = await fetch(`${server.baseUrl}/api/reviews/${review.id}/docx`, { headers: server.adminHeaders() });
    expect(docxRes.status).toBe(200);
    const inspected = inspectDocxZip(new Uint8Array(await docxRes.arrayBuffer()));
    expect(inspected.hasTrackedChanges).toBe(true);
    expect(inspected.trackedChangeAuthors).toContain("Counterparty Counsel");
    expect(inspected.insertionCount + inspected.deletionCount).toBeGreaterThanOrEqual(3);
  });

  test("T1.6 (F7, F9, F10, F11): Clean DOCX full pipeline produces redlined DOCX with general comment as first comment and PDF preview", async () => {
    const upload = await uploadReview(server, {
      fileName: "small-nda.docx",
      bytes: generateCleanNdaDocx(),
      playbookId: "pb-mutual-nda",
    });
    expect(upload.status).toBe(202);
    expect(upload.body.status).toBe("queued");

    const review = await waitForReview(server, upload.reviewId!);
    expect(review.selection_mode).toBe("manual");
    expect(review.status).toBe("done");
    expect(review.outcome).toBe("redlined");
    expect((review.general_comment ?? "").trim().length).toBeGreaterThan(0);

    const docxRes = await fetch(`${server.baseUrl}/api/reviews/${review.id}/docx`, { headers: server.adminHeaders() });
    expect(docxRes.status).toBe(200);
    expect(docxRes.headers.get("content-type") ?? "").toContain("wordprocessingml.document");
    const inspected = inspectDocxZip(new Uint8Array(await docxRes.arrayBuffer()));
    expect(inspected.hasTrackedChanges).toBe(true);
    expect(inspected.comments.length).toBeGreaterThanOrEqual(1);
    const normalizeWs = (s: string) => s.replace(/\s+/g, " ").trim();
    expect(normalizeWs(inspected.comments[0].text)).toBe(
      normalizeWs(review.general_comment ?? ""),
    );

    const pdfRes = await fetch(`${server.baseUrl}/api/reviews/${review.id}/preview.pdf`, { headers: server.adminHeaders() });
    expect(pdfRes.status).toBe(200);
    expect(pdfRes.headers.get("content-type") ?? "").toContain("application/pdf");
    const pdfBytes = new Uint8Array(await pdfRes.arrayBuffer());
    expect(pdfBytes.length).toBeGreaterThan(500);
    const pdfHeader = new TextDecoder().decode(pdfBytes.subarray(0, 5));
    expect(pdfHeader).toBe("%PDF-");
  });

  test("T1.7 (F7, F11): Text PDF reconstructs to DOCX with 'reconstructed' warning and applies redlines", async () => {
    const upload = await uploadReview(server, {
      fileName: "text.pdf",
      bytes: generateTextPdf(),
      playbookId: "pb-mutual-nda",
    });
    expect(upload.status).toBe(202);
    const review = await waitForReview(server, upload.reviewId!);

    expect(review.kind).toBe("pdf");
    expect(review.status).toBe("done");
    expect(review.outcome).toBe("redlined");
    expect(review.warnings.some((w) => /reconstructed/i.test(w))).toBe(true);

    const docxRes = await fetch(`${server.baseUrl}/api/reviews/${review.id}/docx`, { headers: server.adminHeaders() });
    expect(docxRes.status).toBe(200);
    const inspected = inspectDocxZip(new Uint8Array(await docxRes.arrayBuffer()));
    expect(inspected.hasTrackedChanges).toBe(true);
    expect(inspected.comments.length).toBeGreaterThanOrEqual(1);
  });

  test("T1.8 (F8, F11): Multi-chunk DOCX splits into >= 2 chunks and respects concurrency limit <= 4", async () => {
    mock.setDelayMs(60);
    const upload = await uploadReview(server, {
      fileName: "large-msa.docx",
      bytes: buildMultiChunkDocx(60),
      playbookId: "pb-saas-msa",
    });
    expect(upload.status).toBe(202);
    const review = await waitForReview(server, upload.reviewId!, { timeoutMs: 30_000 });

    expect(review.status).toBe("done");
    expect(review.outcome).toBe("redlined");

    const chunkCalls = mock.requests.filter((r) => r.detectedKind === "review_chunk");
    expect(chunkCalls.length).toBeGreaterThanOrEqual(2);
    expect(mock.maxInFlight).toBeGreaterThanOrEqual(1);
    expect(mock.maxInFlight).toBeLessThanOrEqual(4);
  });

  test("T1.9 (F9, F10): Custom playbook can be created via POST and retrieved via GET", async () => {
    const customPlaybook: CatalogPlaybook = {
      id: "pb-custom-tier1",
      title: "Custom E2E Test Playbook",
      description: "Playbook created during Tier 1 E2E verification.",
      isUniversal: false,
      version: 1,
      record: {
        name: "Custom E2E Test Playbook",
        brief: {
          intent: "full_playbook",
          focus: "",
          name: "Custom E2E Test Playbook",
          audience: "legal",
          our_side: "company",
          contract_type: "Custom Commercial Agreement",
          granularity: "default",
          notes: "Created during Tier 1 E2E verification.",
          governing_law: "Delaware",
        },
        agreement_type: "Custom Commercial Agreement",
        party_vocabulary: "Company / Partner",
        summary: "Standard liability cap negotiating positions for custom commercial agreements.",
        ai_notes: "E2E test fixture playbook.",
        source_excerpt: "Limitation of liability.",
        source_filename: "custom-commercial.docx",
        rules: [
          {
            id: "rule-custom-liability-cap",
            topic: "Liability Cap",
            preferred: "12 months fees paid or payable.",
            alternates: [
              {
                rank: 1,
                text: "24 months fees paid or payable.",
                risk: "yellow",
              },
            ],
            avoid: "Unlimited liability for ordinary breach.",
            risk: "red",
            escalate_when: "Partner demands uncapped general damages.",
            sample_language: "Each party's aggregate liability shall not exceed fees paid in the prior 12 months.",
            raise_mode: "proactive",
            source_quote: "Limitation of liability.",
            confidence: 0.95,
            rationale: "Caps ordinary breach exposure to predictable contract value.",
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

    const getRes = await fetch(`${server.baseUrl}/api/processing/playbooks/pb-custom-tier1`);
    expect(getRes.status).toBe(200);
    const fetched = (await getRes.json()) as CatalogPlaybook;
    expect(fetched.id).toBe("pb-custom-tier1");
    expect(fetched.title).toBe("Custom E2E Test Playbook");
    expect(fetched.record.rules.length).toBe(1);
  });

  test("T1.10 (F10, F12): Dashboard HTML, frontend JS modules, and /api/reviews endpoint load cleanly", async () => {
    const rootRes = await fetch(`${server.baseUrl}/`);
    expect(rootRes.status).toBe(200);
    expect(rootRes.headers.get("content-type") ?? "").toContain("text/html");
    const html = await rootRes.text();
    expect(html).toContain('<div id="root"></div>');
    expect(html).toContain("/frontend/index.tsx");

    const indexJs = await fetch(`${server.baseUrl}/frontend/index.tsx`);
    expect(indexJs.status).toBe(200);
    expect(indexJs.headers.get("content-type") ?? "").toContain("javascript");

    const processorJs = await fetch(`${server.baseUrl}/frontend/processor.tsx`);
    expect(processorJs.status).toBe(200);
    expect(processorJs.headers.get("content-type") ?? "").toContain("javascript");

    const reviewsRes = await fetch(`${server.baseUrl}/api/reviews`, { headers: server.adminHeaders() });
    expect(reviewsRes.status).toBe(200);
    const reviews = (await reviewsRes.json()) as ReviewRecord[];
    expect(Array.isArray(reviews)).toBe(true);
  });

  test("T1.11 (F1): Existing /api/help route calls shared OpenRouter client", async () => {
    const res = await fetch(`${server.baseUrl}/api/help`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        brief: { agreement_type: "SaaS MSA" },
        question: "What is a liability cap?",
      }),
    });
    expect(res.status).toBe(200);
    const data = (await res.json()) as { explanation?: string };
    expect(typeof data.explanation).toBe("string");
    expect((data.explanation ?? "").length).toBeGreaterThan(10);
    expect(mock.requests.length).toBeGreaterThanOrEqual(1);
    expect(mock.requests[0].headers.authorization).toBe(`Bearer ${DEFAULT_MOCK_API_KEY}`);
  });

  test("T1.12 (F2, F10): Existing /api/mode and /api/demo-playbook routes work on Bun SQLite shim", async () => {
    const modeRes = await fetch(`${server.baseUrl}/api/mode`);
    expect(modeRes.status).toBe(200);
    const modeJson = (await modeRes.json()) as { demo?: boolean };
    expect(typeof modeJson.demo).toBe("boolean");

    const demoRes = await fetch(`${server.baseUrl}/api/demo-playbook`);
    expect(demoRes.status).toBe(200);
    const demoJson = (await demoRes.json()) as { playbook?: unknown };
    expect(demoJson.playbook).toBeDefined();
  });
});
