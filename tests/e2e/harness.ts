import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { REPO_ROOT } from "./fixtures.ts";

// ---------------------------------------------------------------------------
// Opaque-box Wire DTOs matching PROJECT.md § Interface Contracts
// (Defined locally to keep HTTP wire assertions independent of the server)
// ---------------------------------------------------------------------------

export interface AlternatePositionDto {
  rank: number;
  text: string;
  risk: "green" | "yellow" | "red";
}

export interface PlaybookRuleDto {
  id: string;
  topic: string;
  preferred: string;
  alternates: AlternatePositionDto[];
  avoid: string;
  risk: "green" | "yellow" | "red";
  sample_language: string;
  escalate_when: string;
  source_quote: string;
  raise_mode: "proactive" | "reactive" | "either";
  confidence: number;
  rationale: string;
}

export interface PlaybookBriefDto {
  intent: "full_playbook" | "format_only" | "single_clause" | "counter_paper" | "unsure";
  focus: string;
  name: string;
  audience: "legal" | "procurement" | "sales" | "business" | "external_counsel" | "mixed";
  our_side: string;
  contract_type: string;
  granularity: "low" | "default" | "high";
  notes: string;
  governing_law: string;
}

export interface PlaybookRecordDto {
  name: string;
  brief: PlaybookBriefDto;
  rules: PlaybookRuleDto[];
  summary: string;
  ai_notes: string;
  source_excerpt: string;
  source_filename: string | null;
  agreement_type?: string;
  party_vocabulary?: string;
  vault_only?: boolean;
  [key: string]: unknown;
}

export interface CatalogPlaybook {
  id: string;
  title: string;
  description: string;
  isUniversal: boolean;
  version: number;
  record: PlaybookRecordDto;
}

export type DocumentCategory =
  | "matched_playbook"
  | "other_agreement"
  | "other_legal_document"
  | "not_a_legal_document";

export interface ClassificationResult {
  category: DocumentCategory;
  matched_playbook_id: string | null;
  detected_document_type: string;
  confidence: number;
  rationale: string;
}

export interface ExistingChangeSummary {
  id?: string;
  type: "insert" | "delete" | "replace" | "move" | "other";
  author: string;
  text: string;
  paragraphId?: string;
}

export interface ExistingCommentSummary {
  id: string;
  author: string;
  text: string;
  paragraphId?: string;
}

export interface PriorDraftAssessment {
  sourceKind: "docx" | "pdf";
  isCounterpartyResponse: boolean;
  hasTrackChanges: boolean;
  changeCount: number;
  insertionCount: number;
  deletionCount: number;
  hasComments: boolean;
  commentCount: number;
  authors: string[];
  existingChangesSummary: ExistingChangeSummary[];
  existingCommentsSummary: ExistingCommentSummary[];
  assessmentNote: string;
}

export interface EditOp {
  op: "replace" | "insert" | "delete" | "comment";
  paragraphId: string;
  anchor: string;
  newText?: string;
  internal_comment: string;
  comment_in_redline?: string | null;
  sectionPath?: string[];
  ruleId?: string;
}

export type ReviewStatus = "queued" | "running" | "done" | "failed";
export type ReviewOutcome =
  | "redlined"
  | "skipped_non_agreement"
  | "rejected_not_legal"
  | "failed";

export interface ReviewRecord {
  id: string;
  file_name: string;
  kind: "docx" | "pdf";
  playbook_id: string | null;
  selection_mode: "manual" | "auto";
  status: ReviewStatus;
  outcome: ReviewOutcome | null;
  classification: ClassificationResult | null;
  prior_draft: PriorDraftAssessment | null;
  general_comment: string | null;
  warnings: string[];
  applied_ops: EditOp[];
  skipped_ops: Array<{ op: EditOp; reason: string }>;
  error: string | null;
  created_at: string;
  updated_at: string;
}

// ---------------------------------------------------------------------------
// Harness Utilities
// ---------------------------------------------------------------------------

export interface StartTestServerOptions {
  llmMode?: "openrouter" | "fake";
  openRouterBaseUrl?: string;
  openRouterApiKey?: string;
  openRouterModel?: string;
  /** Pass "" to exercise the unconfigured admin gate. */
  adminToken?: string;
  extraEnv?: Record<string, string>;
  startupTimeoutMs?: number;
}

