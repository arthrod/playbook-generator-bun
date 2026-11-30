import { describe, expect, it } from "bun:test";
import { createRepos } from "../../src/db/repo/index.ts";
import { createProcessingRoutes } from "../../src/server/processing-routes.ts";

const DOCX_MIME =
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const FAKE_OUTPUT_DOCX = new Uint8Array([
  0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x06, 0x00,
]);
const FAKE_PDF_BYTES = new TextEncoder().encode(
  "%PDF-1.4\n%fake-preview\n%%EOF\n",
);
const getAdminToken = () => "results-test-token";
const headers = { Authorization: `Bearer ${getAdminToken()}` };

describe("Processing HTTP API — /api/reviews/:id/docx & /preview.pdf", () => {
  it("sanitizes long redline filenames within the download time budget", async () => {
    const repos = createRepos(":memory:");
    const api = createProcessingRoutes({ repos, getAdminToken });
    try {
      const review = repos.reviews.create({
        file_name: `__A${"_".repeat(80_000)}Z__.docx`,
        kind: "docx",
      });
      repos.blobs.put(review.id, "output", FAKE_OUTPUT_DOCX);
      repos.reviews.markDone(review.id, { outcome: "redlined" });

      const startedAt = performance.now();
      const response = await api.request(`/api/reviews/${review.id}/docx`, { headers });
      expect(performance.now() - startedAt).toBeLessThan(500);
      expect(response.status).toBe(200);
      expect(response.headers.get("content-disposition")).toBe(
        `attachment; filename="A${"_".repeat(119)}-redlined.docx"`,
      );
    } finally {
      repos.close();
    }
  });

  it("serves DOCX and rendered PDF preview when review is done with an output blob", async () => {
    const repos = createRepos(":memory:");
    const receivedDocx: Uint8Array[] = [];

    const api = createProcessingRoutes({
      repos,
      getAdminToken,
      docxEngine: {
        async renderPreviewPdf(bytes: Uint8Array): Promise<Uint8Array> {
          receivedDocx.push(bytes);
          return FAKE_PDF_BYTES;
        },
      },
    });

    try {
      const { review } = repos.createReviewWithJob(
        { file_name: 'Client "Draft" NDA.docx', kind: "docx" },
        new Uint8Array([1, 2, 3]),
      );
      repos.blobs.put(review.id, "output", FAKE_OUTPUT_DOCX);
      repos.reviews.markDone(review.id, {
        outcome: "redlined",
        general_comment: "Looks good with minor edits.",
      });

      const docxRes = await api.request(`/api/reviews/${review.id}/docx`, { headers });
      expect(docxRes.status).toBe(200);
      expect(docxRes.headers.get("content-type")).toBe(DOCX_MIME);
      const disposition = docxRes.headers.get("content-disposition") ?? "";
      expect(disposition).toContain("attachment;");
      expect(disposition).toContain("-redlined.docx");
      expect(disposition).not.toContain('""');
      const docxBuf = new Uint8Array(await docxRes.arrayBuffer());
      expect(docxBuf).toEqual(FAKE_OUTPUT_DOCX);

      const pdfRes = await api.request(`/api/reviews/${review.id}/preview.pdf`, { headers });
      expect(pdfRes.status).toBe(200);
      expect(pdfRes.headers.get("content-type")).toBe("application/pdf");
      const pdfBuf = new Uint8Array(await pdfRes.arrayBuffer());
      expect(new TextDecoder().decode(pdfBuf.slice(0, 5))).toBe("%PDF-");
      expect(pdfBuf).toEqual(FAKE_PDF_BYTES);
      expect(receivedDocx.length).toBe(1);
      expect(receivedDocx[0]).toEqual(FAKE_OUTPUT_DOCX);
    } finally {
      repos.close();
    }
  });

  it("returns 503 for preview.pdf when docxEngine is omitted", async () => {
    const repos = createRepos(":memory:");
    const api = createProcessingRoutes({ repos, getAdminToken });

    try {
      const { review } = repos.createReviewWithJob(
        { file_name: "done.docx", kind: "docx" },
        new Uint8Array([1, 2, 3]),
      );
      repos.blobs.put(review.id, "output", FAKE_OUTPUT_DOCX);
      repos.reviews.markDone(review.id, { outcome: "redlined" });

      const pdfRes = await api.request(`/api/reviews/${review.id}/preview.pdf`, { headers });
      expect(pdfRes.status).toBe(503);
    } finally {
      repos.close();
    }
  });

  it("returns 409 for queued, running, failed, or done-without-output reviews", async () => {
    const repos = createRepos(":memory:");
    const api = createProcessingRoutes({
      repos,
      getAdminToken,
      docxEngine: {
        async renderPreviewPdf(): Promise<Uint8Array> {
          return FAKE_PDF_BYTES;
        },
      },
    });

    try {
      const { review: rQueued } = repos.createReviewWithJob(
        { file_name: "queued.docx", kind: "docx" },
        new Uint8Array([1]),
      );

      const { review: rRunning } = repos.createReviewWithJob(
        { file_name: "running.docx", kind: "docx" },
        new Uint8Array([2]),
      );
      repos.reviews.markRunning(rRunning.id);

      const { review: rFailed } = repos.createReviewWithJob(
        { file_name: "failed.docx", kind: "docx" },
        new Uint8Array([3]),
      );
      repos.reviews.markFailed(rFailed.id, "boom");

      const { review: rSkipped } = repos.createReviewWithJob(
        { file_name: "memo.docx", kind: "docx" },
        new Uint8Array([4]),
      );
      repos.reviews.markDone(rSkipped.id, {
        outcome: "skipped_non_agreement",
        general_comment: "Not an agreement.",
      });

      for (const id of [rQueued.id, rRunning.id, rFailed.id, rSkipped.id]) {
        const dRes = await api.request(`/api/reviews/${id}/docx`, { headers });
        expect(dRes.status).toBe(409);

        const pRes = await api.request(`/api/reviews/${id}/preview.pdf`, { headers });
        expect(pRes.status).toBe(409);
      }
    } finally {
      repos.close();
    }
  });

  it("returns 404 for unknown review IDs on both /docx and /preview.pdf", async () => {
    const repos = createRepos(":memory:");
    const api = createProcessingRoutes({
      repos,
      docxEngine: {
        async renderPreviewPdf(): Promise<Uint8Array> {
          return FAKE_PDF_BYTES;
        },
      },
    });

    try {
      const dRes = await api.request("/api/reviews/unknown-id/docx");
      expect(dRes.status).toBe(404);

      const pRes = await api.request("/api/reviews/unknown-id/preview.pdf");
      expect(pRes.status).toBe(404);
    } finally {
      repos.close();
    }
  });
});
