import type { Database } from "bun:sqlite";
import type { ReviewRecord } from "../../../shared/processing_types.ts";
import { getDefaultDbPath, initProcessingSchema, openProcessingDb } from "./db.ts";
import { PlaybooksRepo } from "./playbooks.ts";
import {
  ReviewsRepo,
  type CreateReviewInput,
  type ListReviewsOptions,
  type MarkReviewDoneInput,
  type UpdateReviewPatch,
} from "./reviews.ts";
import {
  JobsRepo,
  type ClaimNextOptions,
  type JobRecord,
  type JobStatus,
  type ListJobsOptions,
} from "./jobs.ts";
import { BlobsRepo, type BlobRole } from "./blobs.ts";

export {
  getDefaultDbPath,
  initProcessingSchema,
  openProcessingDb,
  PlaybooksRepo,
  ReviewsRepo,
  JobsRepo,
  BlobsRepo,
};

export type {
  CreateReviewInput,
  ListReviewsOptions,
  MarkReviewDoneInput,
  UpdateReviewPatch,
  ClaimNextOptions,
  JobRecord,
  JobStatus,
  ListJobsOptions,
  BlobRole,
};

export interface ProcessingRepos {
  db: Database;
  playbooks: PlaybooksRepo;
  reviews: ReviewsRepo;
  jobs: JobsRepo;
  blobs: BlobsRepo;
  /** Runs a synchronous callback in a transaction. Await asynchronous work before calling. */
  transaction<T>(fn: () => T): T;
  /** Creates the review, its input blob, its queued job, and any ownership in one transaction. */
  createReviewWithJob(
    input: CreateReviewInput,
    inputBytes: Uint8Array,
    jobId?: string,
    ownerHash?: string,
  ): { review: ReviewRecord; job: JobRecord };
  /** Closes the shared database, including a Database supplied by the caller. */
  close(): void;
}

/** Initializes the processing schema and creates repositories on one shared connection. */
export function createRepos(dbOrPath?: string | Database): ProcessingRepos {
  const db = openProcessingDb(dbOrPath);
  const playbooks = new PlaybooksRepo(db);
  const reviews = new ReviewsRepo(db);
  const jobs = new JobsRepo(db);
  const blobs = new BlobsRepo(db);

  const transaction = <T>(fn: () => T): T => {
    const tx = db.transaction(fn);
    return tx();
  };

  const createReviewWithJob = (
    input: CreateReviewInput,
    inputBytes: Uint8Array,
    jobId?: string,
    ownerHash?: string,
  ): { review: ReviewRecord; job: JobRecord } => {
    return transaction(() => {
      const review = reviews.create(input);
      blobs.put(review.id, "input", inputBytes);
      const job = jobs.enqueue(review.id, jobId);
      if (ownerHash !== undefined) reviews.setOwner(review.id, ownerHash);
      return { review, job };
    });
  };

  const close = (): void => {
    db.close();
  };

  return {
    db,
    playbooks,
    reviews,
    jobs,
    blobs,
    transaction,
    createReviewWithJob,
    close,
  };
}
