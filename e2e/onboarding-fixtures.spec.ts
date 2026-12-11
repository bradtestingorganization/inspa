// Playwright project `onboarding-fixtures` (derived from this file, see e2e/projects.mjs): the onboarding fixtures
// (#1389, master doc › PM-Specs-ON: ON-1, ON-2, ON-6) open through the CLI's zero-config proxy and the overlay says
// it is ready. Each fixture has a shell, two screens (/invoices, /clients) and `<h1 className="page-title">`.
// - cra-app (react-scripts 5), webpack-app (webpack-dev-server + Babel) and next16-app (Next 16, App Router,
//   Turbopack) bring their own lockfile: installed once in the compat harness cache (scripts/compat/lib/prepare.mjs,
//   keyed by the lockfile, as proxy-webpack-hmr.spec.ts does) and run there, outside the repo, so their bundlers
//   never see the monorepo's node_modules.
// - vite-noconfig-app (Vite, no vite.config, no React plugin) uses the repo's vite and react: a copy under examples/.
import type { ChildProcess } from "node:child_process";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
// @ts-expect-error the compat harness is plain .mjs with no declarations
import { acquireLock, gitBaseline, prepareLockfileFixture } from "../scripts/compat/lib/prepare.mjs";
import { killTree, makeDemoCopy, product, removeDir, seedWorkspace, startInspa } from "./helpers";

const FIXTURES = join(product, "e2e", "fixtures");
const WORKSPACE = { schemaVersion: 1, screens: [{ id: "s1", route: "/invoices", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 }] };

interface Fixture {
  name: "cra-app" | "webpack-app" | "vite-noconfig-app" | "next16-app";
  install: "lockfile" | "workspace";
}
const ALL: Fixture[] = [
  { name: "cra-app", install: "lockfile" },
  { name: "webpack-app", install: "lockfile" },
  { name: "vite-noconfig-app", install: "workspace" },
  { name: "next16-app", install: "lockfile" },
];

/** A working copy of the fixture, installed, its own git repo, with a one-screen canvas at /invoices. */
async function prepare(f: Fixture): Promise<{ dir: string; owned: boolean }> {
  const source = join(FIXTURES, f.name);
  if (f.install === "workspace") {
    const dir = makeDemoCopy(`.e2e-onboarding-${f.name}-`, source);
    seedWorkspace(dir, WORKSPACE);
    return { dir, owned: true };
  }
  const release = (await acquireLock()) as () => Promise<void> | void;
  try {
    const { workDir } = prepareLockfileFixture(source, `e2e-${f.name}`, { log: (m: string) => console.log(m) }) as { workDir: string };
    gitBaseline(workDir);
    seedWorkspace(workDir, WORKSPACE);
    return { dir: workDir, owned: false };
  } finally {
    await release();
  }
}

for (const f of ALL) {
  test.describe(f.name, () => {
    let dir = "";
    let owned = false;
    let inspa: ChildProcess | undefined;

    test.afterAll(async () => {
      if (inspa) await killTree(inspa, { descendants: true });
      if (dir && owned) await removeDir(dir);
    });

    test(`${f.name} opens through the zero-config proxy and the overlay is ready`, async ({ page }, info) => {
      test.setTimeout(420_000);
      const t0 = Date.now();
      ({ dir, owned } = await prepare(f));
      const prepared = Date.now();
      const started = await startInspa(dir);
      inspa = started.child;
      const listening = Date.now();

      await page.addInitScript(() => {
        try {
          localStorage.setItem("inspa.editor.welcomed", "1");
        } catch {
          // Storage blocked: the toast just shows.
        }
        window.addEventListener("message", (e: MessageEvent) => {
          const w = window as unknown as { __readyAt?: number };
          if (w.__readyAt !== undefined || (e.data as { type?: string })?.type !== "inspa:ready") return;
          const frames = Array.from(document.querySelectorAll<HTMLIFrameElement>("[data-frame] iframe"));
          if (frames.some((fr) => fr.contentWindow === e.source)) w.__readyAt = Date.now();
        });
      });
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(started.url);
      await page.waitForFunction(() => (window as unknown as { __readyAt?: number }).__readyAt !== undefined, null, { timeout: 180_000 });
      const ready = Date.now();

      const doc = page.locator("[data-frame] iframe").first().contentFrame();
      const title = doc.locator("h1.page-title");
      await expect(title).toHaveText("Invoices", { timeout: 30_000 });
      // The overlay stamped where the heading is written, so a direct edit has a place to change (Next's /invoices
      // page is a Client Component for this; a Server Component's elements carry no client source).
      await expect(title).toHaveAttribute("data-inspa-src", /^(src\/App\.tsx|src\/App\.jsx|app\/invoices\/page\.jsx):\d+:\d+$/, { timeout: 30_000 });
      await page.screenshot({ path: info.outputPath(`${f.name}.png`) });
      const timing = { prepareMs: prepared - t0, inspaMs: listening - prepared, overlayReadyMs: ready - listening };
      console.log(`${f.name}: ${JSON.stringify(timing)}`);
      info.annotations.push({ type: "timing", description: JSON.stringify(timing) });
    });
  });
}
