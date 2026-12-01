import "../../backend/bun_shim.ts";
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Hono } from "hono";
import type {
  CreateReviewResponse,
  ReviewRecord,
} from "../../shared/processing_types.ts";
import { createRepos } from "../../src/db/repo/index.ts";
import { createProcessingRoutes } from "../../src/server/processing-routes.ts";

const REPO_ROOT = join(import.meta.dir, "..", "..");
const SMALL_DOCX = new Uint8Array(
  readFileSync(join(REPO_ROOT, "fixtures", "small.docx")),
);
const TEXT_PDF = new Uint8Array(
  readFileSync(join(REPO_ROOT, "fixtures", "text.pdf")),
);

function buildMultipartRequest(
  url: string,
  file?: { bytes: Uint8Array; name: string; type?: string },
  playbookId?: string,
  headers?: HeadersInit,
): Request {
  const form = new FormData();
  if (file) {
    const blob = new Blob([file.bytes.slice()], {
      type: file.type ?? "application/octet-stream",
    });
    form.append("file", new File([blob], file.name, { type: blob.type }));
  }
  if (playbookId !== undefined) {
    form.append("playbookId", playbookId);
  }
  return new Request(url, { method: "POST", body: form, headers });
}

describe("Processing HTTP API — /api/reviews", () => {
  it("accepts DOCX upload in auto mode and persists review, job, and exact input blob", async () => {
    const repos = createRepos(":memory:");
    repos.playbooks.seedCatalog();
    const api = createProcessingRoutes({ repos });

    try {
      const req = buildMultipartRequest("http://localhost/api/reviews", {
        bytes: SMALL_DOCX,
        name: "small.docx",
      });
      const res = await api.request(req);
      expect(res.status).toBe(202);

      const body = (await res.json()) as CreateReviewResponse;
      expect(body.status).toBe("queued");
      expect(typeof body.reviewId).toBe("string");
      expect(body.reviewId.length).toBeGreaterThan(0);

      const review = repos.reviews.getById(body.reviewId);
      expect(review).not.toBeNull();
      expect(review?.kind).toBe("docx");
      expect(review?.file_name).toBe("small.docx");
      expect(review?.selection_mode).toBe("auto");
      expect(review?.playbook_id).toBeNull();
      expect(review?.status).toBe("queued");

      const job = repos.jobs.getByReviewId(body.reviewId);
      expect(job).not.toBeNull();
      expect(job?.status).toBe("queued");
      expect(job?.attempts).toBe(0);

      const stored = repos.blobs.get(body.reviewId, "input");
      expect(stored).not.toBeNull();
      expect(stored).toEqual(SMALL_DOCX);
    } finally {
      repos.close();
    }
  });

  it("accepts PDF upload in manual mode and resolves default-best-practices alias", async () => {
    const repos = createRepos(":memory:");
    repos.playbooks.seedCatalog();
    const api = createProcessingRoutes({ repos });

    try {
      // Explicit playbookId
      const res1 = await api.request(
        buildMultipartRequest(
          "http://localhost/api/reviews",
          { bytes: TEXT_PDF, name: "agreement.pdf", type: "application/pdf" },
          "pb-mutual-nda",
        ),
      );
      expect(res1.status).toBe(202);
      const body1 = (await res1.json()) as CreateReviewResponse;
      const rev1 = repos.reviews.getById(body1.reviewId);
      expect(rev1?.kind).toBe("pdf");
      expect(rev1?.selection_mode).toBe("manual");
      expect(rev1?.playbook_id).toBe("pb-mutual-nda");

      // Alias resolution
      const res2 = await api.request(
        buildMultipartRequest(
          "http://localhost/api/reviews",
          { bytes: SMALL_DOCX, name: "alias.docx" },
          "default-best-practices",
        ),
      );
      expect(res2.status).toBe(202);
      const body2 = (await res2.json()) as CreateReviewResponse;
      const rev2 = repos.reviews.getById(body2.reviewId);
      expect(rev2?.selection_mode).toBe("manual");
      expect(rev2?.playbook_id).toBe("pb-universal-other");
    } finally {
      repos.close();
    }
  });

  it("rejects unknown playbookId and invalid uploads with 400 leaving 0 rows", async () => {
    const repos = createRepos(":memory:");
    repos.playbooks.seedCatalog();
    const api = createProcessingRoutes({ repos });

    try {
      // Unknown playbookId
      const rUnknown = await api.request(
        buildMultipartRequest(
          "http://localhost/api/reviews",
          { bytes: SMALL_DOCX, name: "small.docx" },
          "nonexistent-playbook",
        ),
      );
      expect(rUnknown.status).toBe(400);

      // Missing file field
      const rMissing = await api.request(
        buildMultipartRequest("http://localhost/api/reviews"),
      );
      expect(rMissing.status).toBe(400);

      // Unsupported extension
      const rTxt = await api.request(
        buildMultipartRequest("http://localhost/api/reviews", {
          bytes: new Uint8Array([65, 66, 67]),
          name: "notes.txt",
        }),
      );
      expect(rTxt.status).toBe(400);

      // Empty file
      const rEmpty = await api.request(
        buildMultipartRequest("http://localhost/api/reviews", {
          bytes: new Uint8Array(0),
          name: "empty.docx",
        }),
      );
      expect(rEmpty.status).toBe(400);

      // Non-multipart JSON body
      const rJson = await api.request(
        new Request("http://localhost/api/reviews", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ file: "nope" }),
        }),
      );
      expect(rJson.status).toBe(400);

      expect(repos.reviews.list().length).toBe(0);
      expect(repos.jobs.list().length).toBe(0);
    } finally {
      repos.close();
    }
  });

  it("enforces maxUploadBytes with 413 and allows exact boundary size", async () => {
    const repos = createRepos(":memory:");
    const api = createProcessingRoutes({ repos, maxUploadBytes: 1024 });

    try {
      const oversize = new Uint8Array(2048).fill(0x50);
      const rOver = await api.request(
        buildMultipartRequest("http://localhost/api/reviews", {
          bytes: oversize,
          name: "too-big.docx",
        }),
      );
      expect(rOver.status).toBe(413);
      expect(repos.reviews.list().length).toBe(0);

      const exact = new Uint8Array(1024).fill(0x50);
      const rExact = await api.request(
        buildMultipartRequest("http://localhost/api/reviews", {
          bytes: exact,
          name: "exact.docx",
        }),
      );
      expect(rExact.status).toBe(202);
      expect(repos.reviews.list().length).toBe(1);
    } finally {
      repos.close();
    }
  });

  it.each([undefined, "128"])("rejects oversized multipart fields regardless of Content-Length (%s)", async (contentLength) => {
    const repos = createRepos(":memory:");
    const api = createProcessingRoutes({ repos, maxUploadBytes: 1024 });
    try {
      const form = new FormData();
      form.append("file", new File(["small"], "small.docx"));
      form.append("notes", "x".repeat(66 * 1024));
      const encoded = new Response(form);
      const headers = new Headers(encoded.headers);
      if (contentLength !== undefined) headers.set("Content-Length", contentLength);
      const res = await api.request(new Request("http://localhost/api/reviews", {
        method: "POST",
        headers,
        body: encoded.body,
      }));

      expect(res.status).toBe(413);
      expect(repos.reviews.list()).toEqual([]);
      expect(repos.jobs.list()).toEqual([]);
    } finally {
      repos.close();
    }
  });

  it("lists reviews newest-first and retrieves individual reviews (or 404)", async () => {
    const repos = createRepos(":memory:");
    const api = createProcessingRoutes({ repos });

    try {
      const r1 = (await (
        await api.request(
          buildMultipartRequest("http://localhost/api/reviews", {
            bytes: SMALL_DOCX,
            name: "first.docx",
          }),
        )
      ).json()) as CreateReviewResponse;

      const r2 = (await (
        await api.request(
          buildMultipartRequest("http://localhost/api/reviews", {
            bytes: SMALL_DOCX,
            name: "second.docx",
          }),
        )
      ).json()) as CreateReviewResponse;

      const listRes = await api.request("/api/reviews");
      expect(listRes.status).toBe(200);
      const list = (await listRes.json()) as ReviewRecord[];
      expect(list.length).toBe(2);
      expect(list[0].id).toBe(r2.reviewId);
      expect(list[1].id).toBe(r1.reviewId);

      const getRes = await api.request(`/api/reviews/${r1.reviewId}`);
      expect(getRes.status).toBe(200);
      const fetched = (await getRes.json()) as ReviewRecord;
      expect(fetched.id).toBe(r1.reviewId);
      expect(fetched.file_name).toBe("first.docx");

      const notFoundRes = await api.request("/api/reviews/no-such-id");
      expect(notFoundRes.status).toBe(404);
    } finally {
      repos.close();
    }
  });

  describe("mounted backend/index.http.tsx integration", () => {
    const token = "review-test+token";
    const headers = { Authorization: `Bearer ${token}` };
    let dir: string;
    let prevDbPath: string | undefined;
    let prevAdminToken: string | undefined;
    let fullApp: Hono;

    beforeAll(async () => {
      prevDbPath = process.env.PLAYBOOK_DB_PATH;
      prevAdminToken = process.env.ADMIN_TOKEN;
      process.env.ADMIN_TOKEN = token;
      dir = mkdtempSync(join(tmpdir(), "playbook-reviews-http-"));
      process.env.PLAYBOOK_DB_PATH = join(dir, "mounted.sqlite");
      const mod = await import("../../backend/index.http.tsx");
      fullApp = mod.app;
    });

    afterAll(() => {
      if (prevDbPath === undefined) {
        delete process.env.PLAYBOOK_DB_PATH;
      } else {
        process.env.PLAYBOOK_DB_PATH = prevDbPath;
      }
      if (prevAdminToken === undefined) {
        delete process.env.ADMIN_TOKEN;
      } else {
        process.env.ADMIN_TOKEN = prevAdminToken;
      }
      rmSync(dir, { recursive: true, force: true });
    });

    it.each([
      ["GET", "/api/reviews", 200],
      ["POST", "/api/reviews", 400],
      ["GET", "/api/reviews/unknown-id", 404],
      ["GET", "/api/reviews/unknown-id/docx", 404],
      ["GET", "/api/reviews/unknown-id/preview.pdf", 404],
      ["HEAD", "/api/reviews/unknown-id/docx", 404],
      ["POST", "/api/reviews/unknown-id/preview.pdf", 404],
    ] as const)("gates %s %s with ADMIN_TOKEN", async (method, path, handlerStatus) => {
      delete process.env.ADMIN_TOKEN;
      try {
        expect((await fullApp.request(path, { method, headers })).status).toBe(503);
      } finally {
        process.env.ADMIN_TOKEN = token;
      }
      expect((await fullApp.request(path, { method })).status).toBe(401);
      expect((await fullApp.request(path, {
        method,
        headers: { Authorization: "Bearer wrong-token" },
      })).status).toBe(401);
      expect((await fullApp.request(path, { method, headers })).status).toBe(handlerStatus);
    });

    it("never accepts the admin token from the query string", async () => {
      const { getDefaultProcessingRepos } = await import("../../backend/index.http.tsx");
      const repos = getDefaultProcessingRepos();
      const { id } = repos.reviews.create({
        file_name: "small.docx",
        kind: "docx",
        selection_mode: "auto",
      });
      repos.blobs.put(id, "output", SMALL_DOCX);
      repos.reviews.markDone(id, { outcome: "redlined" });

      const detail = `/api/reviews/${id}`;
      const query = `?token=${encodeURIComponent(token)}`;
      expect((await fullApp.request(`/api/reviews${query}`)).status).toBe(401);
      expect((await fullApp.request(detail + query)).status).toBe(401);
      for (const path of [`${detail}/docx`, `${detail}/preview.pdf`]) {
        expect((await fullApp.request(path + "?token=wrong")).status).toBe(401);
        expect((await fullApp.request(path + query, { method: "HEAD" })).status).toBe(401);
        expect((await fullApp.request(path + query, { method: "POST" })).status).toBe(401);
        expect((await fullApp.request(path + query)).status).toBe(401);
        expect((await fullApp.request(path, { headers })).status).toBe(200);
      }
    });

    it("allows >256KB multipart upload to POST /api/reviews without limitModelCalls blocking it", async () => {
      const payload = new Uint8Array(300 * 1024).fill(0x50);
      const res = await fullApp.request(
        buildMultipartRequest("http://localhost/api/reviews", {
          bytes: payload,
          name: "large-contract.docx",
        }, undefined, headers),
      );
      expect(res.status).toBe(202);
      const body = (await res.json()) as CreateReviewResponse;
      expect(body.status).toBe("queued");

      const getRes = await fullApp.request(`/api/reviews/${body.reviewId}`, { headers });
      expect(getRes.status).toBe(200);
    });

    it("keeps existing routes (/api/mode, /) working", async () => {
      const modeRes = await fullApp.request("/api/mode");
      expect(modeRes.status).toBe(200);
      const modeBody = (await modeRes.json()) as { demo: boolean };
      expect(typeof modeBody.demo).toBe("boolean");

      const rootRes = await fullApp.request("/");
      expect(rootRes.status).toBe(200);
    });
  });
});
