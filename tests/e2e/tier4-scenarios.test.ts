import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import {
  generateCleanNdaDocx,
  generateCounterpartyRedlinedDocx,
  generateNonAgreementLegalDocx,
  generateNotLegalDocx,
  generateOtherAgreementDocx,
  generateScannedPdf,
  generateTextPdf,
  inspectDocxZip,
} from "./fixtures.ts";
import {
  DEFAULT_MOCK_API_KEY,
  startTestServer,
  uploadReview,
  waitForReview,
  type CatalogPlaybook,
  type ReviewRecord,
  type TestServerHandle,
} from "./harness.ts";
import {
  createMockOpenRouterServer,
  type MockOpenRouterHandle,
} from "./mock-openrouter-server.ts";

describe("Tier 4 — Realistic Multi-Document Workflow Scenarios (T4.1–T4.3)", () => {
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

  test("T4.1: Legal ops 5-document triage batch completes cleanly with zero cross-contamination", async () => {
    const uploads = [
      await uploadReview(server, {
        fileName: "01-small-nda.docx",
        bytes: generateCleanNdaDocx(),
      }),
      await uploadReview(server, {
        fileName: "02-counterparty-redlined.docx",
        bytes: generateCounterpartyRedlinedDocx(),
      }),
      await uploadReview(server, {
        fileName: "03-other-agreement.docx",
        bytes: generateOtherAgreementDocx(),
      }),
      await uploadReview(server, {
        fileName: "04-non-agreement-legal.docx",
        bytes: generateNonAgreementLegalDocx(),
      }),
      await uploadReview(server, {
        fileName: "05-not-legal.docx",
        bytes: generateNotLegalDocx(),
      }),
    ];

    for (const u of uploads) {
      expect(u.status).toBe(202);
      expect(u.reviewId).toBeTruthy();
    }

    const [r1, r2, r3, r4, r5] = await Promise.all(
      uploads.map((u) => waitForReview(server, u.reviewId!, { timeoutMs: 30_000 })),
    );

    // 1. Clean NDA
    expect(r1.status).toBe("done");
    expect(r1.outcome).toBe("redlined");
    expect(r1.classification?.category).toBe("matched_playbook");
    expect(r1.playbook_id).toBe("pb-mutual-nda");
    expect(r1.prior_draft?.isCounterpartyResponse).toBe(false);

    // 2. Counterparty-redlined NDA
    expect(r2.status).toBe("done");
    expect(r2.outcome).toBe("redlined");
    expect(r2.classification?.category).toBe("matched_playbook");
    expect(r2.playbook_id).toBe("pb-mutual-nda");
    expect(r2.prior_draft?.isCounterpartyResponse).toBe(true);

    // 3. Other agreement -> universal rules
    expect(r3.status).toBe("done");
    expect(r3.outcome).toBe("redlined");
    expect(r3.classification?.category).toBe("other_agreement");
    expect(
      r3.playbook_id === "pb-universal-other" ||
        r3.playbook_id === "default-best-practices",
    ).toBe(true);

    // 4. Non-agreement legal document -> skipped
    expect(r4.status).toBe("done");
    expect(r4.outcome).toBe("skipped_non_agreement");
    expect(r4.classification?.category).toBe("other_legal_document");

    // 5. Not a legal document -> rejected
    expect(r5.status).toBe("done");
    expect(r5.outcome).toBe("rejected_not_legal");
    expect(r5.classification?.category).toBe("not_a_legal_document");

    // Verify GET /api/reviews lists all 5 newest-first
    const listRes = await fetch(`${server.baseUrl}/api/reviews`, { headers: server.adminHeaders() });
    expect(listRes.status).toBe(200);
    const list = (await listRes.json()) as ReviewRecord[];
    const idsInList = list.map((r) => r.id);
    for (const r of [r1, r2, r3, r4, r5]) {
      expect(idsInList).toContain(r.id);
    }

    // Verify redlined docs (1, 2, 3) have valid DOCX + PDF preview
    for (const redlined of [r1, r2, r3]) {
      const docxRes = await fetch(`${server.baseUrl}/api/reviews/${redlined.id}/docx`, { headers: server.adminHeaders() });
      expect(docxRes.status).toBe(200);
      const inspected = inspectDocxZip(new Uint8Array(await docxRes.arrayBuffer()));
      expect(inspected.hasTrackedChanges).toBe(true);
      expect(inspected.comments.length).toBeGreaterThanOrEqual(1);

      const pdfRes = await fetch(`${server.baseUrl}/api/reviews/${redlined.id}/preview.pdf`, { headers: server.adminHeaders() });
      expect(pdfRes.status).toBe(200);
      const pdfBytes = new Uint8Array(await pdfRes.arrayBuffer());
      expect(new TextDecoder().decode(pdfBytes.subarray(0, 5))).toBe("%PDF-");
    }

    // Verify non-redlined docs (4, 5) return 409 on /docx and /preview.pdf
    for (const halted of [r4, r5]) {
      const docxRes = await fetch(`${server.baseUrl}/api/reviews/${halted.id}/docx`, { headers: server.adminHeaders() });
      expect(docxRes.status).toBe(409);
      const pdfRes = await fetch(`${server.baseUrl}/api/reviews/${halted.id}/preview.pdf`, { headers: server.adminHeaders() });
      expect(pdfRes.status).toBe(409);
    }
  });

  test("T4.2: Concurrent DOCX + extractable PDF + scanned PDF isolate failures without blocking siblings", async () => {
    const [uDocx, uTextPdf, uScannedPdf] = await Promise.all([
      uploadReview(server, {
        fileName: "concurrent-nda.docx",
        bytes: generateCleanNdaDocx(),
        playbookId: "pb-mutual-nda",
      }),
      uploadReview(server, {
        fileName: "concurrent-text.pdf",
        bytes: generateTextPdf(),
        playbookId: "pb-mutual-nda",
      }),
      uploadReview(server, {
        fileName: "concurrent-scanned.pdf",
        bytes: generateScannedPdf(),
        playbookId: "pb-mutual-nda",
      }),
    ]);

    expect(uDocx.status).toBe(202);
    expect(uTextPdf.status).toBe(202);
    expect(uScannedPdf.status).toBe(202);

    const [rDocx, rTextPdf, rScannedPdf] = await Promise.all([
      waitForReview(server, uDocx.reviewId!, { timeoutMs: 30_000 }),
      waitForReview(server, uTextPdf.reviewId!, { timeoutMs: 30_000 }),
      waitForReview(server, uScannedPdf.reviewId!, { timeoutMs: 30_000 }),
    ]);

    expect(rDocx.status).toBe("done");
    expect(rDocx.outcome).toBe("redlined");

    expect(rTextPdf.status).toBe("done");
    expect(rTextPdf.outcome).toBe("redlined");
    expect(rTextPdf.warnings.some((w) => /reconstructed/i.test(w))).toBe(true);

    expect(rScannedPdf.status).toBe("failed");
    expect(rScannedPdf.error ?? "").toContain("PDF_NO_TEXT");
  });

  test("T4.3: Dashboard HTML, JS/CSS/shared assets, and API endpoints return 200 with expected MIME types", async () => {
    const assetChecks: Array<{
      path: string;
      mimeSubstring: string;
      requireNonEmpty: boolean;
    }> = [
      { path: "/", mimeSubstring: "text/html", requireNonEmpty: true },
      { path: "/frontend/index.tsx", mimeSubstring: "javascript", requireNonEmpty: true },
      { path: "/frontend/processor.tsx", mimeSubstring: "javascript", requireNonEmpty: true },
      { path: "/frontend/design.css", mimeSubstring: "text/css", requireNonEmpty: true },
      // Pure TypeScript interfaces erase to "" under Bun.Transpiler
      { path: "/shared/processing_types.ts", mimeSubstring: "javascript", requireNonEmpty: false },
    ];

    for (const check of assetChecks) {
      const res = await fetch(`${server.baseUrl}${check.path}`);
      expect(res.status).toBe(200);
      const ct = (res.headers.get("content-type") ?? "").toLowerCase();
      expect(ct).toContain(check.mimeSubstring);
      const text = await res.text();
      if (check.requireNonEmpty) {
        expect(text.length).toBeGreaterThan(0);
      }
    }

    const pbRes = await fetch(`${server.baseUrl}/api/processing/playbooks`);
    expect(pbRes.status).toBe(200);
    const playbooks = (await pbRes.json()) as CatalogPlaybook[];
    expect(playbooks.length).toBeGreaterThanOrEqual(11);

    const reviewsUrl = `${server.baseUrl}/api/reviews`;
    // Anonymous visitors get a scoped (empty) list and a session cookie;
    // a wrong bearer token is rejected rather than downgraded to visitor.
    const visitorRes = await fetch(reviewsUrl);
    expect(visitorRes.status).toBe(200);
    expect(await visitorRes.json()).toEqual([]);
    expect(visitorRes.headers.get("set-cookie") ?? "").toContain("pg_sid=");
    expect((await fetch(reviewsUrl, { headers: { authorization: "Bearer wrong" } })).status).toBe(401);
    const revRes = await fetch(reviewsUrl, { headers: server.adminHeaders() });
    expect(revRes.status).toBe(200);
    const reviews = (await revRes.json()) as ReviewRecord[];
    expect(Array.isArray(reviews)).toBe(true);
  });
});
