import { Hono } from "hono";
import { callerIp, createLimiter } from "../../backend/ratelimit.ts";
import type {
  CatalogPlaybook,
  CreateReviewResponse,
  DocxEngine,
} from "../../shared/processing_types.ts";
import type { PlaybookRecord } from "../../shared/types.ts";
import { assertPlaybookRecord } from "../../shared/catalog.ts";
import {
  UNIVERSAL_PLAYBOOK_ALIAS,
  UNIVERSAL_PLAYBOOK_ID,
} from "../../playbooks/catalog.ts";
import type { ProcessingRepos } from "../db/repo/index.ts";
import { setReviewRuntimeContext } from "./runtime-context.ts";
import { reviewAccess, type ReviewAccessEnv, sessionLogKey } from "./review-access.ts";
import { recordSessionLog } from "./session-logs.ts";

export const DEFAULT_MAX_UPLOAD_BYTES = 25 * 1024 * 1024; // 25 MB
const MULTIPART_OVERHEAD_BYTES = 64 * 1024;
const DOCX_MIME =
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const PLAYBOOK_ID_RE = /^[a-zA-Z0-9._-]{1,128}$/;

export type PreviewRenderer = Pick<DocxEngine, "renderPreviewPdf">;

export interface ProcessingRoutesOptions {
  /** Concrete repos object or lazy getter (used by backend/index.http.tsx to track PLAYBOOK_DB_PATH). */
  repos: ProcessingRepos | (() => ProcessingRepos);
  /** Optional PDF preview renderer; returns 503 if omitted or unavailable. */
  docxEngine?:
    | PreviewRenderer
    | (() => Promise<PreviewRenderer | null> | PreviewRenderer | null);
  /** Max uploaded file size in bytes (default 25 MB). */
  maxUploadBytes?: number;
  /** Reads the configured admin token at request time. */
  getAdminToken?: () => string | undefined;
  /**
   * Visitor upload caps (admins are exempt): `perIp` per caller and `global`
   * across all visitors, each per `windowMs`. Default 8 / 40 per 10 minutes.
   */
  uploadLimits?: { perIp: number; global: number; windowMs: number };
}

function buildSafeRedlinedFilename(originalName: string): string {
  const base =
    originalName
      .split(/[\\/]/)
      .pop()
      ?.replace(/\.(docx|pdf)$/i, "")
      .replace(/[^a-zA-Z0-9._-]/g, "_") ?? "";
  let start = 0;
  let end = base.length;
  while (start < end && base[start] === "_") start++;
  while (end > start && base[end - 1] === "_") end--;
  const stem = base.slice(start, Math.min(end, start + 120)) || "document";
  return `${stem}-redlined.docx`;
}

function validateCatalogPlaybookBody(body: unknown): CatalogPlaybook | string {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return "expected a JSON object";
  }
  const o = body as Record<string, unknown>;

  if (typeof o.id !== "string" || !PLAYBOOK_ID_RE.test(o.id.trim())) {
    return "id must be a non-empty string matching /^[a-zA-Z0-9._-]{1,128}$/";
  }
  const id = o.id.trim();
  if (id === UNIVERSAL_PLAYBOOK_ALIAS) {
    return `id is a reserved alias; use ${UNIVERSAL_PLAYBOOK_ID}`;
  }
  if (typeof o.title !== "string" || !o.title.trim()) {
    return "title must be a non-empty string";
  }
  if (typeof o.description !== "string" || !o.description.trim()) {
    return "description must be a non-empty string";
  }
  if (typeof o.isUniversal !== "boolean") {
    return "isUniversal must be a boolean";
  }
  if (
    typeof o.version !== "number" ||
    !Number.isInteger(o.version) ||
    o.version < 1
  ) {
    return "version must be an integer >= 1";
  }

  try {
    assertPlaybookRecord(o.record as PlaybookRecord);
  } catch (err: unknown) {
    return err instanceof Error ? err.message : String(err);
  }

  return {
    id,
    title: o.title.trim(),
    description: o.description.trim(),
    isUniversal: o.isUniversal,
    version: o.version,
    record: o.record as PlaybookRecord,
  };
}

