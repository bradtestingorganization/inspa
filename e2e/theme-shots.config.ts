// Playwright config for `npm run theme:shots` (#782) only: one runner, one test file
// (e2e/theme-shots.shots.ts, which `npm run e2e`'s `*.spec.ts` match never picks up).
// Its output dir sits under test-results/theme-shots/ so Playwright's clean-up at start
// never touches the PNGs of the other label.
import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "./",
  testMatch: "theme-shots.shots.ts",
  outputDir: "../test-results/theme-shots/.playwright",
  workers: 1,
  retries: 0,
  reporter: "list",
  expect: { timeout: 15_000 },
  use: {
    ...devices["Desktop Chrome"],
    viewport: { width: 1440, height: 900 },
    trace: "retain-on-failure",
    // A control that moved fails its stop in 30s instead of hanging the whole run.
    actionTimeout: 30_000,
    // Same as the e2e config: no transitions caught mid-way in a shot.
    contextOptions: { reducedMotion: "reduce" },
  },
});
