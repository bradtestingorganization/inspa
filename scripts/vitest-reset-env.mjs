// A setup file of the `packages` and `packages-isolated` vitest projects (vitest.config.ts): each test file starts
// with the same INSPA_* environment, whatever the shell exported and whatever an earlier file in the worker set (#1131).
// - `packages` runs with `isolate: false`, so the files in one worker share one process.env. Several CLI tests set
//   `process.env.INSPA_AGENT = "fake"` in a beforeAll and never put it back, so a later file in the same worker saw
//   the fake agent where it expected the default (core's agent.test.ts "defaults to claude"), depending on how files
//   were spread over workers.
// - INSPA_AGENT from the shell is dropped: agents run `INSPA_AGENT=fake` for e2e (CLAUDE.md), and a unit run from that
//   shell must behave as CI's `unit` job, which doesn't set it. A test that needs an agent sets it itself.
// Only INSPA_* keys are reset; vitest's own variables (VITEST_*, NODE_ENV, ...) are left alone. The config's `env`
// (INSPA_CONFIG_DIR, INSPA_SKIP_BROWSER_CHECK) is already in process.env when this first runs, so it is kept.
// This runs at import, before the test file is imported, so a file's top-level reads see the clean values.

const KEY = "__inspaVitestEnvBaseline";
const g = /** @type {Record<string, unknown>} */ (/** @type {unknown} */ (globalThis));

/** @returns {Record<string, string>} */
function snapshot() {
  /** @type {Record<string, string>} */
  const base = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (k.startsWith("INSPA_") && k !== "INSPA_AGENT" && v !== undefined) base[k] = v;
  }
  return base;
}

const baseline = /** @type {Record<string, string>} */ ((g[KEY] ??= snapshot()));

for (const k of Object.keys(process.env)) {
  if (k.startsWith("INSPA_") && !(k in baseline)) delete process.env[k];
}
for (const [k, v] of Object.entries(baseline)) process.env[k] = v;