export function createProcessingRoutes(options: ProcessingRoutesOptions): Hono<ReviewAccessEnv> {
  const app = new Hono<ReviewAccessEnv>();
  const maxUploadBytes = options.maxUploadBytes ?? DEFAULT_MAX_UPLOAD_BYTES;
  const maxBodyBytes = maxUploadBytes + MULTIPART_OVERHEAD_BYTES;
  const limits = options.uploadLimits ?? { perIp: 8, global: 40, windowMs: 600_000 };
  const uploadLimiter = createLimiter(Date.now, {
    perIpOnly: true,
    maxPerIp: limits.perIp,
    perIpWindowMs: limits.windowMs,
  });
  // One shared bucket: a ceiling that per-IP rotation cannot get around.
  const uploadCeiling = createLimiter(Date.now, {
    perIpOnly: true,
    maxPerIp: limits.global,
    perIpWindowMs: limits.windowMs,
  });
  const ALL_VISITORS = "*";
  const reposOption = options.repos;
  const getRepos: () => ProcessingRepos =
    typeof reposOption === "function" ? reposOption : () => reposOption;

  app.use("/api/reviews/*", reviewAccess(options.getAdminToken));

  function getAccessibleReview(repos: ProcessingRepos, id: string, ownerHash: string | null) {
    if (ownerHash !== null && repos.reviews.getOwner(id) !== ownerHash) return null;
    return repos.reviews.getById(id);
  }

  // 1. POST /api/reviews — multipart upload (.docx / .pdf) + optional playbookId
  app.post("/api/reviews", async (c) => {
    const ownerHash = c.get("reviewOwnerHash");
    const ip = callerIp(c);
    const tooMany = (retryAfterS?: number) => {
      c.header("Retry-After", String(retryAfterS ?? 60));
      return c.json({ error: "Too many uploads. Try again later." }, 429);
    };
    // Refuse early (before reading the body) when the caller is already over
    // a cap; a slot is spent only once the upload has been validated below.
    if (ownerHash !== null) {
      const ceiling = uploadCeiling.peek(ALL_VISITORS);
      if (!ceiling.ok) return tooMany(ceiling.retryAfterS);
      const mine = uploadLimiter.peek(ip);
      if (!mine.ok) return tooMany(mine.retryAfterS);
    }

    const contentLengthHeader = c.req.header("content-length");
    if (Number(contentLengthHeader) > maxBodyBytes) {
      return c.json({ error: "uploaded file exceeds maximum size" }, 413);
    }

    const reader = c.req.raw.body?.getReader();
    if (!reader) {
      return c.json({ error: "expected multipart/form-data body" }, 400);
    }
    let formData: FormData;
    try {
      const body = new Bun.ArrayBufferSink();
      body.start();
      let size = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > maxBodyBytes) {
          void reader.cancel().catch(() => {});
          return c.json({ error: "uploaded file exceeds maximum size" }, 413);
        }
        body.write(value);
      }
      formData = await new Response(body.end(), {
        headers: c.req.raw.headers,
      }).formData();
    } catch {
      return c.json({ error: "expected multipart/form-data body" }, 400);
    } finally {
      reader.releaseLock();
    }

    const file = formData.get("file");
    if (!(file instanceof File)) {
      return c.json({ error: "missing file field" }, 400);
    }

    const rawFileName = typeof file.name === "string" ? file.name : "";
    const fileName = rawFileName.split(/[\\/]/).pop()?.trim() || "";
    const lowerName = fileName.toLowerCase();
    let kind: "docx" | "pdf";
    if (lowerName.endsWith(".docx")) {
      kind = "docx";
    } else if (lowerName.endsWith(".pdf")) {
      kind = "pdf";
    } else {
      return c.json(
        { error: "unsupported file extension; expected .docx or .pdf" },
        400,
      );
    }

    if (file.size === 0) {
      return c.json({ error: "uploaded file is empty" }, 400);
    }
    if (file.size > maxUploadBytes) {
      return c.json({ error: "uploaded file exceeds maximum size" }, 413);
    }

    const repos = getRepos();

    // Validate optional playbookId BEFORE creating any DB rows
    const rawPlaybookId = formData.get("playbookId");
    if (rawPlaybookId !== null && typeof rawPlaybookId !== "string") {
      return c.json({ error: "invalid playbookId" }, 400);
    }
    const trimmedPlaybookId =
      typeof rawPlaybookId === "string" ? rawPlaybookId.trim() : "";

    let selectionMode: "manual" | "auto";
    let resolvedPlaybookId: string | null;

    if (trimmedPlaybookId === "") {
      selectionMode = "auto";
      resolvedPlaybookId = null;
    } else {
      const lookupId =
        trimmedPlaybookId === UNIVERSAL_PLAYBOOK_ALIAS
          ? UNIVERSAL_PLAYBOOK_ID
          : trimmedPlaybookId;
      const found = repos.playbooks.getById(lookupId);
      if (!found) {
        return c.json({ error: `unknown playbookId: ${trimmedPlaybookId}` }, 400);
      }
      selectionMode = "manual";
      resolvedPlaybookId = found.id;
    }

    const bytes = new Uint8Array(await file.arrayBuffer());
    if (bytes.byteLength === 0) {
      return c.json({ error: "uploaded file is empty" }, 400);
    }
    if (bytes.byteLength > maxUploadBytes) {
      return c.json({ error: "uploaded file exceeds maximum size" }, 413);
    }

    if (ownerHash !== null) {
      const mine = uploadLimiter.take(ip);
      if (!mine.ok) return tooMany(mine.retryAfterS);
      const ceiling = uploadCeiling.take(ALL_VISITORS);
      if (!ceiling.ok) return tooMany(ceiling.retryAfterS);
    }

    const { review } = repos.createReviewWithJob(
      {
        file_name: fileName,
        kind,
        playbook_id: resolvedPlaybookId,
        selection_mode: selectionMode,
        status: "queued",
      },
      bytes,
      undefined,
      ownerHash ?? undefined,
    );

    const sessionId = sessionLogKey(c) ?? undefined;
    const byokApiKey = c.req.header("x-openrouter-api-key")?.trim() || undefined;
    const byokModel = c.req.header("x-openrouter-model")?.trim() || undefined;
    setReviewRuntimeContext(review.id, {
      sessionId,
      apiKey: byokApiKey,
      model: byokModel,
    });
    recordSessionLog(sessionId, "info", "review.queued", {
      reviewId: review.id,
      fileName,
      kind,
      selectionMode,
      playbookId: resolvedPlaybookId,
      usingByokKey: Boolean(byokApiKey),
      modelOverride: byokModel ?? null,
    });

    const response: CreateReviewResponse = {
      reviewId: review.id,
      status: "queued",
    };
    return c.json(response, 202);
  });

  // 2. GET /api/reviews — list reviews newest first
  app.get("/api/reviews", (c) => {
    const repos = getRepos();
    const ownerHash = c.get("reviewOwnerHash");
    const list = ownerHash === null ? repos.reviews.list() : repos.reviews.listByOwner(ownerHash);
    return c.json(list, 200);
  });

  // 3. GET /api/reviews/:id — fetch single review
  app.get("/api/reviews/:id", (c) => {
    const repos = getRepos();
    const review = getAccessibleReview(repos, c.req.param("id"), c.get("reviewOwnerHash"));
    if (!review) {
      return c.json({ error: "review not found" }, 404);
    }
    return c.json(review, 200);
  });

  // 4. GET /api/reviews/:id/docx — download redlined DOCX
  app.get("/api/reviews/:id/docx", (c) => {
    const repos = getRepos();
    const id = c.req.param("id");
    const review = getAccessibleReview(repos, id, c.get("reviewOwnerHash"));
    if (!review) {
      return c.json({ error: "review not found" }, 404);
    }
    if (review.status !== "done") {
      return c.json(
        { error: "review is not complete", status: review.status },
        409,
      );
    }
    const bytes = repos.blobs.get(id, "output");
    if (!bytes) {
      return c.json(
        { error: "review has no output docx", outcome: review.outcome },
        409,
      );
    }

    const safeName = buildSafeRedlinedFilename(review.file_name);
    const bodyBytes = bytes.slice();
    return new Response(bodyBytes, {
      status: 200,
      headers: {
        "Content-Type": DOCX_MIME,
        "Content-Disposition": `attachment; filename="${safeName}"`,
        "Content-Length": String(bodyBytes.byteLength),
        "Cache-Control": "no-store",
      },
    });
  });

  // 5. GET /api/reviews/:id/preview.pdf — render output DOCX to PDF preview
  app.get("/api/reviews/:id/preview.pdf", async (c) => {
    const repos = getRepos();
    const id = c.req.param("id");
    const review = getAccessibleReview(repos, id, c.get("reviewOwnerHash"));
    if (!review) {
      return c.json({ error: "review not found" }, 404);
    }
    if (review.status !== "done") {
      return c.json(
        { error: "review is not complete", status: review.status },
        409,
      );
    }
    const docxBytes = repos.blobs.get(id, "output");
    if (!docxBytes) {
      return c.json(
        { error: "review has no output docx", outcome: review.outcome },
        409,
      );
    }

    if (!options.docxEngine) {
      return c.json({ error: "preview renderer unavailable" }, 503);
    }

    let engine: PreviewRenderer | null;
    try {
      engine =
        typeof options.docxEngine === "function"
          ? await options.docxEngine()
          : options.docxEngine;
    } catch {
      return c.json({ error: "preview renderer unavailable" }, 503);
    }

    if (!engine) {
      return c.json({ error: "preview renderer unavailable" }, 503);
    }

    const pdfBytes = (await engine.renderPreviewPdf(docxBytes)).slice();
    return new Response(pdfBytes, {
      status: 200,
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": 'inline; filename="preview.pdf"',
        "Content-Length": String(pdfBytes.byteLength),
        "Cache-Control": "no-store",
      },
    });
  });

  // 6. GET /api/processing/playbooks — list all processing playbooks
  app.get("/api/processing/playbooks", (c) => {
    const repos = getRepos();
    const list = repos.playbooks.list();
    return c.json(list, 200);
  });

  // 7. GET /api/processing/playbooks/:id — fetch single processing playbook
  app.get("/api/processing/playbooks/:id", (c) => {
    const repos = getRepos();
    const rawId = c.req.param("id");
    const lookupId =
      rawId === UNIVERSAL_PLAYBOOK_ALIAS ? UNIVERSAL_PLAYBOOK_ID : rawId;
    const pb = repos.playbooks.getById(lookupId);
    if (!pb) {
      return c.json({ error: "playbook not found" }, 404);
    }
    return c.json(pb, 200);
  });

  // 8. POST /api/processing/playbooks — create/upsert a CatalogPlaybook
  app.post("/api/processing/playbooks", async (c) => {
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: "invalid JSON body" }, 400);
    }

    const validated = validateCatalogPlaybookBody(body);
    if (typeof validated === "string") {
      return c.json({ error: validated }, 400);
    }

    const repos = getRepos();
    const saved = repos.playbooks.upsert(validated);
    return c.json(saved, 201);
  });

  return app;
}
