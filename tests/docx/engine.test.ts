import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import * as jubarte from "jubarte-wasm/node";
import type { EditOp } from "../../shared/processing_types.ts";
import {
  AnchorError,
  createDocxEngine,
  JubarteDocxEngine,
} from "../../src/docx/engine.ts";

const ROOT = resolve(import.meta.dir, "../..");
const SMALL_DOCX = new Uint8Array(
  readFileSync(resolve(ROOT, "fixtures/small.docx")),
);
const COUNTERPARTY_DOCX = new Uint8Array(
  readFileSync(resolve(ROOT, "fixtures/counterparty-redlined.docx")),
);
const EXPECTED_OPS = JSON.parse(
  readFileSync(resolve(ROOT, "fixtures/expected-ops.json"), "utf8"),
) as EditOp[];

describe("JubarteDocxEngine", () => {
  const engine: JubarteDocxEngine = createDocxEngine();

  it("reads paragraphs with stable unique pN IDs, index, text, and heading sectionPath", async () => {
    const paragraphs = await engine.readParagraphs(SMALL_DOCX);
    expect(paragraphs.length).toBeGreaterThanOrEqual(10);

    const ids = new Set<string>();
    for (let i = 0; i < paragraphs.length; i += 1) {
      const p = paragraphs[i]!;
      expect(p.id).toMatch(/^p\d+$/);
      expect(ids.has(p.id)).toBe(false);
      ids.add(p.id);
      expect(p.index).toBe(i);
      expect(typeof p.text).toBe("string");
      expect(Array.isArray(p.sectionPath)).toBe(true);
    }

    const p5 = paragraphs.find((p) => p.id === "p5");
    expect(p5).toBeDefined();
    expect(p5!.text).toContain("five (5) years");
    expect(p5!.sectionPath).toEqual([
      "MUTUAL NON-DISCLOSURE AGREEMENT",
      "2. Term and Survival",
    ]);
  });

  it("applies replace, insert, delete, comment, and generalComment atomically and passes OOXML validation", async () => {
    const paragraphs = await engine.readParagraphs(SMALL_DOCX);
    const p7 = paragraphs.find((p) => p.id === "p7");
    expect(p7).toBeDefined();
    // Pick a unique phrase from p7 for a genuine delete op
    const deletePhrase = p7!.text.split(/\s+/).slice(0, 5).join(" ");

    const ops: EditOp[] = [
      ...EXPECTED_OPS,
      {
        op: "delete",
        paragraphId: "p7",
        anchor: deletePhrase,
        internal_comment: "INTERNAL_ONLY_DO_NOT_LEAK_INTO_DOCX: Test deletion of phrase.",
        comment_in_redline: null,
      },
    ];

    const generalComment =
      "Overall NDA review: adjusted survival term, added backup carve-out, and flagged Delaware governing law.";

    const snapshotBefore = new Uint8Array(SMALL_DOCX);
    const redlined = await engine.applyPlan(SMALL_DOCX, ops, {
      author: "Playbook Reviewer",
      generalComment,
    });

    // Input bytes untouched
    expect(SMALL_DOCX).toEqual(snapshotBefore);

    // Output passes OOXML validation with 0 issues
    const issues = JSON.parse(jubarte.validateDocument(redlined)) as unknown[];
    expect(issues).toEqual([]);

    const changes = await engine.listChanges(redlined);
    expect(changes.length).toBeGreaterThanOrEqual(3);
    expect(changes.some((c) => c.type === "replace")).toBe(true);
    expect(changes.some((c) => c.type === "insert")).toBe(true);
    expect(changes.some((c) => c.type === "delete")).toBe(true);

    const comments = await engine.listComments(redlined);
    // generalComment + 2 ops with non-null comment_in_redline (replace & delete have null comment_in_redline)
    expect(comments.length).toBe(3);
    expect(comments[0]?.text).toBe(generalComment);
    expect(comments[0]?.author).toBe("Playbook Reviewer");
    expect(comments[0]?.paragraphId).toBe("p0");
    // Internal attorney comments must NEVER leak into the deliverable DOCX
    expect(
      comments.some((c) => c.text.includes("INTERNAL_ONLY_DO_NOT_LEAK_INTO_DOCX")),
    ).toBe(false);
    expect(
      comments.some((c) => c.text.includes("routine automated backups")),
    ).toBe(true);
  });

  it("returns an untouched copy when ops is empty and no generalComment is provided", async () => {
    const out = await engine.applyPlan(SMALL_DOCX, [], {
      author: "Playbook Reviewer",
    });
    expect(out).not.toBe(SMALL_DOCX);
    expect(out).toEqual(SMALL_DOCX);
  });

  it("honors accept and reject revision policies with an empty plan", async () => {
    for (const [existingRevisions, expectedTerm] of [
      ["accept", "one (1) year"],
      ["reject", "five (5) years"],
    ] as const) {
      const out = await engine.applyPlan(COUNTERPARTY_DOCX, [], {
        author: "Playbook Reviewer",
        existingRevisions,
      });

      expect(await engine.listChanges(out)).toEqual([]);
      const paragraph = (await engine.readParagraphs(out)).find((p) => p.id === "p5");
      expect(paragraph?.text).toContain(expectedTerm);
    }
  });

  it("atomically rejects missing anchor (ANCHOR_NOT_FOUND) without mutating input", async () => {
    const input = new Uint8Array(SMALL_DOCX);
    const snapshot = new Uint8Array(SMALL_DOCX);
    const ops: EditOp[] = [
      EXPECTED_OPS[0]!,
      {
        op: "replace",
        paragraphId: "p5",
        anchor: "NONEXISTENT_ANCHOR_TEXT_XYZ",
        newText: "replacement",
        internal_comment: "Should fail atomically.",
        comment_in_redline: null,
      },
    ];

    let caught: unknown;
    try {
      await engine.applyPlan(input, ops, { author: "Playbook Reviewer" });
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(AnchorError);
    const anchorErr = caught as AnchorError;
    expect(anchorErr.code).toBe("ANCHOR_NOT_FOUND");
    expect(anchorErr.opIndex).toBe(1);
    expect(anchorErr.op.paragraphId).toBe("p5");
    expect(anchorErr.matchCount).toBe(0);
    expect(anchorErr.message).toContain("ANCHOR_NOT_FOUND");
    expect(anchorErr.message).toContain("p5");
    expect(input).toEqual(snapshot);
  });

  it("atomically rejects ambiguous anchor (ANCHOR_AMBIGUOUS) when anchor occurs >1 time", async () => {
    const paragraphs = await engine.readParagraphs(SMALL_DOCX);
    const target = paragraphs.find((p) => p.text.split("the").length - 1 >= 2);
    expect(target).toBeDefined();

    const ops: EditOp[] = [
      {
        op: "comment",
        paragraphId: target!.id,
        anchor: "the",
        internal_comment: "Ambiguous anchor should be rejected.",
        comment_in_redline: "Ambiguous anchor should be rejected.",
      },
    ];

    let caught: unknown;
    try {
      await engine.applyPlan(SMALL_DOCX, ops, { author: "Playbook Reviewer" });
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(AnchorError);
    const anchorErr = caught as AnchorError;
    expect(anchorErr.code).toBe("ANCHOR_AMBIGUOUS");
    expect(anchorErr.opIndex).toBe(0);
    expect(anchorErr.matchCount).toBeGreaterThan(1);
    expect(anchorErr.message).toContain("ANCHOR_AMBIGUOUS");
    expect(anchorErr.message).toContain(target!.id);
  });

  it("atomically rejects unknown paragraphId (PARAGRAPH_NOT_FOUND)", async () => {
    const ops: EditOp[] = [
      {
        op: "comment",
        paragraphId: "p9999",
        anchor: "anything",
        internal_comment: "Unknown paragraph.",
        comment_in_redline: "Unknown paragraph.",
      },
    ];

    let caught: unknown;
    try {
      await engine.applyPlan(SMALL_DOCX, ops, { author: "Playbook Reviewer" });
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(AnchorError);
    const anchorErr = caught as AnchorError;
    expect(anchorErr.code).toBe("PARAGRAPH_NOT_FOUND");
    expect(anchorErr.opIndex).toBe(0);
    expect(anchorErr.op.paragraphId).toBe("p9999");
    expect(anchorErr.message).toContain("PARAGRAPH_NOT_FOUND");
    expect(anchorErr.message).toContain("p9999");
  });

  it("rejects a comment op whose redline comment is empty, so internal notes never become an empty balloon", async () => {
    const paragraphs = await engine.readParagraphs(SMALL_DOCX);
    const target = paragraphs.find((p) => p.text.trim().split(/\s+/).length >= 3)!;
    const anchor = target.text.trim().split(/\s+/).slice(0, 3).join(" ");
    for (const comment_in_redline of [null, "   "]) {
      const ops: EditOp[] = [
        {
          op: "comment",
          paragraphId: target.id,
          anchor,
          internal_comment: "Internal only: escalate to GC.",
          comment_in_redline,
        },
      ];
      await expect(
        engine.applyPlan(SMALL_DOCX, ops, { author: "Playbook Reviewer" }),
      ).rejects.toThrow(/requires a non-empty comment_in_redline/);
    }
  });

  it("renders valid %PDF- bytes that differ between clean and redlined DOCX", async () => {
    const redlined = await engine.applyPlan(SMALL_DOCX, EXPECTED_OPS, {
      author: "Playbook Reviewer",
      generalComment: "Preview check comment.",
    });

    const cleanPdf = await engine.renderPreviewPdf(SMALL_DOCX);
    const redlinedPdf = await engine.renderPreviewPdf(redlined);

    const headerClean = new TextDecoder().decode(cleanPdf.subarray(0, 5));
    const headerRedlined = new TextDecoder().decode(redlinedPdf.subarray(0, 5));
    expect(headerClean).toBe("%PDF-");
    expect(headerRedlined).toBe("%PDF-");
    expect(cleanPdf.byteLength).toBeGreaterThan(1000);
    expect(redlinedPdf.byteLength).toBeGreaterThan(1000);
    expect(Buffer.compare(cleanPdf, redlinedPdf)).not.toBe(0);
  });

  it("preserves counterparty changes (existingRevisions: keep) while adding new redline/comment ops", async () => {
    const priorChanges = await engine.listChanges(COUNTERPARTY_DOCX);
    const priorComments = await engine.listComments(COUNTERPARTY_DOCX);
    expect(priorChanges.length).toBeGreaterThanOrEqual(2);
    expect(priorComments.length).toBeGreaterThanOrEqual(2);

    const generalComment =
      "Counterparty turn global assessment: pushing back on 1-year cap and residuals.";

    const newOps: EditOp[] = [
      {
        op: "insert",
        paragraphId: "p11",
        anchor: "ten (10) business days",
        newText: ", excluding automated disaster-recovery backups",
        internal_comment: "Clarify archival backup retention carve-out.",
        comment_in_redline: "Added standard archival backup carve-out.",
      },
      {
        op: "comment",
        paragraphId: "p5",
        anchor: "one (1) year",
        internal_comment:
          "Cannot accept 1-year cap on trade secrets; propose 3-year general / indefinite trade secret survival.",
        comment_in_redline:
          "We need 3-year general confidentiality and indefinite trade secret survival.",
      },
    ];

    const out = await engine.applyPlan(COUNTERPARTY_DOCX, newOps, {
      author: "Playbook Reviewer",
      existingRevisions: "keep",
      generalComment,
    });

    const issues = engine.validateDocument(out);
    expect(issues).toEqual([]);

    const afterChanges = await engine.listChanges(out);
    const afterComments = await engine.listComments(out);

    // All original Counterparty Counsel changes & comments preserved
    const counterpartyChanges = afterChanges.filter(
      (c) => c.author === "Counterparty Counsel",
    );
    const counterpartyComments = afterComments.filter(
      (c) => c.author === "Counterparty Counsel",
    );
    expect(counterpartyChanges.length).toBe(priorChanges.length);
    expect(counterpartyComments.length).toBe(priorComments.length);
    const contentKey = ({ author, type, text }: {
      author: string;
      type?: string;
      text: string;
    }) => JSON.stringify([author, type, text]);
    expect([
      counterpartyChanges.map(contentKey).sort(),
      counterpartyComments.map(contentKey).sort(),
    ]).toEqual([
      priorChanges.map(contentKey).sort(),
      priorComments.map(contentKey).sort(),
    ]);

    // New Playbook Reviewer changes & comments added, with generalComment first for this author
    const reviewerChanges = afterChanges.filter(
      (c) => c.author === "Playbook Reviewer",
    );
    const reviewerComments = afterComments.filter(
      (c) => c.author === "Playbook Reviewer",
    );
    expect(reviewerChanges.length).toBeGreaterThanOrEqual(1);
    expect(reviewerComments.length).toBeGreaterThanOrEqual(3);
    expect(reviewerComments[0]?.text).toBe(generalComment);
    expect(reviewerComments[0]?.paragraphId).toBe("p0");
  });

  it("converts Markdown to a valid DOCX readable by readParagraphs", async () => {
    const md = [
      "# SERVICES AGREEMENT",
      "",
      "This Services Agreement is entered into as of January 1, 2026.",
      "",
      "## 1. Scope of Services",
      "",
      "Provider shall perform the consulting services described in Statement of Work 1.",
    ].join("\n");

    const docx = await engine.markdownToDocx(md);
    expect(docx.byteLength).toBeGreaterThan(0);
    expect(engine.validateDocument(docx)).toEqual([]);

    const paragraphs = await engine.readParagraphs(docx);
    expect(paragraphs.length).toBeGreaterThanOrEqual(4);
    const allText = paragraphs.map((p) => p.text).join("\n");
    expect(allText).toContain("SERVICES AGREEMENT");
    expect(allText).toContain("Scope of Services");
    expect(allText).toContain("Statement of Work 1");
  });
});
