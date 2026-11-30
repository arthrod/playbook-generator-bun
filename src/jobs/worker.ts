import type { JobRecord, JobsRepo } from "../db/repo/jobs.ts";
import type { ReviewsRepo } from "../db/repo/reviews.ts";

export type JobHandler = (reviewId: string, job: JobRecord) => Promise<void>;

export interface JobWorkerOptions {
  jobs: JobsRepo;
  reviews?: ReviewsRepo;
  handler: JobHandler;
  pollIntervalMs?: number;
  leaseMs?: number;
  maxAttempts?: number;
  now?: () => number;
  onError?: (err: unknown, job: JobRecord | null) => void;
}

export class JobWorker {
  private readonly jobs: JobsRepo;
  private readonly reviews?: ReviewsRepo;
  private readonly handler: JobHandler;
  private readonly pollIntervalMs: number;
  private readonly leaseMs: number;
  private readonly maxAttempts: number;
  private readonly now: () => number;
  private readonly onError?: (err: unknown, job: JobRecord | null) => void;

  private running = false;
  private loopPromise: Promise<void> | null = null;
  private sleepTimer: ReturnType<typeof setTimeout> | null = null;
  private sleepResolve: (() => void) | null = null;

  constructor(options: JobWorkerOptions) {
    this.jobs = options.jobs;
    this.reviews = options.reviews;
    this.handler = options.handler;
    this.pollIntervalMs = options.pollIntervalMs ?? 250;
    this.leaseMs = options.leaseMs ?? 60_000;
    this.maxAttempts = options.maxAttempts ?? 3;
    this.now = options.now ?? (() => Date.now());
    this.onError = options.onError;
  }

  isRunning(): boolean {
    return this.running;
  }

  /**
   * Claims and executes at most one eligible job.
   * Returns the updated `JobRecord` or `null` if no job was eligible.
   */
  async runOnce(): Promise<JobRecord | null> {
    const job = this.jobs.claimNext(this.leaseMs, {
      now: this.now(),
      maxAttempts: this.maxAttempts,
    });
    if (!job) return null;

    try {
      await this.handler(job.review_id, job);
      const done = this.jobs.markDone(job.id);
      return done ?? { ...job, status: "done", lease_until: null, error: null };
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      const updated =
        this.jobs.markFailedOrRetry(job.id, message, this.maxAttempts) ?? {
          ...job,
          status: job.attempts >= this.maxAttempts ? "failed" : "queued",
          lease_until: null,
          error: message,
        };

      if (updated.status === "failed" && this.reviews) {
        this.reviews.markFailed(job.review_id, message);
      }

      this.onError?.(err, updated);
      return updated;
    }
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.loopPromise = this.loop();
  }

  async stop(): Promise<void> {
    if (!this.running && !this.loopPromise) return;
    this.running = false;
    this.wakeSleep();
    const active = this.loopPromise;
    this.loopPromise = null;
    if (active) {
      await active;
    }
  }

  private async loop(): Promise<void> {
    while (this.running) {
      let processed: JobRecord | null = null;
      try {
        processed = await this.runOnce();
      } catch (err: unknown) {
        this.onError?.(err, null);
      }
      if (!this.running) break;
      if (processed === null) {
        await this.sleep(this.pollIntervalMs);
      }
    }
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      if (!this.running) {
        resolve();
        return;
      }
      this.sleepResolve = resolve;
      this.sleepTimer = setTimeout(() => {
        this.sleepTimer = null;
        this.sleepResolve = null;
        resolve();
      }, ms);
    });
  }

  private wakeSleep(): void {
    if (this.sleepTimer !== null) {
      clearTimeout(this.sleepTimer);
      this.sleepTimer = null;
    }
    if (this.sleepResolve !== null) {
      const resolve = this.sleepResolve;
      this.sleepResolve = null;
      resolve();
    }
  }
}
