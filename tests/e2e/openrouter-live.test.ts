import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  generateCleanNdaDocx,
  generateCounterpartyRedlinedDocx,
  generateNonAgreementLegalDocx,
  generateNotLegalDocx,
  generateTextPdf,
  inspectDocxZip,
} from "./fixtures.ts";
import {
  loadOpenRouterKeyFromEnv,
  loadOpenRouterModelFromEnv,
  startTestServer,
  uploadReview,
  waitForReview,
  type TestServerHandle,
} from "./harness.ts";

const LIVE_ENABLED = process.env.RUN_LIVE_OPENROUTER === "1";

describe.skipIf(!LIVE_ENABLED)("Live OpenRouter E2E Scenarios (L1–L4)", () => {
  let server: TestServerHandle;

  beforeAll(async () => {
    const apiKey = loadOpenRouterKeyFromEnv();
    if (!apiKey) {
      throw new Error(
        "RUN_LIVE_OPENROUTER=1 was set, but OPENROUTER_API_KEY was not found in process.env or .env",
      );
    }
    const model = loadOpenRouterModelFromEnv();
    server = await startTestServer({
      llmMode: "openrouter",
      openRouterApiKey: apiKey,
      openRouterModel: model,
      startupTimeoutMs: 20_000,
    });
  });

  afterAll(async () => {
    await server?.stop();
  });

  test(
    "L1: Clean NDA auto-classification, redlining, DOCX inspection, and PDF preview against real OpenRouter",
    async () => {
      const upload = await uploadReview(server.baseUrl, {
        fileName: "live-clean-nda.docx",
        bytes: generateCleanNdaDocx(),
      });
      expect(upload.status).toBe(202);
      const review = await waitForReview(server.baseUrl, upload.reviewId!, {
        timeoutMs: 110_000,
        intervalMs: 500,
      });

      expect(review.status).toBe("done");
      expect(review.outcome).toBe("redlined");
      expect(
        review.classification?.category === "matched_playbook" ||
          review.classification?.category === "other_agreement",
      ).toBe(true);
      expect((review.general_comment ?? "").trim().length).toBeGreaterThan(0);

      const docxRes = await fetch(`${server.baseUrl}/api/reviews/${review.id}/docx`);
      expect(docxRes.status).toBe(200);
      const inspected = inspectDocxZip(new Uint8Array(await docxRes.arrayBuffer()));
      expect(inspected.hasTrackedChanges || inspected.comments.length >= 1).toBe(true);

      const pdfRes = await fetch(`${server.baseUrl}/api/reviews/${review.id}/preview.pdf`);
      expect(pdfRes.status).toBe(200);
      const pdfBytes = new Uint8Array(await pdfRes.arrayBuffer());
      expect(new TextDecoder().decode(pdfBytes.subarray(0, 5))).toBe("%PDF-");
    },
    120_000,
  );

  test(
    "L2: Counterparty-redlined draft global assessment preserves Counterparty Counsel revisions against real OpenRouter",
    async () => {
      const upload = await uploadReview(server.baseUrl, {
        fileName: "live-counterparty-nda.docx",
        bytes: generateCounterpartyRedlinedDocx(),
      });
      expect(upload.status).toBe(202);
      const review = await waitForReview(server.baseUrl, upload.reviewId!, {
        timeoutMs: 110_000,
        intervalMs: 500,
      });

      expect(review.prior_draft?.isCounterpartyResponse).toBe(true);
      expect(review.status).toBe("done");
      expect(review.outcome).toBe("redlined");
      expect((review.general_comment ?? "").trim().length).toBeGreaterThan(0);

      const docxRes = await fetch(`${server.baseUrl}/api/reviews/${review.id}/docx`);
      expect(docxRes.status).toBe(200);
      const inspected = inspectDocxZip(new Uint8Array(await docxRes.arrayBuffer()));
      expect(inspected.trackedChangeAuthors).toContain("Counterparty Counsel");
    },
    120_000,
  );

  test(
    "L3: Non-agreement legal document and non-legal document triage against real OpenRouter",
    async () => {
      const [uNotLegal, uMotion] = await Promise.all([
        uploadReview(server.baseUrl, {
          fileName: "live-not-legal.docx",
          bytes: generateNotLegalDocx(),
        }),
        uploadReview(server.baseUrl, {
          fileName: "live-motion.docx",
          bytes: generateNonAgreementLegalDocx(),
        }),
      ]);
      expect(uNotLegal.status).toBe(202);
      expect(uMotion.status).toBe(202);

      const [rNotLegal, rMotion] = await Promise.all([
        waitForReview(server.baseUrl, uNotLegal.reviewId!, { timeoutMs: 110_000, intervalMs: 500 }),
        waitForReview(server.baseUrl, uMotion.reviewId!, { timeoutMs: 110_000, intervalMs: 500 }),
      ]);

      expect(rNotLegal.status).toBe("done");
      expect(rNotLegal.classification?.category).toBe("not_a_legal_document");
      expect(rNotLegal.outcome).toBe("rejected_not_legal");
      expect((await fetch(`${server.baseUrl}/api/reviews/${rNotLegal.id}/docx`)).status).toBe(409);

      expect(rMotion.status).toBe("done");
      expect(rMotion.classification?.category).toBe("other_legal_document");
      expect(rMotion.outcome).toBe("skipped_non_agreement");
      expect((await fetch(`${server.baseUrl}/api/reviews/${rMotion.id}/docx`)).status).toBe(409);
    },
    120_000,
  );

  test(
    "L4: PDF upload, reconstruction, redlining, and preview against real OpenRouter",
    async () => {
      const upload = await uploadReview(server.baseUrl, {
        fileName: "live-contract.pdf",
        bytes: generateTextPdf(),
      });
      expect(upload.status).toBe(202);
      const review = await waitForReview(server.baseUrl, upload.reviewId!, {
        timeoutMs: 110_000,
        intervalMs: 500,
      });

      expect(review.status).toBe("done");
      expect(review.outcome).toBe("redlined");
      expect(review.warnings.some((w) => /reconstructed/i.test(w))).toBe(true);

      const docxRes = await fetch(`${server.baseUrl}/api/reviews/${review.id}/docx`);
      expect(docxRes.status).toBe(200);
      const inspected = inspectDocxZip(new Uint8Array(await docxRes.arrayBuffer()));
      expect(inspected.hasTrackedChanges || inspected.comments.length >= 1).toBe(true);

      const pdfRes = await fetch(`${server.baseUrl}/api/reviews/${review.id}/preview.pdf`);
      expect(pdfRes.status).toBe(200);
      const pdfBytes = new Uint8Array(await pdfRes.arrayBuffer());
      expect(new TextDecoder().decode(pdfBytes.subarray(0, 5))).toBe("%PDF-");
    },
    120_000,
  );
});
