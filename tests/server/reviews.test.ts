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

function createDisposableRepos() {
  const repos = createRepos(":memory:");
  return { ...repos, [Symbol.dispose]: repos.close };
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
      const first = await api.request(
        buildMultipartRequest("http://localhost/api/reviews", {
          bytes: SMALL_DOCX,
          name: "first.docx",
        }),
      );
      const r1 = (await first.json()) as CreateReviewResponse;
      const cookie = first.headers.get("set-cookie")?.split(";")[0];
      expect(cookie ?? "").toMatch(/^pg_sid=[A-Za-z0-9_-]{43}$/);
      const headers = { Cookie: cookie! };

      const r2 = (await (
        await api.request(
          buildMultipartRequest("http://localhost/api/reviews", {
            bytes: SMALL_DOCX,
            name: "second.docx",
          }, undefined, headers),
        )
      ).json()) as CreateReviewResponse;

      const listRes = await api.request("/api/reviews", { headers });
      expect(listRes.status).toBe(200);
      const list = (await listRes.json()) as ReviewRecord[];
      expect(list.length).toBe(2);
      expect(list[0].id).toBe(r2.reviewId);
      expect(list[1].id).toBe(r1.reviewId);

      const getRes = await api.request(`/api/reviews/${r1.reviewId}`, { headers });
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

  it.each([
    ["http://localhost", undefined, false],
    ["https://localhost", undefined, true],
    ["http://localhost", "https", true],
    ["http://localhost", "http", false],
  ] as const)("sets visitor cookie attributes for %s with forwarded protocol %s", async (origin, forwarded, secure) => {
    using repos = createDisposableRepos();
    const api = createProcessingRoutes({ repos });
    const headers = forwarded ? { "X-Forwarded-Proto": forwarded } : undefined;
    const res = await api.request(`${origin}/api/reviews`, { headers });
    expect(res.status).toBe(200);
    const parts = res.headers.get("set-cookie")?.split("; ").sort();
    expect(parts).toEqual([
      "HttpOnly", "Max-Age=2592000", "Path=/", "SameSite=Strict",
      ...(secure ? ["Secure"] : []),
      expect.stringMatching(/^pg_sid=[A-Za-z0-9_-]{43}$/),
    ]);
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it.each([
    "short", "A".repeat(42) + "+", "A".repeat(43) + "=", "%41" + "A".repeat(42),
  ])("replaces malformed visitor cookie %s", async (malformed) => {
    using repos = createDisposableRepos();
    const api = createProcessingRoutes({ repos });
    const res = await api.request("/api/reviews/missing", {
      headers: { Cookie: `other=keep; pg_sid=${malformed}` },
    });
    expect(res.status).toBe(404);
    const cookie = res.headers.get("set-cookie")?.split(";")[0];
    expect(cookie ?? "").toMatch(/^pg_sid=[A-Za-z0-9_-]{43}$/);
    const next = await api.request("/api/reviews", { headers: { Cookie: cookie! } });
    expect(next.headers.get("set-cookie")).toBeNull();
  });

  it("stores the SHA-256 cookie hash with the review and rolls back if ownership cannot be saved", async () => {
    using repos = createDisposableRepos();
    const api = createProcessingRoutes({ repos });
    api.onError(() => new Response(null, { status: 500 }));
    const file = { bytes: SMALL_DOCX, name: "owned.docx" };
    const url = "http://localhost/api/reviews";
    const upload = await api.request(buildMultipartRequest(url, file));
    expect(upload.status).toBe(202);
    const cookie = upload.headers.get("set-cookie")?.match(/^pg_sid=([^;]+)/)?.[1];
    expect(cookie ?? "").toMatch(/^[A-Za-z0-9_-]{43}$/);
    const { reviewId } = (await upload.json()) as CreateReviewResponse;
    const stored = repos.db.query("SELECT owner_hash FROM review_owners WHERE review_id = ?").get(reviewId);
    expect(stored).toEqual({ owner_hash: new Bun.CryptoHasher("sha256").update(cookie!).digest("hex") });

    repos.db.exec(`CREATE TRIGGER reject_owner BEFORE INSERT ON review_owners
      BEGIN SELECT RAISE(ABORT, 'owner insert rejected'); END`);
    expect((await api.request(buildMultipartRequest(url, file))).status).toBe(500);
    expect(repos.reviews.list().map(({ id }) => id)).toEqual([reviewId]);
    expect(repos.jobs.list()).toHaveLength(1);
    expect(repos.db.query("SELECT review_id FROM blobs").all()).toEqual([{ review_id: reviewId }]);

    repos.reviews.delete(reviewId);
    expect(repos.db.query("SELECT review_id FROM review_owners").all()).toEqual([]);
  });

  function withTrustProxy<T>(mode: string | undefined, run: () => Promise<T>): Promise<T> {
    const saved = process.env.TRUST_PROXY;
    if (mode === undefined) delete process.env.TRUST_PROXY;
    else process.env.TRUST_PROXY = mode;
    return run().finally(() => {
      if (saved === undefined) delete process.env.TRUST_PROXY;
      else process.env.TRUST_PROXY = saved;
    });
  }

  function uploader(api: ReturnType<typeof createProcessingRoutes>) {
    return (forwardedFor: string, authorization?: string, name = "rate-limited.docx") =>
      api.request(buildMultipartRequest(
        "http://localhost/api/reviews",
        { bytes: SMALL_DOCX, name },
        undefined,
        { "X-Forwarded-For": forwardedFor, ...(authorization ? { Authorization: authorization } : {}) },
      ));
  }

  it("limits visitor uploads per proxy-reported IP while allowing admin uploads from the same IP", async () => {
    using repos = createDisposableRepos();
    const api = createProcessingRoutes({ repos, getAdminToken: () => "admin-token" });
    const upload = uploader(api);
    await withTrustProxy("xff", async () => {
      // The proxy appends the real client address last; earlier hops are client-controlled.
      for (let i = 0; i < 8; i++) {
        expect((await upload(`198.51.100.${i}, 192.0.2.1`)).status).toBe(202);
      }
      const limited = await upload("203.0.113.9, 192.0.2.1");
      expect(limited.status).toBe(429);
      expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
      expect((await upload("192.0.2.2")).status).toBe(202);
      for (let i = 0; i < 9; i++) {
        expect((await upload("192.0.2.1", "Bearer admin-token")).status).toBe(202);
      }
    });
    expect(repos.reviews.list()).toHaveLength(18);
  });

  it("ignores client-supplied forwarding headers unless TRUST_PROXY says a proxy sets them", async () => {
    using repos = createDisposableRepos();
    const api = createProcessingRoutes({ repos });
    const upload = uploader(api);
    await withTrustProxy(undefined, async () => {
      for (let i = 0; i < 8; i++) {
        expect((await upload(`198.51.100.${i}`)).status).toBe(202);
      }
      expect((await upload("198.51.100.200")).status).toBe(429);
    });
  });

  it("does not spend the upload quota on rejected uploads", async () => {
    using repos = createDisposableRepos();
    const api = createProcessingRoutes({ repos });
    const upload = uploader(api);
    await withTrustProxy("xff", async () => {
      for (let i = 0; i < 10; i++) {
        expect((await upload("192.0.2.7", undefined, "notes.txt")).status).toBe(400);
      }
      for (let i = 0; i < 8; i++) {
        expect((await upload("192.0.2.7")).status).toBe(202);
      }
      expect((await upload("192.0.2.7")).status).toBe(429);
    });
  });

  it("a cookieless upload sets exactly one pg_sid, and that cookie owns the review", async () => {
    using repos = createDisposableRepos();
    const api = createProcessingRoutes({ repos });
    const res = await api.request(buildMultipartRequest(
      "http://localhost/api/reviews",
      { bytes: SMALL_DOCX, name: "own.docx" },
      undefined,
      { "X-Session-Id": "tab_session_0001" },
    ));
    expect(res.status).toBe(202);
    const cookies = res.headers.getSetCookie().filter((c) => c.startsWith("pg_sid="));
    expect(cookies).toHaveLength(1);
    const cookie = cookies[0]!.split(";")[0]!;
    const { reviewId } = (await res.json()) as CreateReviewResponse;
    const own = await api.request(new Request(`http://localhost/api/reviews/${reviewId}`, { headers: { cookie } }));
    expect(own.status).toBe(200);
  });

  it("caps visitor uploads across all IPs", async () => {
    using repos = createDisposableRepos();
    const api = createProcessingRoutes({ repos, uploadLimits: { perIp: 8, global: 5, windowMs: 600_000 } });
    const upload = uploader(api);
    await withTrustProxy("xff", async () => {
      for (let i = 0; i < 5; i++) {
        expect((await upload(`192.0.2.${10 + i}`)).status).toBe(202);
      }
      expect((await upload("192.0.2.99")).status).toBe(429);
    });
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
    ] as const)("lets visitors reach %s %s and rejects wrong bearer credentials", async (method, path, handlerStatus) => {
      delete process.env.ADMIN_TOKEN;
      try {
        expect((await fullApp.request(path, { method })).status).toBe(handlerStatus);
        expect((await fullApp.request(path, { method, headers })).status).toBe(401);
      } finally {
        process.env.ADMIN_TOKEN = token;
      }
      expect((await fullApp.request(path, { method })).status).toBe(handlerStatus);
      expect((await fullApp.request(path, {
        method,
        headers: { Authorization: "Bearer wrong-token" },
      })).status).toBe(401);
      expect((await fullApp.request(path, { method, headers })).status).toBe(handlerStatus);
    });

    it("isolates visitor uploads, including artifacts, while admin can access either review", async () => {
      const { getDefaultProcessingRepos } = await import("../../backend/index.http.tsx");
      const repos = getDefaultProcessingRepos();
      const url = "http://localhost/api/reviews";
      const sessionHeader = { "X-Session-Id": crypto.randomUUID() };
      const aUpload = await fullApp.request(buildMultipartRequest(
        url, { bytes: SMALL_DOCX, name: "visitor-a.docx" }, undefined, sessionHeader,
      ));
      expect(aUpload.status).toBe(202);
      const a = (await aUpload.json()) as CreateReviewResponse;
      const cookieA = aUpload.headers.get("set-cookie")?.split(";")[0];
      expect(cookieA).toMatch(/^pg_sid=[A-Za-z0-9_-]{43}$/);
      const visitorA = { Cookie: cookieA! };

      const bList = await fullApp.request(url, { headers: sessionHeader });
      expect(bList.status).toBe(200);
      expect(await bList.json()).toEqual([]);
      const cookieB = bList.headers.get("set-cookie")?.split(";")[0];
      expect(cookieB).toMatch(/^pg_sid=[A-Za-z0-9_-]{43}$/);
      expect(cookieB).not.toBe(cookieA);
      const visitorB = { ...sessionHeader, Cookie: cookieB! };

      repos.blobs.put(a.reviewId, "output", SMALL_DOCX);
      repos.reviews.markDone(a.reviewId, { outcome: "redlined" });
      for (const suffix of ["", "/docx", "/preview.pdf"]) {
        const path = `/api/reviews/${a.reviewId}${suffix}`;
        const denied = await fullApp.request(path, { headers: visitorB });
        const unknown = await fullApp.request(`/api/reviews/unknown-id${suffix}`, { headers: visitorB });
        expect(denied.status).toBe(404);
        expect(await denied.json()).toEqual(await unknown.json());
        expect((await fullApp.request(path, { headers: visitorA })).status).toBe(200);
        expect((await fullApp.request(path, { headers })).status).toBe(200);
      }

      const bUpload = await fullApp.request(buildMultipartRequest(
        url, { bytes: SMALL_DOCX, name: "visitor-b.docx" }, undefined, visitorB,
      ));
      expect(bUpload.status).toBe(202);
      const b = (await bUpload.json()) as CreateReviewResponse;
      const ids = async (requestHeaders: HeadersInit) => {
        const response = await fullApp.request(url, { headers: requestHeaders });
        expect(response.status).toBe(200);
        return ((await response.json()) as ReviewRecord[]).map(({ id }) => id);
      };
      expect(await ids(visitorA)).toEqual([a.reviewId]);
      expect(await ids(visitorB)).toEqual([b.reviewId]);
      expect(await ids(headers)).toEqual([b.reviewId, a.reviewId]);
    });

    it("accepts and lists owned uploads with ADMIN_TOKEN unset", async () => {
      delete process.env.ADMIN_TOKEN;
      try {
        const upload = await fullApp.request(buildMultipartRequest(
          "http://localhost/api/reviews",
          { bytes: SMALL_DOCX, name: "public-demo.docx" },
          undefined,
          { "X-Forwarded-For": "192.0.2.3" },
        ));
        expect(upload.status).toBe(202);
        const { reviewId } = (await upload.json()) as CreateReviewResponse;
        const cookie = upload.headers.get("set-cookie")?.split(";")[0];
        expect(cookie).toMatch(/^pg_sid=[A-Za-z0-9_-]{43}$/);
        const list = await fullApp.request("/api/reviews", { headers: { Cookie: cookie! } });
        expect(list.status).toBe(200);
        expect(await list.json()).toMatchObject([{ id: reviewId }]);
      } finally {
        process.env.ADMIN_TOKEN = token;
      }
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
      const list = await fullApp.request(`/api/reviews${query}`);
      expect(list.status).toBe(200);
      expect(await list.json()).toEqual([]);
      expect((await fullApp.request(detail + query)).status).toBe(404);
      for (const path of [`${detail}/docx`, `${detail}/preview.pdf`]) {
        expect((await fullApp.request(path + "?token=wrong")).status).toBe(404);
        expect((await fullApp.request(path + query, { method: "HEAD" })).status).toBe(404);
        expect((await fullApp.request(path + query, { method: "POST" })).status).toBe(404);
        expect((await fullApp.request(path + query)).status).toBe(404);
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
