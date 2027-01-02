import { afterEach, beforeEach } from "bun:test";
import { resetLimitersForTests } from "./ratelimit";

// Keep the production rate limits intact, but give every test a fresh quota.
beforeEach(() => { resetLimitersForTests(); });
afterEach(() => { resetLimitersForTests(); });
