// THROWAWAY (#749 acceptance demo): fails on its first attempt and passes on its retry, so CI marks it flaky and
// e2e/flaky-reporter.mjs lists it. Lives only on a draft PR that is closed unmerged; never land this file.
import { test, expect } from "@playwright/test";

test("flake ledger demo: fails on attempt 0, passes on the retry", async () => {
  expect(test.info().retry, "first attempt fails on purpose (#749 demo)").toBeGreaterThan(0);
});