export interface TestServerHandle {
  readonly baseUrl: string;
  readonly port: number;
  readonly dbPath: string;
  readonly tmpDir: string;
  adminHeaders(): { authorization: string };
  stop(): Promise<void>;
}

type TestServerConnection = Pick<TestServerHandle, "baseUrl" | "adminHeaders">;

export const DEFAULT_MOCK_API_KEY = "sk-or-test-mock-key-0000";

function reserveFreePort(): number {
  const probe = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch() {
      return new Response("ok");
    },
  });
  const port = probe.port ?? 0;
  probe.stop(true);
  if (port <= 0) {
    throw new Error("Failed to reserve an ephemeral localhost port");
  }
  return port;
}

async function drainStream(
  stream: ReadableStream<Uint8Array> | null,
  sink: string[],
  maxChunks = 200,
): Promise<void> {
  if (!stream) return;
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (sink.length < maxChunks) {
        sink.push(decoder.decode(value, { stream: true }));
      }
    }
  } catch {
    // Process closed stream on shutdown
  }
}

function redactSecrets(text: string, ...secrets: string[]): string {
  for (const secret of secrets) {
    if (secret.length >= 6) text = text.split(secret).join("[REDACTED]");
  }
  return text;
}

/**
 * Spawns `bun run backend/server.bun.ts` on an isolated temp SQLite database and ephemeral port.
 */
export async function startTestServer(
  opts: StartTestServerOptions = {},
): Promise<TestServerHandle> {
  const port = reserveFreePort();
  const tmpDir = mkdtempSync(join(tmpdir(), "pb-e2e-"));
  const dbPath = join(tmpDir, "playbook.sqlite");
  const baseUrl = `http://127.0.0.1:${port}`;
  const startupTimeoutMs = opts.startupTimeoutMs ?? 15_000;

  const childEnv: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (typeof v === "string") {
      childEnv[k] = v;
    }
  }

  // Isolate auth & provider env vars from host environment
  delete childEnv.OPENROUTER_BASE_URL;
  delete childEnv.OPENAI_BASE_URL;
  delete childEnv.OPENROUTER_API_KEY;
  delete childEnv.OPENAI_API_KEY;
  delete childEnv.OPENROUTER_MODEL;

  childEnv.PORT = String(port);
  childEnv.PLAYBOOK_DB_PATH = dbPath;
  childEnv.SQLITE_DB_PATH = dbPath;
  childEnv.LLM = opts.llmMode ?? "openrouter";

  if (opts.openRouterBaseUrl) {
    childEnv.OPENROUTER_BASE_URL = opts.openRouterBaseUrl;
    childEnv.OPENAI_BASE_URL = opts.openRouterBaseUrl;
  }

  const apiKey = opts.openRouterApiKey ?? DEFAULT_MOCK_API_KEY;
  childEnv.OPENROUTER_API_KEY = apiKey;
  childEnv.OPENAI_API_KEY = apiKey;
  childEnv.OPENROUTER_MODEL = opts.openRouterModel ?? "openrouter/free";

  childEnv.ADMIN_TOKEN = opts.adminToken ?? crypto.randomUUID();

  if (opts.extraEnv) {
    for (const [k, v] of Object.entries(opts.extraEnv)) {
      childEnv[k] = v;
    }
  }
  const adminToken = childEnv.ADMIN_TOKEN.trim();

  const proc = Bun.spawn(["bun", "run", "backend/server.bun.ts"], {
    cwd: REPO_ROOT,
    env: childEnv,
    stdout: "pipe",
    stderr: "pipe",
  });

  const stdoutChunks: string[] = [];
  const stderrChunks: string[] = [];
  void drainStream(proc.stdout, stdoutChunks);
  void drainStream(proc.stderr, stderrChunks);

  const deadline = Date.now() + startupTimeoutMs;
  let ready = false;
  let lastError = "";

  while (Date.now() < deadline) {
    if (proc.exitCode !== null) {
      const outLog = redactSecrets(stdoutChunks.join(""), apiKey, adminToken);
      const errLog = redactSecrets(stderrChunks.join(""), apiKey, adminToken);
      rmSync(tmpDir, { recursive: true, force: true });
      throw new Error(
        `backend/server.bun.ts exited prematurely with code ${proc.exitCode}.\nSTDOUT:\n${outLog}\nSTDERR:\n${errLog}`,
      );
    }
    try {
      const res = await fetch(`${baseUrl}/api/mode`, {
        signal: AbortSignal.timeout(Math.max(1, deadline - Date.now())),
      });
      if (res.status === 200) {
        ready = true;
        break;
      }
      lastError = `GET /api/mode returned ${res.status}`;
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
    }
    const remainingMs = deadline - Date.now();
    if (remainingMs > 0) await Bun.sleep(Math.min(100, remainingMs));
  }

  if (!ready) {
    try {
      proc.kill();
      await proc.exited;
    } catch {
      // ignore kill error
    }
    const outLog = redactSecrets(stdoutChunks.join(""), apiKey, adminToken);
    const errLog = redactSecrets(stderrChunks.join(""), apiKey, adminToken);
    rmSync(tmpDir, { recursive: true, force: true });
    throw new Error(
      `Timed out waiting for server at ${baseUrl}/api/mode (${lastError}).\nSTDOUT:\n${outLog}\nSTDERR:\n${errLog}`,
    );
  }

  let stopped = false;
  return {
    baseUrl,
    port,
    dbPath,
    tmpDir,
    adminHeaders() {
      return { authorization: `Bearer ${adminToken}` };
    },
    async stop(): Promise<void> {
      if (stopped) return;
      stopped = true;
      try {
        proc.kill();
        await proc.exited;
      } catch {
        // already exited
      }
      try {
        rmSync(tmpDir, { recursive: true, force: true });
      } catch {
        // ignore temp cleanup errors
      }
    },
  };
}

