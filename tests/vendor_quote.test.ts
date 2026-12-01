import { expect, test } from "bun:test";
import { quotesCompleteSentence, vendorClause } from "../shared/vendor_review";

test("a verbatim fragment cannot earn a complete-sentence match", () => {
  expect(quotesCompleteSentence(vendorClause, "Fund gives separate written consent.")).toBe(false);
  expect(quotesCompleteSentence(vendorClause, "Vendor may not use Fund records to train models unless Fund gives separate written consent.")).toBe(true);
});
