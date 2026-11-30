import { Database } from "bun:sqlite";
import type { CatalogPlaybook } from "../shared/processing_types.ts";
import { getCatalogPlaybooks } from "../playbooks/catalog.ts";
import { getDefaultDbPath, openProcessingDb } from "../src/db/repo/db.ts";
import { PlaybooksRepo } from "../src/db/repo/playbooks.ts";

export interface SeedPlaybooksResult {
  seeded: number;
  total: number;
  dbPath: string;
}

function buildSyntheticPlaybooks(
  specificTemplates: readonly CatalogPlaybook[],
  count: number,
): CatalogPlaybook[] {
  if (count <= 0) return [];
  const padWidth = Math.max(4, String(count).length);
  const out: CatalogPlaybook[] = new Array(count);

  for (let i = 0; i < count; i++) {
    const idx = i + 1;
    const base = specificTemplates[i % specificTemplates.length];
    const id = `pb-synthetic-${String(idx).padStart(padWidth, "0")}`;
    const suffix = `(Variant #${idx})`;
    out[i] = {
      id,
      title: `${base.title} ${suffix}`,
      description: `${base.description} [Synthetic variant #${idx} for scale testing.]`,
      isUniversal: false,
      version: 1,
      record: {
        ...base.record,
        name: `${base.record.name} ${suffix}`,
      },
    };
  }
  return out;
}

/**
 * Idempotently seeds `processing_playbooks` with the 10+1 ACC catalog playbooks
 * (default) or up to `targetCount` playbooks (catalog + deterministic synthetic
 * variants cloned round-robin from the 10 domain-specific catalog templates).
 */
export function seedPlaybooks(
  dbOrPath?: string | Database,
  targetCount?: number,
): SeedPlaybooksResult {
  if (
    targetCount !== undefined &&
    (!Number.isInteger(targetCount) || targetCount < 1)
  ) {
    throw new Error(
      `targetCount must be a positive integer, got: ${String(targetCount)}`,
    );
  }

  const ownsDb = !(dbOrPath instanceof Database);
  const dbPath =
    dbOrPath instanceof Database
      ? dbOrPath.filename || ":memory:"
      : (dbOrPath ?? getDefaultDbPath());
  const db = openProcessingDb(dbOrPath);

  try {
    const repo = new PlaybooksRepo(db);
    const catalog = getCatalogPlaybooks();

    let batch: CatalogPlaybook[];
    if (targetCount === undefined) {
      batch = catalog;
    } else if (targetCount <= catalog.length) {
      batch = catalog.slice(0, targetCount);
    } else {
      const specificTemplates = catalog.filter((pb) => !pb.isUniversal);
      const syntheticCount = targetCount - catalog.length;
      batch = [
        ...catalog,
        ...buildSyntheticPlaybooks(specificTemplates, syntheticCount),
      ];
    }

    const seeded = repo.upsertMany(batch);
    const total = repo.count();
    return { seeded, total, dbPath };
  } finally {
    if (ownsDb) {
      db.close();
    }
  }
}

if (import.meta.main) {
  const rawArg = process.argv[2];
  let parsedCount: number | undefined;

  if (rawArg !== undefined) {
    if (!/^\d+$/.test(rawArg)) {
      console.error(
        `Invalid target count "${rawArg}": expected a positive integer (e.g. 5000).`,
      );
      process.exit(1);
    }
    parsedCount = Number.parseInt(rawArg, 10);
    if (!Number.isSafeInteger(parsedCount) || parsedCount < 1) {
      console.error(
        `Invalid target count "${rawArg}": expected a positive integer >= 1.`,
      );
      process.exit(1);
    }
  }

  const result = seedPlaybooks(undefined, parsedCount);
  console.log(
    `Seeded ${result.seeded} playbooks (total in DB: ${result.total}) at ${result.dbPath}`,
  );
}
