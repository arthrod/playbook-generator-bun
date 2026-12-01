import type OpenAI from "openai";
import type {
  CatalogPlaybook,
  ClassificationResult,
  DecisionCatalogSummary,
  EditOp,
  LlmProvider,
  Paragraph,
  PriorDraftAssessment,
  SkippedOp,
} from "../../shared/processing_types.ts";
import {
  createOpenRouterClient,
  getOpenRouterModel,
  OPENROUTER_FALLBACK_MODELS,
  parseJsonContent,
} from "./client.ts";
import type { OpenRouterClientOptions } from "./client.ts";
import {
  CLASSIFICATION_SCHEMA,
  EDIT_OPS_SCHEMA,
  SUMMARY_SCHEMA,
} from "./schema.ts";
import type { StrictJsonSchemaWrapper } from "./schema.ts";
import {
  buildClassificationPrompt,
  repairClassification,
} from "../review/classifier.ts";
import { buildChunkPrompt, buildSummaryPrompt } from "../review/prompt.ts";

const TRANSIENT_FALLBACK_STATUSES = new Set<number>([404, 429, 502, 503, 504]);
const VALID_EDIT_OP_TYPES = new Set<EditOp["op"]>([
  "replace",
  "insert",
  "delete",
  "comment",
]);

export class LlmApiError extends Error {
  readonly code = "LLM_API_ERROR" as const;
  readonly status?: number;

  constructor(
    message: string,
    opts?: { status?: number; cause?: unknown },
  ) {
    super(message, opts?.cause !== undefined ? { cause: opts.cause } : undefined);
    this.name = "LlmApiError";
    this.status = opts?.status;
  }
}

export class LlmParseError extends Error {
  readonly code = "LLM_PARSE_ERROR" as const;

  constructor(message: string, opts?: { cause?: unknown }) {
    super(message, opts?.cause !== undefined ? { cause: opts.cause } : undefined);
    this.name = "LlmParseError";
  }
}

export interface OpenRouterLlmProviderOptions extends OpenRouterClientOptions {
  fallbackModels?: readonly string[];
  client?: OpenAI;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function extractHttpStatus(err: unknown): number | undefined {
  if (typeof err === "object" && err !== null && "status" in err) {
    const status = (err as { status?: unknown }).status;
    if (typeof status === "number" && Number.isFinite(status)) {
      return status;
    }
  }
  return undefined;
}

function formatSafeErrorMessage(err: unknown, model: string): string {
  const status = extractHttpStatus(err);
  const rawMessage = err instanceof Error ? err.message : String(err);
  // Strip any accidental bearer/key fragments defensively
  const sanitized = rawMessage.replace(/sk-[a-zA-Z0-9_-]{8,}/g, "[REDACTED]");
  return status !== undefined
    ? `OpenRouter API error (HTTP ${status}) for model '${model}': ${sanitized}`
    : `OpenRouter API error for model '${model}': ${sanitized}`;
}

function parseEditOpsPayload(parsed: unknown): EditOp[] {
  if (!isPlainObject(parsed) || !Array.isArray(parsed.ops)) {
    throw new LlmParseError(
      "EditOpsResponse payload must be an object with an 'ops' array",
    );
  }

  const ops: EditOp[] = [];
  for (let i = 0; i < parsed.ops.length; i++) {
    const item = parsed.ops[i];
    if (!isPlainObject(item)) {
      throw new LlmParseError(`EditOp at index ${i} must be an object`);
    }

    const opKind = item.op;
    if (
      typeof opKind !== "string" ||
      !VALID_EDIT_OP_TYPES.has(opKind as EditOp["op"])
    ) {
      throw new LlmParseError(
        `EditOp at index ${i} has invalid 'op': ${String(opKind)}`,
      );
    }

    if (
      typeof item.paragraphId !== "string" ||
      typeof item.anchor !== "string" ||
      typeof item.internal_comment !== "string"
    ) {
      throw new LlmParseError(
        `EditOp at index ${i} must have string paragraphId, anchor, and internal_comment`,
      );
    }

    if (
      item.comment_in_redline !== null &&
      item.comment_in_redline !== undefined &&
      typeof item.comment_in_redline !== "string"
    ) {
      throw new LlmParseError(
        `EditOp at index ${i} must have string or null comment_in_redline`,
      );
    }

    if (item.newText !== null && item.newText !== undefined && typeof item.newText !== "string") {
      throw new LlmParseError(
        `EditOp at index ${i} must have string or null newText`,
      );
    }

    if (item.ruleId !== null && item.ruleId !== undefined && typeof item.ruleId !== "string") {
      throw new LlmParseError(
        `EditOp at index ${i} must have string or null ruleId`,
      );
    }

    const trimmedRedline =
      typeof item.comment_in_redline === "string" &&
      item.comment_in_redline.trim().length > 0
        ? item.comment_in_redline.trim()
        : null;

    const normalized: EditOp = {
      op: opKind as EditOp["op"],
      paragraphId: item.paragraphId,
      anchor: item.anchor,
      internal_comment: item.internal_comment,
      comment_in_redline: trimmedRedline,
    };

    if (typeof item.newText === "string") {
      normalized.newText = item.newText;
    }
    if (typeof item.ruleId === "string" && item.ruleId.trim().length > 0) {
      normalized.ruleId = item.ruleId.trim();
    }

    ops.push(normalized);
  }

  return ops;
}

function parseSummaryPayload(parsed: unknown): string {
  if (!isPlainObject(parsed)) {
    throw new LlmParseError("ReviewSummary payload must be an object");
  }
  const comment = parsed.general_comment;
  if (typeof comment !== "string" || comment.trim().length === 0) {
    throw new LlmParseError(
      "ReviewSummary payload must contain a non-empty string 'general_comment'",
    );
  }
  return comment.trim();
}

export class OpenRouterLlmProvider implements LlmProvider {
  private clientInstance: OpenAI | null;
  private readonly clientOptions?: OpenRouterLlmProviderOptions;
  private readonly model: string;
  private readonly fallbackModels: readonly string[];

