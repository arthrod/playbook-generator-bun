import { describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRepos } from "../../src/db/repo/index.ts";
import { JobWorker } from "../../src/jobs/worker.ts";

describe("JobWorker & JobsRepo leasing", () => {
  it("executes a queued job and marks it done with attempts=1 and lease_until=null", async () => {
    const repos = createRepos(":memory:");
    try {
      const { review, job } = repos.createReviewWithJob(
        { file_name: "nda.docx", kind: "docx" },
        new Uint8Array([1, 2, 3]),
      );

      const seen: string[] = [];
      const worker = new JobWorker({
        jobs: repos.jobs,
        reviews: repos.reviews,
        handler: async (reviewId) => {
          seen.push(reviewId);
        },
        leaseMs: 5_000,
      });

      const completed = await worker.runOnce();
      expect(completed).not.toBeNull();
      expect(completed?.id).toBe(job.id);
      expect(completed?.status).toBe("done");
      expect(completed?.attempts).toBe(1);
      expect(completed?.lease_until).toBeNull();
      expect(completed?.error).toBeNull();
      expect(seen).toEqual([review.id]);

      // Nothing left to claim
      expect(await worker.runOnce()).toBeNull();
    } finally {
      repos.close();
    }
  });

  it("retries up to maxAttempts=3, stores error, and marks job + review failed after 3rd attempt", async () => {
    const repos = createRepos(":memory:");
    try {
      const { review, job } = repos.createReviewWithJob(
        { file_name: "failing.docx", kind: "docx" },
        new Uint8Array([9, 8, 7]),
      );

      let calls = 0;
      const worker = new JobWorker({
        jobs: repos.jobs,
        reviews: repos.reviews,
        maxAttempts: 3,
        leaseMs: 5_000,
        handler: async () => {
          calls++;
          throw new Error("permanent failure");
        },
      });

      // Attempt 1 -> re-queued
      const r1 = await worker.runOnce();
      expect(r1?.status).toBe("queued");
      expect(r1?.attempts).toBe(1);
      expect(r1?.error).toBe("permanent failure");
      expect(r1?.lease_until).toBeNull();
      expect(repos.reviews.getById(review.id)?.status).toBe("queued");

      // Attempt 2 -> re-queued
      const r2 = await worker.runOnce();
      expect(r2?.status).toBe("queued");
      expect(r2?.attempts).toBe(2);
      expect(r2?.error).toBe("permanent failure");
      expect(r2?.lease_until).toBeNull();

      // Attempt 3 -> permanently failed, review marked failed
      const r3 = await worker.runOnce();
      expect(r3?.status).toBe("failed");
      expect(r3?.attempts).toBe(3);
      expect(r3?.error).toBe("permanent failure");
      expect(r3?.lease_until).toBeNull();

      const failedReview = repos.reviews.getById(review.id);
      expect(failedReview?.status).toBe("failed");
      expect(failedReview?.outcome).toBe("failed");
      expect(failedReview?.error).toBe("permanent failure");

      // Attempt 4 -> never claimed again
      const r4 = await worker.runOnce();
      expect(r4).toBeNull();
      expect(calls).toBe(3);
      expect(repos.jobs.getById(job.id)?.status).toBe("failed");
    } finally {
      repos.close();
    }
  });

  it("succeeds on retry after a transient failure", async () => {
    const repos = createRepos(":memory:");
    try {
      const { job } = repos.createReviewWithJob(
        { file_name: "flaky.docx", kind: "docx" },
        new Uint8Array([4, 5, 6]),
      );

      let attemptCount = 0;
      const worker = new JobWorker({
        jobs: repos.jobs,
        reviews: repos.reviews,
        handler: async () => {
          attemptCount++;
          if (attemptCount === 1) {
            throw new Error("transient network blip");
          }
        },
      });

      const first = await worker.runOnce();
      expect(first?.status).toBe("queued");
      expect(first?.attempts).toBe(1);
      expect(first?.error).toBe("transient network blip");

      const second = await worker.runOnce();
      expect(second?.id).toBe(job.id);
      expect(second?.status).toBe("done");
      expect(second?.attempts).toBe(2);
      expect(second?.error).toBeNull();
      expect(second?.lease_until).toBeNull();
    } finally {
      repos.close();
    }
  });

  it("reclaims stale leases and fails both the job and review when attempts are exhausted", async () => {
    const repos = createRepos(":memory:");
    try {
      const { job } = repos.createReviewWithJob(
        { file_name: "stale.docx", kind: "docx" },
        new Uint8Array([1, 1, 1]),
      );

      // Simulate worker 1 claiming at t=1000 with leaseMs=50 (lease_until=1050) and crashing.
      const claimed1 = repos.jobs.claimNext(50, { now: 1000, maxAttempts: 3 });
      expect(claimed1?.id).toBe(job.id);
      expect(claimed1?.status).toBe("running");
      expect(claimed1?.attempts).toBe(1);
      expect(claimed1?.lease_until).toBe(1050);

      // Before expiry (t=1020): worker 2 cannot claim it.
      let nowMs = 1020;
      let handlerCalls = 0;
      const worker2 = new JobWorker({
        jobs: repos.jobs,
        reviews: repos.reviews,
        leaseMs: 50,
        maxAttempts: 3,
        now: () => nowMs,
        handler: async () => {
          handlerCalls++;
        },
      });

      expect(await worker2.runOnce()).toBeNull();
      expect(handlerCalls).toBe(0);

      // After expiry (t=1060): worker 2 reclaims and completes it.
      nowMs = 1060;
      const reclaimed = await worker2.runOnce();
      expect(reclaimed?.id).toBe(job.id);
      expect(reclaimed?.status).toBe("done");
      expect(reclaimed?.attempts).toBe(2);
      expect(handlerCalls).toBe(1);

      // Now test a stale lease that already hit maxAttempts=3
      const { job: job2, review: review2 } = repos.createReviewWithJob(
        { file_name: "exhausted-stale.docx", kind: "docx" },
        new Uint8Array([2, 2, 2]),
      );
      repos.jobs.claimNext(50, { now: 2000, maxAttempts: 3 }); // attempts=1
      repos.jobs.claimNext(50, { now: 2100, maxAttempts: 3 }); // attempts=2
      const thirdClaim = repos.jobs.claimNext(50, { now: 2200, maxAttempts: 3 }); // attempts=3
      expect(thirdClaim?.attempts).toBe(3);
      repos.reviews.markRunning(review2.id);

      // Crash again -> at t=2300 claimNext must mark it failed and NOT run a 4th time
      nowMs = 2300;
      expect(await worker2.runOnce()).toBeNull();
      expect(handlerCalls).toBe(1);
      const finalJob2 = repos.jobs.getById(job2.id);
      expect(finalJob2?.status).toBe("failed");
      expect(finalJob2?.attempts).toBe(3);
      expect(finalJob2?.lease_until).toBeNull();
      expect(repos.reviews.getById(review2.id)).toMatchObject({
        status: "failed",
        outcome: "failed",
        error: "Lease expired after max attempts",
      });
    } finally {
      repos.close();
    }
  });

  it("renews the lease while a handler outlives leaseMs, so no other worker reclaims it", async () => {
    const repos = createRepos(":memory:");
    try {
      const { job } = repos.createReviewWithJob(
        { file_name: "slow.docx", kind: "docx" },
        new Uint8Array([1]),
      );
      let release: () => void = () => {};
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const slow = new JobWorker({
        jobs: repos.jobs,
        reviews: repos.reviews,
        handler: () => gate,
        leaseMs: 60,
      });
      const running = slow.runOnce();

      // Wait three lease lengths: without renewal the claim would be stale.
      await Bun.sleep(180);
      expect(repos.jobs.claimNext(60, { maxAttempts: 3 })).toBeNull();

      release();
      const done = await running;
      expect(done?.id).toBe(job.id);
      expect(done?.status).toBe("done");
      expect(done?.attempts).toBe(1);
    } finally {
      repos.close();
    }
  });

  it("does not renew a lease that a newer attempt now holds", () => {
    const repos = createRepos(":memory:");
    try {
      repos.createReviewWithJob({ file_name: "a.docx", kind: "docx" }, new Uint8Array([1]));
      const first = repos.jobs.claimNext(10, { now: 1000, maxAttempts: 3 });
      const second = repos.jobs.claimNext(10, { now: 2000, maxAttempts: 3 });
      expect(first?.attempts).toBe(1);
      expect(second?.attempts).toBe(2);
      if (!first || !second) throw new Error("expected two claims");
      expect(repos.jobs.extendLease(first.id, 5_000, 2001, first.attempts)).toBe(false);
      expect(repos.jobs.extendLease(second.id, 5_000, 2001, second.attempts)).toBe(true);
    } finally {
      repos.close();
    }
  });

  it("extends an active lease via extendLease", () => {
    const repos = createRepos(":memory:");
    try {
      const { job } = repos.createReviewWithJob(
        { file_name: "extend.docx", kind: "docx" },
        new Uint8Array([3, 3, 3]),
      );

      expect(repos.jobs.extendLease(job.id, 1000, 1000)).toBe(false);
      repos.jobs.claimNext(50, { now: 1000 });
      expect(repos.jobs.extendLease(job.id, 500, 1020)).toBe(true);
      expect(repos.jobs.getById(job.id)?.lease_until).toBe(1520);
    } finally {
      repos.close();
    }
  });

  it("ignores completion from an attempt that another worker has reclaimed", async () => {
    const repos = createRepos(":memory:");
    try {
      const { job } = repos.createReviewWithJob(
        { file_name: "stale-success.docx", kind: "docx" },
        new Uint8Array([1]),
      );
      const worker = new JobWorker({
        jobs: repos.jobs,
        leaseMs: 50,
        now: () => 1000,
        handler: async () => {
          expect(repos.jobs.claimNext(50, { now: 1050 })?.attempts).toBe(2);
        },
      });

      expect(await worker.runOnce()).toBeNull();
      expect(repos.jobs.getById(job.id)).toMatchObject({
        status: "running",
        attempts: 2,
        lease_until: 1100,
      });
    } finally {
      repos.close();
    }
  });

  it("ignores failure from a stale attempt after the newer attempt completes", async () => {
    const repos = createRepos(":memory:");
    try {
      const { job, review } = repos.createReviewWithJob(
        { file_name: "stale-failure.docx", kind: "docx" },
        new Uint8Array([1]),
      );
      const newer = new JobWorker({
        jobs: repos.jobs,
        leaseMs: 50,
        now: () => 1050,
        handler: async (reviewId) => {
          repos.reviews.markDone(reviewId, { outcome: "redlined" });
        },
      });
      const stale = new JobWorker({
        jobs: repos.jobs,
        reviews: repos.reviews,
        leaseMs: 50,
        maxAttempts: 2,
        now: () => 1000,
        handler: async () => {
          await newer.runOnce();
          throw new Error("stale attempt");
        },
      });

      expect(await stale.runOnce()).toBeNull();
      expect(repos.jobs.getById(job.id)).toMatchObject({
        status: "done",
        attempts: 2,
        error: null,
      });
      expect(repos.reviews.getById(review.id)).toMatchObject({
        status: "done",
        outcome: "redlined",
        error: null,
      });
    } finally {
      repos.close();
    }
  });

  it("only restarts polling after the active loop drains", async () => {
    const repos = createRepos(":memory:");
    try {
      const input = new Uint8Array([1]);
      const { job: first } = repos.createReviewWithJob(
        { file_name: "first.docx", kind: "docx" },
        input,
      );
      const { job: second } = repos.createReviewWithJob(
        { file_name: "second.docx", kind: "docx" },
        input,
      );
      const started = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const handledSecond = Promise.withResolvers<void>();
      const worker = new JobWorker({
        jobs: repos.jobs,
        handler: async (_reviewId, job) => {
          if (job.id === first.id) {
            started.resolve();
            await release.promise;
          } else {
            handledSecond.resolve();
          }
        },
      });

      worker.start();
      await started.promise;
      const draining = worker.stop();
      try {
        worker.start();
        expect(repos.jobs.getById(second.id)?.status).toBe("queued");
        expect(worker.isRunning()).toBe(false);
      } finally {
        release.resolve();
        await Promise.all([draining, worker.stop()]);
      }

      worker.start();
      await handledSecond.promise;
      await worker.stop();
      expect(repos.jobs.getById(second.id)?.status).toBe("done");
    } finally {
      repos.close();
    }
  });

  it("makes concurrent stop callers wait for the active job", async () => {
    const repos = createRepos(":memory:");
    try {
      const { job } = repos.createReviewWithJob(
        { file_name: "draining.docx", kind: "docx" },
        new Uint8Array([1]),
      );
      const started = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const worker = new JobWorker({
        jobs: repos.jobs,
        handler: async () => {
          started.resolve();
          await release.promise;
        },
      });

      worker.start();
      await started.promise;
      const firstStop = worker.stop();
      let secondStopResolved = false;
      const secondStop = worker.stop().then(() => {
        secondStopResolved = true;
      });

      try {
        await Promise.resolve();
        expect(secondStopResolved).toBe(false);
      } finally {
        release.resolve();
        await Promise.all([firstStop, secondStop]);
      }
      expect(repos.jobs.getById(job.id)?.status).toBe("done");
    } finally {
      repos.close();
    }
  });

  it("never double-executes jobs across two concurrent workers on separate DB connections", async () => {
    const dir = mkdtempSync(join(tmpdir(), "playbook-lease-test-"));
    const dbPath = join(dir, "concurrent.sqlite");
    const repos1 = createRepos(dbPath);
    const repos2 = createRepos(dbPath);

    try {
      const jobCount = 10;
      const reviewIds: string[] = [];
      for (let i = 0; i < jobCount; i++) {
        const { review } = repos1.createReviewWithJob(
          { file_name: `doc-${i}.docx`, kind: "docx" },
          new Uint8Array([i, i + 1]),
        );
        reviewIds.push(review.id);
      }

      const inFlightPerReview = new Map<string, number>();
      let maxInFlightPerReview = 0;
      const executedReviewIds: string[] = [];

      const makeHandler = () => async (reviewId: string) => {
        const cur = (inFlightPerReview.get(reviewId) ?? 0) + 1;
        inFlightPerReview.set(reviewId, cur);
        if (cur > maxInFlightPerReview) maxInFlightPerReview = cur;
        executedReviewIds.push(reviewId);
        await new Promise((resolve) => setTimeout(resolve, 10));
        inFlightPerReview.set(reviewId, (inFlightPerReview.get(reviewId) ?? 1) - 1);
      };

      const w1 = new JobWorker({
        jobs: repos1.jobs,
        reviews: repos1.reviews,
        handler: makeHandler(),
        pollIntervalMs: 5,
        leaseMs: 10_000,
      });
      const w2 = new JobWorker({
        jobs: repos2.jobs,
        reviews: repos2.reviews,
        handler: makeHandler(),
        pollIntervalMs: 5,
        leaseMs: 10_000,
      });

      w1.start();
      w2.start();
      expect(w1.isRunning()).toBe(true);
      expect(w2.isRunning()).toBe(true);

      const deadline = Date.now() + 5_000;
      while (Date.now() < deadline) {
        const done = repos1.jobs.list({ status: "done" });
        if (done.length === jobCount) break;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }

      await Promise.all([w1.stop(), w2.stop()]);
      expect(w1.isRunning()).toBe(false);
      expect(w2.isRunning()).toBe(false);

      expect(maxInFlightPerReview).toBe(1);
      expect(executedReviewIds.length).toBe(jobCount);
      expect(new Set(executedReviewIds).size).toBe(jobCount);
      expect(new Set(executedReviewIds)).toEqual(new Set(reviewIds));

      const allJobs = repos1.jobs.list();
      expect(allJobs.length).toBe(jobCount);
      for (const j of allJobs) {
        expect(j.status).toBe("done");
        expect(j.attempts).toBe(1);
      }
    } finally {
      repos1.close();
      repos2.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
