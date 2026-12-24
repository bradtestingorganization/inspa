import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// Shared by the two `packages` projects below.
const packagesTest = {
  // No background screenshot-browser check when tests start the CLI (#184).
  // No unit test writes into the real ~/.config/inspa (a fake pnpm left there once broke installs on the CI runner,
  // QA of #1659): the config folder of every test is a temporary one unless the test passes its own.
  env: { INSPA_SKIP_BROWSER_CHECK: "1", INSPA_CONFIG_DIR: join(tmpdir(), `inspa-vitest-config-${process.pid}`) },
  // Many of these tests are git-backed integration tests (real repos, worktrees, the CLI's HTTP
  // server). Alone each takes 0.5-3s, but local CI runs on a shared machine next to other agents'
  // CI/e2e runs (load ~20 on 4 cores), where they took 5-6s and failed vitest's 5s default (#286,
  // #271, #294). 30s is well above their worst case under load and still catches a real hang.
  testTimeout: 30_000,
  hookTimeout: 60_000,
  // Test packages against each other's source, so `npm test` works on a clean clone (no build).
  alias: {
    "@inspa/core": fileURLToPath(new URL("./packages/core/src/index.ts", import.meta.url)),
    "@inspa/protocol/overlay/constants": fileURLToPath(new URL("./packages/protocol/src/overlay/constants.ts", import.meta.url)),
    "@inspa/protocol": fileURLToPath(new URL("./packages/protocol/src/index.ts", import.meta.url)),
    "@inspa/agents": fileURLToPath(new URL("./packages/agents/src/index.ts", import.meta.url)),
    "@inspa/data/node": fileURLToPath(new URL("./packages/data/src/node.ts", import.meta.url)),
    "@inspa/data": fileURLToPath(new URL("./packages/data/src/index.ts", import.meta.url)),
    "@inspa/vite-plugin/transform": fileURLToPath(new URL("./packages/vite-plugin/src/transform.ts", import.meta.url)),
    "@inspa/vite-plugin/preview-env": fileURLToPath(new URL("./packages/vite-plugin/src/preview-env.ts", import.meta.url)),
    // @inspa/next still imports the overlay by this name (packages/next/src/overlay-client.ts); it is @inspa/overlay's
    // client since #140, so the alias skips the plugin's forwarding re-export.
    "@inspa/vite-plugin/overlay": fileURLToPath(new URL("./packages/overlay/src/client.ts", import.meta.url)),
  },
};
const packagesInclude = [
  "e2e/*.test.mjs",
  "scripts/*.test.mjs",
  "scripts/gate11/*.test.mjs",
  "scripts/eval/*.test.mjs",
  "packages/*/src/**/*.test.{ts,tsx}",
  "packages/*/test/**/*.test.ts",
  "apps/*/src/**/*.test.ts",
  "apps/*/test/**/*.test.ts",
];
const packagesExclude = ["**/node_modules/**", "**/dist/**", "packages/ui/**"];

// The files of the `packages` set that need a module registry of their own (see `packages-isolated` below).
// A file belongs here when it vi.mock()s a module, or when it only passes with fresh copies of the modules it
// imports. Everything else runs in `packages` with `isolate: false`.
const ISOLATED = [
  // vi.doMock of fs, with a rename that fails: left in a shared worker, other files' writes fail too.
  "packages/agents/src/atomic-write.test.ts",
  // vi.mock("./app-proxy.js").
  "packages/cli/src/designs-api.test.ts",
  // vi.mock("node:fs"): in a shared worker the session module is already loaded with the real fs, so the mock
  // silently doesn't apply.
  "packages/core/src/session/session-atomic.test.ts",
  // Expects the shared screenshot browser not to be started: in a shared worker an earlier file may have started it.
  "packages/core/src/variants-metrics.test.ts",
  // vi.mock("next/font/google").
  "packages/next/test/client.test.ts",
];

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          ...packagesTest,
          name: "packages",
          // One module registry per worker instead of one per file: `npx vitest run --project packages` went from
          // 165.6s to 112s. Safe because no file here mocks a module; the ones that do are in ISOLATED. A new file
          // that needs vi.mock, or that depends on a module being freshly loaded, goes in ISOLATED above, not here.
          // The suite must also pass with `--sequence.shuffle.files` (see the testing docs).
          isolate: false,
          // Each file starts on a clean page: no overlay left installed, no markup (#322, the setup file says why),
          // and with the same INSPA_* environment: no INSPA_AGENT from the shell or from an earlier file (#1131).
          setupFiles: ["./scripts/vitest-reset-env.mjs", "./scripts/vitest-reset-window.mjs"],
          include: packagesInclude,
          exclude: [...packagesExclude, ...ISOLATED],
        },
      },
      // The same settings with vitest's default per-file isolation, for the files listed in ISOLATED.
      // The INSPA_* environment is reset here too: isolation gives each file fresh modules, not a fresh process.env.
      {
        test: { ...packagesTest, name: "packages-isolated", setupFiles: ["./scripts/vitest-reset-env.mjs"], include: ISOLATED, exclude: packagesExclude },
      },
      // The UI renders React in jsdom, so it has its own project.
      "packages/ui/vitest.config.ts",
      // Each example app owns its test config (e.g. jsdom for React rendering). `[!.]*` skips dot-dirs:
      // e2e copies the demo app to examples/.e2e-*, and vitest globs projects with `dot: true`, so a
      // unit run started while e2e is running would otherwise fail on a duplicate "ledgerly" project (#370).
      "examples/[!.]*/vitest.config.ts",
    ],
  },
});