  /**
   * Construction never needs a key: the OpenAI client is built on the first
   * request, so a server can boot keyless and accept BYOK keys later. A request
   * made with no key configured still fails fast with the configuration error.
   */
  constructor(opts?: OpenRouterLlmProviderOptions) {
    this.clientInstance = opts?.client ?? null;
    this.clientOptions = opts;
    this.model = getOpenRouterModel(opts?.model);
    this.fallbackModels = opts?.fallbackModels ?? OPENROUTER_FALLBACK_MODELS;
  }

  private get client(): OpenAI {
    this.clientInstance ??= createOpenRouterClient(this.clientOptions);
    return this.clientInstance;
  }

  private getModelChain(): string[] {
    const chain: string[] = [this.model];
    for (const fallback of this.fallbackModels) {
      if (fallback && !chain.includes(fallback)) {
        chain.push(fallback);
      }
    }
    return chain;
  }

  private async callStructured<T>(
    system: string,
    user: string,
    jsonSchema: StrictJsonSchemaWrapper,
    parseAndValidate: (parsed: unknown) => T,
  ): Promise<T> {
    const models = this.getModelChain();
    let lastError: LlmApiError | null = null;

    for (let i = 0; i < models.length; i++) {
      const activeModel = models[i];
      let rawContent: string | null | undefined;

      try {
        const completion = await this.client.chat.completions.create({
          model: activeModel,
          messages: [
            { role: "system", content: system },
            { role: "user", content: user },
          ],
          response_format: {
            type: "json_schema",
            json_schema: {
              name: jsonSchema.name,
              strict: jsonSchema.strict,
              schema: jsonSchema.schema,
            },
          },
        });
        rawContent = completion.choices?.[0]?.message?.content;
      } catch (err) {
        const status = extractHttpStatus(err);
        const apiErr = new LlmApiError(
          formatSafeErrorMessage(err, activeModel),
          { status, cause: err },
        );
        lastError = apiErr;

        const canFallback =
          status !== undefined &&
          TRANSIENT_FALLBACK_STATUSES.has(status) &&
          i < models.length - 1;
        if (canFallback) {
          continue;
        }
        throw apiErr;
      }

      // Free-tier models often return an empty, fenced-but-broken or off-schema
      // reply; those are worth one try on the next model, like a 429/503.
      const hasNextModel = i < models.length - 1;
      try {
        if (typeof rawContent !== "string" || rawContent.trim().length === 0) {
          throw new LlmApiError(
            `OpenRouter returned empty completion content for model '${activeModel}'`,
          );
        }
        let parsed: unknown;
        try {
          parsed = parseJsonContent(rawContent);
        } catch (err) {
          throw new LlmParseError(
            `Failed to parse JSON completion from model '${activeModel}'`,
            { cause: err },
          );
        }
        return parseAndValidate(parsed);
      } catch (err) {
        if (hasNextModel && (err instanceof LlmApiError || err instanceof LlmParseError)) {
          lastError = err instanceof LlmApiError ? err : new LlmApiError(err.message, { cause: err });
          continue;
        }
        throw err;
      }
    }

    throw (
      lastError ??
      new LlmApiError("OpenRouter call failed across all configured models")
    );
  }

  async classifyDocument(
    docSample: string,
    filename: string,
    catalog: DecisionCatalogSummary[],
  ): Promise<ClassificationResult> {
    const { system, user } = buildClassificationPrompt(
      docSample,
      filename,
      catalog,
    );
    const validIds = catalog.map((c) => c.id);

    return this.callStructured(system, user, CLASSIFICATION_SCHEMA, (parsed) => {
      if (!isPlainObject(parsed)) {
        throw new LlmParseError(
          "DocumentClassification payload must be a JSON object",
        );
      }
      if (
        typeof parsed.category !== "string" &&
        typeof parsed.detected_document_type !== "string"
      ) {
        throw new LlmParseError(
          "DocumentClassification payload is missing required classification fields",
        );
      }
      return repairClassification(parsed, validIds);
    });
  }

  async reviewChunk(
    paragraphs: Paragraph[],
    playbook: CatalogPlaybook,
    priorDraft: PriorDraftAssessment,
    rejectedOps?: readonly SkippedOp[],
  ): Promise<EditOp[]> {
    const { system, user } = buildChunkPrompt(
      paragraphs,
      playbook,
      priorDraft,
      rejectedOps,
    );
    return this.callStructured(
      system,
      user,
      EDIT_OPS_SCHEMA,
      parseEditOpsPayload,
    );
  }

  async summarize(
    ops: EditOp[],
    playbook: CatalogPlaybook,
    priorDraft: PriorDraftAssessment,
    classification: ClassificationResult,
  ): Promise<string> {
    const { system, user } = buildSummaryPrompt(
      ops,
      playbook,
      priorDraft,
      classification,
    );
    return this.callStructured(
      system,
      user,
      SUMMARY_SCHEMA,
      parseSummaryPayload,
    );
  }
}

export const OpenAiLlmProvider = OpenRouterLlmProvider;

export function createOpenRouterLlmProvider(
  opts?: OpenRouterLlmProviderOptions,
): OpenRouterLlmProvider {
  return new OpenRouterLlmProvider(opts);
}
