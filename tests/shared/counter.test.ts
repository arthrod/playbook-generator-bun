import { expect, test } from "bun:test";
import { mergeCounterReviews, type CounterAssessment, type CounterReviewResponse } from "../../shared/counter";

const assessment = (rule_id: string, status: CounterAssessment["status"], deviation_note: string): CounterAssessment => ({
  rule_id, topic: rule_id, status, matched_position: "", evidence_quote: "", deviation_note, escalate_when: "", risk: "yellow",
});
const review = (summary: string, assessments: CounterAssessment[]): CounterReviewResponse => ({ summary, assessments });

test("a single counter review is returned unchanged", () => {
  const only = review("one part", [assessment("liability", "met", "ok")]);
  expect(mergeCounterReviews([only])).toBe(only);
});

test("nogo outranks met for the same rule", () => {
  const merged = mergeCounterReviews([
    review("first", [assessment("liability", "met", "capped")]),
    review("second", [assessment("liability", "nogo", "unlimited")]),
  ]);
  expect(merged.assessments).toEqual([assessment("liability", "nogo", "unlimited capped")]);
});

test("a present reading outranks missing and only present notes are kept", () => {
  const merged = mergeCounterReviews([
    review("first", [assessment("law", "missing", "absent here")]),
    review("second", [assessment("law", "fallback", "venue differs")]),
  ]);
  expect(merged.assessments[0]?.status).toBe("fallback");
  expect(merged.assessments[0]?.deviation_note).toBe("venue differs");
});

test("when every part reports missing, the merged rule stays missing and joins every note", () => {
  const merged = mergeCounterReviews([
    review("first", [assessment("audit", "missing", "no audit clause")]),
    review("second", [assessment("audit", "missing", "still absent")]),
  ]);
  expect(merged.assessments[0]?.status).toBe("missing");
  expect(merged.assessments[0]?.deviation_note).toBe("no audit clause still absent");
});
