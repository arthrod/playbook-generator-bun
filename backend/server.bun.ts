import appFetch, { getDefaultProcessingRepos } from "./index.http.tsx";
import type { LlmProvider } from "../shared/processing_types.ts";
import { createDocxEngine } from "../src/docx/engine.ts";
import { createPdfIngest } from "../src/pdf/ingest.ts";
import { FakeLlmProvider } from "../src/llm/fake.ts";
import { createOpenRouterLlmProvider } from "../src/llm/openai.ts";
import { JobWorker } from "../src/jobs/worker.ts";
import { createReviewPipeline } from "../src/pipeline/review-pipeline.ts";

const port = Number(process.env.PORT || 3000);
const llmMode = (process.env.LLM || "openrouter").trim().toLowerCase();

function createConfiguredLlmProvider(): LlmProvider {
  if (llmMode === "fake") {
    return new FakeLlmProvider();
  }
  return createOpenRouterLlmProvider();
}

const repos = getDefaultProcessingRepos();
const docxEngine = createDocxEngine();
const pdfIngest = createPdfIngest(docxEngine);
const llm = createConfiguredLlmProvider();

const processReview = createReviewPipeline({
  repos,
  llm,
  docxEngine,
  pdfIngest,
  maxConcurrency: 4,
});

const worker = new JobWorker({
  jobs: repos.jobs,
  reviews: repos.reviews,
  handler: (reviewId) => processReview(reviewId),
  pollIntervalMs: Number(process.env.WORKER_POLL_MS || 150),
  leaseMs: Number(process.env.WORKER_LEASE_MS || 60_000),
  maxAttempts: Number(process.env.WORKER_MAX_ATTEMPTS || 3),
  onError: (err, job) => {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(
      `[worker] job ${job?.id ?? "unknown"} (review=${job?.review_id ?? "unknown"}) failed: ${msg}`,
    );
  },
});

worker.start();

const server = Bun.serve({
  port,
  fetch: appFetch,
});

console.log(
  `playbook-generator listening on http://localhost:${server.port} (LLM=${llmMode})`,
);

let shuttingDown = false;
async function shutdown(): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  try {
    server.stop(true);
  } catch {
    // ignore
  }
  await worker.stop();
  try {
    repos.close();
  } catch {
    // ignore
  }
  process.exit(0);
}

process.on("SIGINT", () => {
  void shutdown();
});
process.on("SIGTERM", () => {
  void shutdown();
});
