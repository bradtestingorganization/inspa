// Playwright projects, derived from the spec files (#544): one project per `e2e/*.spec.ts`, named after the
// file (`box-model.spec.ts` -> `box-model`). Adding a spec needs no edit to playwright.config.ts, and each spec's
// top comment says what it covers. Only specs that need something special are listed in OVERRIDES below.
// Both playwright.config.ts and e2e/affected.mjs read the project list from here (one place that knows it).
import { readdirSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

const e2eDir = dirname(fileURLToPath(import.meta.url));

/**
 * Per-spec options, keyed by spec name (the file name without `.spec.ts`).
 *   name  project name when it isn't the spec's name
 *   use   extra Playwright `use` options; a function gets { devPort, prodPort, env }
 */
export const OVERRIDES = {
  // `vite` dev server of examples/invoices (stamped by @inspa/vite-plugin), started by the config's webServer.
  dev: { use: ({ devPort }) => ({ baseURL: `http://127.0.0.1:${devPort}` }) },
  // `vite preview` of the production build (must be unstamped), started by the config's webServer.
  prod: { use: ({ prodPort }) => ({ baseURL: `http://127.0.0.1:${prodPort}` }) },
  // Speed budgets (#742, #794): no trace. Recording one snapshots the whole DOM of both pages around every
  // action, inside the measured window (select read 80–260 ms with it, ~25 without).
  perf: { use: { trace: "off" } },
  // INSPA_E2E_VIDEO=1 records a video of the whole loop (`npm run e2e:record`).
  "full-loop": {
    use: ({ env }) =>
      env.INSPA_E2E_VIDEO ? { video: { mode: "on", size: { width: 1280, height: 720 } }, launchOptions: { slowMo: 250 } } : {},
  },
};

/** [{ name, spec: "e2e/<file>" }] for every e2e/*.spec.ts, sorted by file name. */
export function specProjects(files = readdirSync(e2eDir)) {
  return files
    .filter((f) => f.endsWith(".spec.ts"))
    .sort()
    .map((file) => {
      const base = file.slice(0, -".spec.ts".length);
      return { name: OVERRIDES[base]?.name ?? base, spec: `e2e/${file}`, base };
    });
}

/**
 * Whether a run gets one shared project (#977): true when argv names no `--project`. Playwright never
 * reuses a worker across projects, so with one project per spec every spec file got a fresh worker
 * process and a fresh browser (~1.5 s each on a loaded 2-core runner, ~80 times per full run). A
 * run that selects no project (the full suite on `main`, `npm run e2e`, `--shard`) therefore puts
 * the plain specs in one project, `e2e`, whose workers keep their browser from file to file; each
 * spec still starts its own `inspa` in its own beforeAll. A run that names projects (affected-only
 * PR CI, `--project edit-loop`) gets them one by one, as before.
 */
export function oneProjectRun(argv) {
  return !argv.some((a) => a === "--project" || a.startsWith("--project="));
}

/**
 * Playwright `projects` entries. With `oneProject`, every spec without a `use` override goes into one
 * project named `e2e`; specs with their own `use` (dev, prod, full-loop) stay separate.
 */
export function playwrightProjects({ devPort, prodPort, env = process.env, oneProject = false } = {}) {
  const projects = specProjects().map(({ name, spec, base }) => {
    const project = { name, testMatch: `**/${spec.slice("e2e/".length)}` };
    const use = OVERRIDES[base]?.use;
    if (use) project.use = typeof use === "function" ? use({ devPort, prodPort, env }) : use;
    return project;
  });
  if (!oneProject) return projects;
  const own = projects.filter((p) => p.use);
  const shared = projects.filter((p) => !p.use);
  // full-loop first: the longest single test, so it never runs alone at the tail of a run.
  own.sort((a, b) => (b.name === "full-loop") - (a.name === "full-loop"));
  return [...own, { name: "e2e", testMatch: shared.map((p) => p.testMatch) }];
}
