// Playwright E2E config (run from product/: `npm run e2e`).
// Projects are derived from the spec files (#544): one project per `e2e/*.spec.ts`, named after the file, built by
// e2e/projects.mjs (which also holds the few per-spec overrides: dev/prod base URLs, cloud's name, full-loop video).
// Adding a spec needs no edit here; each spec's top comment says what it covers.
// dev and prod each get their own server on a free port (webServer below).
// `npm run e2e` builds the packages and the demo before Playwright starts the servers.
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";
import { defineConfig, devices } from "@playwright/test";
import { installCpuThrottle } from "./e2e/cpu-throttle.mjs";
import { oneProjectRun, playwrightProjects } from "./e2e/projects.mjs";
import { TAG, worktreeRootOf } from "./scripts/stop-servers.mjs";

// CPU throttle (#1738): with INSPA_E2E_CPU_THROTTLE=4 every page of every context runs 4x slower (CDP); unset, nothing
// changes. The config is evaluated in every worker, which is where the pages are. See e2e/cpu-throttle.mjs.
installCpuThrottle();

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

// Tag every process this run starts with its worktree (#1672): the webServers, each spec's `inspa`, its dev server
// and the browsers inherit it, so `npm run stop:servers` in this worktree stops them and leaves sibling worktrees'
// servers alone. Always this config's own worktree, even if the shell exported another one.
process.env[TAG] = worktreeRootOf(fileURLToPath(new URL(".", import.meta.url)));

// The config is re-evaluated in every worker; workers inherit the runner's env,
// so storing the ports there keeps them identical across processes.
process.env.INSPA_E2E_DEV_PORT ??= String(await freePort());
process.env.INSPA_E2E_PROD_PORT ??= String(await freePort());
const devPort = Number(process.env.INSPA_E2E_DEV_PORT);
const prodPort = Number(process.env.INSPA_E2E_PROD_PORT);

// Invoke Vite's JS entry with node directly (no npm/npx shell wrapper), so
// Playwright owns the server process and can kill it cleanly on every OS.
// Chosen once, in the runner, and pinned in the env: workers re-evaluate this config with a different
// argv, and their project list must match the runner's (#977).
process.env.INSPA_E2E_ONE_PROJECT ??= oneProjectRun(process.argv) ? "1" : "0";
const oneProject = process.env.INSPA_E2E_ONE_PROJECT === "1";

const vite = "node ../../node_modules/vite/bin/vite.js";
const demo = "./examples/ledgerly";

export default defineConfig({
  testDir: "./e2e",
  // Prints where to find `npm run stop:servers` when the run ends (#1672).
  globalTeardown: "./e2e/stop-hint.mjs",
  testMatch: "**/*.spec.ts",
  // The speed budgets get their own CI job (#4, `perf` in .github/workflows/ci.yml), alone on a runner: the e2e
  // shards set INSPA_E2E_SKIP_PERF so perf.spec.ts never measures next to other specs.
  testIgnore: process.env.INSPA_E2E_SKIP_PERF ? ["**/perf.spec.ts"] : [],
  // Screenshot baselines (#1279): Playwright's default path ends `{arg}{-projectName}{-snapshotSuffix}{ext}`, and
  // the project name depends on how the run was started (`e2e` when no `--project` is named, the spec's own name
  // under affected-only PR CI; e2e/projects.mjs), so each baseline only existed for one of the two. Same path as
  // the default minus the project name: one baseline per shot, whatever the run.
  snapshotPathTemplate: "{snapshotDir}/{testFileDir}/{testFileName}-snapshots/{arg}{-snapshotSuffix}{ext}",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  // CI also lists every test that passed only on its retry in flaky.json and the job summary (#749, e2e/flaky-reporter.mjs).
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }], ["./e2e/flaky-reporter.mjs"]] : "list",
  // Bare expects get 10s, not 5s: CI runs on a shared machine next to other agents (#298).
  expect: { timeout: 10_000 },
  // Reduced motion (#744): the editor's transitions and the overlay's outline glide are off, so specs
  // that measure an outline's box or a sheet's position never read it mid-animation.
  use: { ...devices["Desktop Chrome"], trace: "retain-on-failure", contextOptions: { reducedMotion: "reduce" } },
  // Fewer worker restarts (#977): a run that names no `--project` gets one project for most specs;
  // see `oneProjectRun` in e2e/projects.mjs.
  projects: playwrightProjects({ devPort, prodPort, oneProject }),
  webServer: [
    {
      command: `${vite} --host 127.0.0.1 --port ${devPort} --strictPort`,
      cwd: demo,
      url: `http://127.0.0.1:${devPort}/`,
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      command: `${vite} preview --host 127.0.0.1 --port ${prodPort} --strictPort`,
      cwd: demo,
      url: `http://127.0.0.1:${prodPort}/`,
      reuseExistingServer: false,
      timeout: 60_000,
    },
  ],
});