export interface UploadReviewInput {
  fileName: string;
  bytes: Uint8Array;
  contentType?: string;
  playbookId?: string;
}

export interface UploadReviewResponse {
  status: number;
  body: Record<string, unknown>;
  reviewId: string | null;
}

export async function uploadReview(
  server: TestServerConnection,
  input: UploadReviewInput,
): Promise<UploadReviewResponse> {
  const form = new FormData();
  const mime =
    input.contentType ??
    (input.fileName.toLowerCase().endsWith(".pdf")
      ? "application/pdf"
      : "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
  const copy = new Uint8Array(input.bytes.byteLength);
  copy.set(input.bytes);
  const blob = new Blob([copy.buffer], { type: mime });
  form.append("file", blob, input.fileName);
  if (input.playbookId !== undefined) {
    form.append("playbookId", input.playbookId);
  }

  const res = await fetch(`${server.baseUrl}/api/reviews`, {
    method: "POST",
    headers: server.adminHeaders(),
    body: form,
  });

  let body: Record<string, unknown> = {};
  try {
    body = (await res.json()) as Record<string, unknown>;
  } catch {
    body = {};
  }

  const reviewId = typeof body.reviewId === "string" ? body.reviewId : null;
  return { status: res.status, body, reviewId };
}

export interface WaitForReviewOptions {
  timeoutMs?: number;
  intervalMs?: number;
}

export async function waitForReview(
  server: TestServerConnection,
  reviewId: string,
  opts: WaitForReviewOptions = {},
): Promise<ReviewRecord> {
  const timeoutMs = opts.timeoutMs ?? 25_000;
  const intervalMs = opts.intervalMs ?? 150;
  const deadline = Date.now() + timeoutMs;
  let lastSnapshot: ReviewRecord | null = null;

  while (Date.now() < deadline) {
    const signal = AbortSignal.timeout(Math.max(1, deadline - Date.now()));
    try {
      const res = await fetch(`${server.baseUrl}/api/reviews/${encodeURIComponent(reviewId)}`, {
        headers: server.adminHeaders(),
        signal,
      });
      if (res.status === 200) {
        const rec = (await res.json()) as ReviewRecord;
        lastSnapshot = rec;
        if (rec.status === "done" || rec.status === "failed") {
          return rec;
        }
      }
    } catch (err) {
      if (signal.aborted) break;
      throw err;
    }
    const remainingMs = deadline - Date.now();
    if (remainingMs > 0) await Bun.sleep(Math.min(intervalMs, remainingMs));
  }

  throw new Error(
    `Timed out after ${timeoutMs}ms waiting for review ${reviewId}. Last snapshot: ${JSON.stringify(lastSnapshot)}`,
  );
}

export interface CliResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export async function runPriorDraftCli(filePath?: string): Promise<CliResult> {
  const args = ["bun", "run", join(REPO_ROOT, "scripts/assess-prior-draft.ts")];
  if (filePath !== undefined) {
    args.push(basename(filePath));
  }

  // The CLI reads only inside its working directory, so run it where the file
  // lives, as a person would.
  const proc = Bun.spawn(args, {
    cwd: filePath !== undefined ? dirname(resolve(filePath)) : REPO_ROOT,
    stdout: "pipe",
    stderr: "pipe",
  });

  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);

  return { exitCode, stdout, stderr };
}

