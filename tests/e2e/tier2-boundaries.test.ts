import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import {
  buildMultiChunkDocx,
  generateCleanNdaDocx,
  generateScannedPdf,
  inspectDocxZip,
} from "./fixtures.ts";
import {
  DEFAULT_MOCK_API_KEY,
  runPriorDraftCli,
  startTestServer,
  uploadReview,
  waitForReview,
  type ReviewRecord,
  type TestServerHandle,
} from "./harness.ts";
import {
  createMockOpenRouterServer,
  type MockOpenRouterHandle,
} from "./mock-openrouter-server.ts";

describe("Tier 2 — Boundaries, Negative & Error Handling E2E Tests (T2.1–T2.10)", () => {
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

  test("T2.1 (F7): Scanned/image-only PDF fails cleanly with PDF_NO_TEXT and returns 409 on /docx", async () => {
    const upload = await uploadReview(server, {
      fileName: "scanned.pdf",
      bytes: generateScannedPdf(),
      playbookId: "pb-mutual-nda",
    });
    expect(upload.status).toBe(202);
    const review = await waitForReview(server, upload.reviewId!);

    expect(review.status).toBe("failed");
    expect(review.error ?? "").toContain("PDF_NO_TEXT");

    const docxRes = await fetch(`${server.baseUrl}/api/reviews/${review.id}/docx`, { headers: server.adminHeaders() });
    expect(docxRes.status).toBe(409);
  });

  test("T2.2 (F10): Invalid upload inputs (missing file, unsupported extension, 0-byte DOCX) are rejected cleanly", async () => {
    // Missing file
    const emptyForm = new FormData();
    const missingRes = await fetch(`${server.baseUrl}/api/reviews`, {
      method: "POST",
      headers: server.adminHeaders(),
      body: emptyForm,
    });
    expect(missingRes.status).toBe(400);

    // Unsupported extension (.txt and .png)
    const txtUpload = await uploadReview(server, {
      fileName: "notes.txt",
      bytes: new TextEncoder().encode("plain text"),
      contentType: "text/plain",
    });
    expect(txtUpload.status).toBe(400);

    const pngUpload = await uploadReview(server, {
      fileName: "image.png",
      bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
      contentType: "image/png",
    });
    expect(pngUpload.status).toBe(400);

    // 0-byte .docx: either 400 immediately or 202 -> failed cleanly, never crashes server
    const zeroUpload = await uploadReview(server, {
      fileName: "empty.docx",
      bytes: new Uint8Array(0),
    });
    expect(zeroUpload.status === 400 || zeroUpload.status === 202).toBe(true);
    if (zeroUpload.status === 202) {
      expect(zeroUpload.reviewId).toBeTruthy();
      const zeroReview = await waitForReview(server, zeroUpload.reviewId!);
      expect(zeroReview.status).toBe("failed");
      expect((zeroReview.error ?? "").length).toBeGreaterThan(0);
    }

    // Confirm server remains healthy
    const modeRes = await fetch(`${server.baseUrl}/api/mode`);
    expect(modeRes.status).toBe(200);
  });

  test("T2.3 (F8, F11): Partial chunk LLM 500 and 429 failures still produce a redlined DOCX with chunk warning", async () => {
    for (const faultStatus of [500, 429]) {
      mock.reset();
      const seenChunks = new Set<string>();
      let poisonedChunkKey: string | null = null;
      mock.failWhere((req) => {
        if (req.detectedKind === "review_chunk") {
          const chunkKey = req.messages
            .filter((m) => m.role === "user")
            .map((m) => m.content)
            .join("\n");
          if (poisonedChunkKey === null) {
            seenChunks.add(chunkKey);
            if (seenChunks.size === 2) {
              poisonedChunkKey = chunkKey;
            }
          }
          if (poisonedChunkKey !== null && chunkKey === poisonedChunkKey) {
            return faultStatus;
          }
        }
        return null;
      });

      const upload = await uploadReview(server, {
        fileName: `partial-fault-${faultStatus}.docx`,
        bytes: buildMultiChunkDocx(60),
        playbookId: "pb-saas-msa",
      });
      expect(upload.status).toBe(202);
      const review = await waitForReview(server, upload.reviewId!, { timeoutMs: 30_000 });

      expect(review.status).toBe("done");
      expect(review.outcome).toBe("redlined");
      expect(review.warnings.length).toBeGreaterThanOrEqual(1);

      const docxRes = await fetch(`${server.baseUrl}/api/reviews/${review.id}/docx`, { headers: server.adminHeaders() });
      expect(docxRes.status).toBe(200);
      const inspected = inspectDocxZip(new Uint8Array(await docxRes.arrayBuffer()));
      expect(inspected.hasTrackedChanges).toBe(true);
    }
  });

  test("T2.4 (F8): Invalid anchor retries once on transient miss, and falls back to general-comment-only DOCX when all ops invalid", async () => {
    // Subcase A: single invalid anchor on first chunk attempt -> retry succeeds
    mock.injectInvalidAnchor({ times: 1 });
    const uploadA = await uploadReview(server, {
      fileName: "retry-anchor.docx",
      bytes: generateCleanNdaDocx(),
      playbookId: "pb-mutual-nda",
    });
    expect(uploadA.status).toBe(202);
    const reviewA = await waitForReview(server, uploadA.reviewId!);
    expect(reviewA.status).toBe("done");
    expect(reviewA.outcome).toBe("redlined");

    const chunkCallsA = mock.requests.filter((r) => r.detectedKind === "review_chunk");
    expect(chunkCallsA.length).toBeGreaterThanOrEqual(2);

    const docxResA = await fetch(`${server.baseUrl}/api/reviews/${reviewA.id}/docx`, { headers: server.adminHeaders() });
    expect(docxResA.status).toBe(200);
    const inspectedA = inspectDocxZip(new Uint8Array(await docxResA.arrayBuffer()));
    expect(inspectedA.hasTrackedChanges).toBe(true);

    // Subcase B: all ops permanently invalid -> skipped_ops populated, DOCX still produced with general comment
    mock.reset();
    mock.injectAllInvalidOps(true);
    const uploadB = await uploadReview(server, {
      fileName: "all-invalid-anchors.docx",
      bytes: generateCleanNdaDocx(),
      playbookId: "pb-mutual-nda",
    });
    expect(uploadB.status).toBe(202);
    const reviewB = await waitForReview(server, uploadB.reviewId!);
    expect(reviewB.status).toBe("done");
    expect(reviewB.skipped_ops.length).toBeGreaterThanOrEqual(1);
    for (const skipped of reviewB.skipped_ops) {
      expect(skipped.reason.trim().length).toBeGreaterThan(0);
    }

    const docxResB = await fetch(`${server.baseUrl}/api/reviews/${reviewB.id}/docx`, { headers: server.adminHeaders() });
    expect(docxResB.status).toBe(200);
    const inspectedB = inspectDocxZip(new Uint8Array(await docxResB.arrayBuffer()));
    expect(inspectedB.comments.length).toBeGreaterThanOrEqual(1);
    expect((reviewB.general_comment ?? "").trim().length).toBeGreaterThan(0);
  });

  test("T2.5 (F3, F10): Unknown playbookId returns 400 and creates no review row", async () => {
    const beforeList = (await (await fetch(`${server.baseUrl}/api/reviews`, { headers: server.adminHeaders() })).json()) as ReviewRecord[];

    const upload = await uploadReview(server, {
      fileName: "small-nda.docx",
      bytes: generateCleanNdaDocx(),
      playbookId: "pb-does-not-exist",
    });
    expect(upload.status).toBe(400);

    const afterList = (await (await fetch(`${server.baseUrl}/api/reviews`, { headers: server.adminHeaders() })).json()) as ReviewRecord[];
    expect(afterList.length).toBe(beforeList.length);
  });

  test("T2.6 (F3, F10): Invalid POST /api/processing/playbooks returns 400 and unknown GET returns 404", async () => {
    const playbooksUrl = `${server.baseUrl}/api/processing/playbooks`;
    expect((await fetch(playbooksUrl, { method: "POST" })).status).toBe(401);

    const badJsonRes = await fetch(playbooksUrl, {
      method: "POST",
      headers: { ...server.adminHeaders(), "content-type": "application/json" },
      body: "{not-valid-json",
    });
    expect(badJsonRes.status).toBe(400);

    const missingFieldsRes = await fetch(playbooksUrl, {
      method: "POST",
      headers: { ...server.adminHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ title: "Missing ID and Record" }),
    });
    expect(missingFieldsRes.status).toBe(400);

    const notFoundRes = await fetch(`${server.baseUrl}/api/processing/playbooks/nonexistent-id-xyz`);
    expect(notFoundRes.status).toBe(404);
  });

  test("T2.7 (F9, F10): Unknown review ID returns 404; incomplete review returns 409 on /docx and /preview.pdf", async () => {
    const r1 = await fetch(`${server.baseUrl}/api/reviews/nonexistent-review-id`, { headers: server.adminHeaders() });
    expect(r1.status).toBe(404);
    const r2 = await fetch(`${server.baseUrl}/api/reviews/nonexistent-review-id/docx`, { headers: server.adminHeaders() });
    expect(r2.status).toBe(404);
    const r3 = await fetch(`${server.baseUrl}/api/reviews/nonexistent-review-id/preview.pdf`, { headers: server.adminHeaders() });
    expect(r3.status).toBe(404);

    // Hold completion with mock delay so we can query immediately while queued/running
    mock.setDelayMs(1500);
    const upload = await uploadReview(server, {
      fileName: "in-flight.docx",
      bytes: generateCleanNdaDocx(),
      playbookId: "pb-mutual-nda",
    });
    expect(upload.status).toBe(202);
    const id = upload.reviewId!;

    const earlyDocx = await fetch(`${server.baseUrl}/api/reviews/${id}/docx`, { headers: server.adminHeaders() });
    const earlyPdf = await fetch(`${server.baseUrl}/api/reviews/${id}/preview.pdf`, { headers: server.adminHeaders() });
    expect(earlyDocx.status).toBe(409);
    expect(earlyPdf.status).toBe(409);

    // Wait for background job to finish cleanly before next test
    mock.setDelayMs(0);
    await waitForReview(server, id);
  });

  test("T2.8 (F5): Prior-draft CLI exits non-zero with stderr message on missing file or no args", async () => {
    const missing = await runPriorDraftCli("/tmp/definitely-missing-file-xyz-99999.docx");
    expect(missing.exitCode).not.toBe(0);
    expect(missing.stderr.trim().length).toBeGreaterThan(0);

    const noArgs = await runPriorDraftCli();
    expect(noArgs.exitCode).not.toBe(0);
  });

  test("T2.9 (F2, F10): ADMIN_TOKEN guard on /api/playbooks remains intact (503 unset, 401 wrong, 200 valid)", async () => {
    const processingRes = await fetch(`${server.baseUrl}/api/processing/playbooks`);
    expect(processingRes.status).toBe(200);

    const playbooksUrl = `${server.baseUrl}/api/playbooks`;
    const noAuth = await fetch(playbooksUrl);
    expect(noAuth.status).toBe(401);

    const wrongAuth = await fetch(playbooksUrl, {
      headers: { authorization: "Bearer wrong-token" },
    });
    expect(wrongAuth.status).toBe(401);

    const goodAuth = await fetch(playbooksUrl, { headers: server.adminHeaders() });
    expect(goodAuth.status).toBe(200);
    const payload = (await goodAuth.json()) as { playbooks?: unknown[] };
    expect(Array.isArray(payload.playbooks)).toBe(true);

    const unconfiguredServer = await startTestServer({ llmMode: "fake", adminToken: "" });
    try {
      const unconfiguredRes = await fetch(`${unconfiguredServer.baseUrl}/api/playbooks`);
      expect(unconfiguredRes.status).toBe(503);
    } finally {
      await unconfiguredServer.stop();
    }
  });

  test("T2.10 (F1): Upstream LLM 401 auth error transitions review to failed with error message", async () => {
    mock.failNext(20, 401, {
      error: { message: "Invalid OpenRouter API key", type: "authentication_error" },
    });

    const upload = await uploadReview(server, {
      fileName: "auth-error.docx",
      bytes: generateCleanNdaDocx(),
    });
    expect(upload.status).toBe(202);
    const review = await waitForReview(server, upload.reviewId!, { timeoutMs: 25_000 });

    expect(review.status).toBe("failed");
    expect((review.error ?? "").trim().length).toBeGreaterThan(0);
  });
});
