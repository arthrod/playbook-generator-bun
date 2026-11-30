import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createDocxEngine } from "../../src/docx/engine.ts";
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

const apiKey = process.env.RUN_LIVE_OPENROUTER === "1"
  ? loadOpenRouterKeyFromEnv() ?? undefined
  : undefined;

describe.skipIf(!apiKey)("Live OpenRouter E2E Scenarios (L1–L4)", () => {
  let server: TestServerHandle;

  beforeAll(async () => {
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
      const upload = await uploadReview(server, {
        fileName: "live-clean-nda.docx",
        bytes: generateCleanNdaDocx(),
      });
      expect(upload.status).toBe(202);
      const review = await waitForReview(server, upload.reviewId!, {
        timeoutMs: 110_000,
        intervalMs: 500,
      });

      expect(review.status).toBe("done");
      expect(review.outcome).toBe("redlined");
      expect(review.classification?.category).toBe("matched_playbook");
      expect(review.classification?.matched_playbook_id).toBe("pb-mutual-nda");
      expect((review.general_comment ?? "").trim().length).toBeGreaterThan(0);

      const docxRes = await fetch(`${server.baseUrl}/api/reviews/${review.id}/docx`, { headers: server.adminHeaders() });
      expect(docxRes.status).toBe(200);
      const inspected = inspectDocxZip(new Uint8Array(await docxRes.arrayBuffer()));
      expect(inspected.hasTrackedChanges || inspected.comments.length >= 1).toBe(true);

      const pdfRes = await fetch(`${server.baseUrl}/api/reviews/${review.id}/preview.pdf`, { headers: server.adminHeaders() });
      expect(pdfRes.status).toBe(200);
      const pdfBytes = new Uint8Array(await pdfRes.arrayBuffer());
      expect(new TextDecoder().decode(pdfBytes.subarray(0, 5))).toBe("%PDF-");
    },
    120_000,
  );

  test(
    "L2: Counterparty-redlined draft global assessment preserves Counterparty Counsel revisions and comments against real OpenRouter",
    async () => {
      const inputBytes = generateCounterpartyRedlinedDocx();
      const upload = await uploadReview(server, {
        fileName: "live-counterparty-nda.docx",
        bytes: inputBytes,
      });
      expect(upload.status).toBe(202);
      const review = await waitForReview(server, upload.reviewId!, {
        timeoutMs: 110_000,
        intervalMs: 500,
      });

      expect(review.prior_draft?.isCounterpartyResponse).toBe(true);
      expect(review.status).toBe("done");
      expect(review.outcome).toBe("redlined");
      expect((review.general_comment ?? "").trim().length).toBeGreaterThan(0);

      const docxRes = await fetch(`${server.baseUrl}/api/reviews/${review.id}/docx`, { headers: server.adminHeaders() });
      expect(docxRes.status).toBe(200);
      const outputBytes = new Uint8Array(await docxRes.arrayBuffer());
      const engine = createDocxEngine();
      const counterpartyAuthor = "Counterparty Counsel";
      const changeKeys = async (bytes: Uint8Array) =>
        (await engine.listChanges(bytes))
          .filter(({ author }) => author === counterpartyAuthor)
          .map(({ author, type, text }) => JSON.stringify([author, type, text]))
          .sort();
      const commentKeys = async (bytes: Uint8Array) =>
        (await engine.listComments(bytes))
          .filter(({ author }) => author === counterpartyAuthor)
          .map(({ author, text }) => JSON.stringify([author, text]))
          .sort();

      const inputChanges = await changeKeys(inputBytes);
      const inputComments = await commentKeys(inputBytes);
      expect(inputChanges.length).toBeGreaterThan(0);
      expect(inputComments.length).toBeGreaterThan(0);
      expect(await changeKeys(outputBytes)).toEqual(inputChanges);
      expect(await commentKeys(outputBytes)).toEqual(inputComments);
    },
    120_000,
  );

  test(
    "L3: Non-agreement legal document and non-legal document triage against real OpenRouter",
    async () => {
      const [uNotLegal, uMotion] = await Promise.all([
        uploadReview(server, {
          fileName: "live-not-legal.docx",
          bytes: generateNotLegalDocx(),
        }),
        uploadReview(server, {
          fileName: "live-motion.docx",
          bytes: generateNonAgreementLegalDocx(),
        }),
      ]);
      expect(uNotLegal.status).toBe(202);
      expect(uMotion.status).toBe(202);

      const [rNotLegal, rMotion] = await Promise.all([
        waitForReview(server, uNotLegal.reviewId!, { timeoutMs: 110_000, intervalMs: 500 }),
        waitForReview(server, uMotion.reviewId!, { timeoutMs: 110_000, intervalMs: 500 }),
      ]);

      expect(rNotLegal.status).toBe("done");
      expect(rNotLegal.classification?.category).toBe("not_a_legal_document");
      expect(rNotLegal.outcome).toBe("rejected_not_legal");
      expect((await fetch(`${server.baseUrl}/api/reviews/${rNotLegal.id}/docx`, { headers: server.adminHeaders() })).status).toBe(409);

      expect(rMotion.status).toBe("done");
      expect(rMotion.classification?.category).toBe("other_legal_document");
      expect(rMotion.outcome).toBe("skipped_non_agreement");
      expect((await fetch(`${server.baseUrl}/api/reviews/${rMotion.id}/docx`, { headers: server.adminHeaders() })).status).toBe(409);
    },
    120_000,
  );

  test(
    "L4: PDF upload, reconstruction, redlining, and preview against real OpenRouter",
    async () => {
      const upload = await uploadReview(server, {
        fileName: "live-contract.pdf",
        bytes: generateTextPdf(),
      });
      expect(upload.status).toBe(202);
      const review = await waitForReview(server, upload.reviewId!, {
        timeoutMs: 110_000,
        intervalMs: 500,
      });

      expect(review.status).toBe("done");
      expect(review.outcome).toBe("redlined");
      expect(review.warnings.some((w) => /reconstructed/i.test(w))).toBe(true);

      const docxRes = await fetch(`${server.baseUrl}/api/reviews/${review.id}/docx`, { headers: server.adminHeaders() });
      expect(docxRes.status).toBe(200);
      const inspected = inspectDocxZip(new Uint8Array(await docxRes.arrayBuffer()));
      expect(inspected.hasTrackedChanges || inspected.comments.length >= 1).toBe(true);

      const pdfRes = await fetch(`${server.baseUrl}/api/reviews/${review.id}/preview.pdf`, { headers: server.adminHeaders() });
      expect(pdfRes.status).toBe(200);
      const pdfBytes = new Uint8Array(await pdfRes.arrayBuffer());
      expect(new TextDecoder().decode(pdfBytes.subarray(0, 5))).toBe("%PDF-");
    },
    120_000,
  );
});