function parseEnvFileForKey(filePath: string, keyName: string): string | null {
  if (!existsSync(filePath)) return null;
  const content = readFileSync(filePath, "utf-8");
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const stripped = line.startsWith("export ") ? line.slice(7).trim() : line;
    const eqIdx = stripped.indexOf("=");
    if (eqIdx === -1) continue;
    const k = stripped.slice(0, eqIdx).trim();
    if (k !== keyName) continue;
    let val = stripped.slice(eqIdx + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    return val.length > 0 ? val : null;
  }
  return null;
}

/**
 * Silently loads OPENROUTER_API_KEY from process.env, falling back to `<repo>/.env`
 * or `/home/antigravity/.env`. Never prints or logs the key value.
 */
export function loadOpenRouterKeyFromEnv(): string | null {
  const fromEnv = process.env.OPENROUTER_API_KEY?.trim();
  if (fromEnv && fromEnv.length > 0) {
    return fromEnv;
  }
  const repoEnv = parseEnvFileForKey(join(REPO_ROOT, ".env"), "OPENROUTER_API_KEY");
  if (repoEnv) return repoEnv;
  return parseEnvFileForKey("/home/antigravity/.env", "OPENROUTER_API_KEY");
}

export function loadOpenRouterModelFromEnv(): string {
  const fromEnv = process.env.OPENROUTER_MODEL?.trim();
  if (fromEnv && fromEnv.length > 0) return fromEnv;
  const repoModel = parseEnvFileForKey(join(REPO_ROOT, ".env"), "OPENROUTER_MODEL");
  if (repoModel) return repoModel;
  const homeModel = parseEnvFileForKey("/home/antigravity/.env", "OPENROUTER_MODEL");
  if (homeModel) return homeModel;
  return "openrouter/free";
}

/**
 * Recursively verifies OpenAI strict JSON Schema compliance (additionalProperties: false
 * and every property listed in required).
 */
export function assertStrictJsonSchema(schema: Record<string, unknown>, path = "$"): void {
  if (schema.type === "object") {
    if (schema.additionalProperties !== false) {
      throw new Error(`Strict schema violation at ${path}: additionalProperties must be false`);
    }
    if (schema.properties && typeof schema.properties === "object") {
      const propKeys = Object.keys(schema.properties as Record<string, unknown>);
      const reqList = Array.isArray(schema.required) ? (schema.required as unknown[]) : [];
      for (const key of propKeys) {
        if (!reqList.includes(key)) {
          throw new Error(`Strict schema violation at ${path}: property "${key}" missing from required`);
        }
        const child = (schema.properties as Record<string, unknown>)[key];
        if (child && typeof child === "object") {
          assertStrictJsonSchema(child as Record<string, unknown>, `${path}.${key}`);
        }
      }
    }
  }
  if (schema.type === "array" && schema.items && typeof schema.items === "object") {
    assertStrictJsonSchema(schema.items as Record<string, unknown>, `${path}[]`);
  }
  for (const unionKey of ["anyOf", "oneOf"] as const) {
    const variants = schema[unionKey];
    if (Array.isArray(variants)) {
      variants.forEach((v, idx) => {
        if (v && typeof v === "object") {
          assertStrictJsonSchema(v as Record<string, unknown>, `${path}.${unionKey}[${idx}]`);
        }
      });
    }
  }
  if (schema.$defs && typeof schema.$defs === "object") {
    for (const [defName, defVal] of Object.entries(schema.$defs as Record<string, unknown>)) {
      if (defVal && typeof defVal === "object") {
        assertStrictJsonSchema(defVal as Record<string, unknown>, `${path}.$defs.${defName}`);
      }
    }
  }
}
