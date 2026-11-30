import { Database } from "bun:sqlite";
import { expect, it } from "bun:test";
import { seedPlaybooks } from "../../scripts/seed-playbooks.ts";

it("reuses synthetic playbook IDs when the target crosses four digits", () => {
  using db = new Database(":memory:");

  expect(seedPlaybooks(db, 5000).total).toBe(5000);
  expect(seedPlaybooks(db, 10011).total).toBe(10011);
});
