// Playwright project `editor-app-stopped` (derived from this file, see e2e/projects.mjs): the app stopped banner and the
// disconnected state (#1432, master doc › V3-11 Surfaces › SF-8) on a demo copy of examples/ledgerly, behind
// ?editor=2, INSPA_AGENT=fake:
//   1. kill the Vite dev server under a running `inspa`: within a few seconds the editor shows the SF-8 error banner
//      ("The app stopped responding on /invoices", role="alert", a "!" mark and Restart app) and the island says App
//      stopped; Restart app brings the app back, the island says Running and the banner leaves;
//   2. stop `inspa` itself: the island says Disconnected (not Running) and a Disconnected error banner shows.
import { spawnSync, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { descendantsOf, isWindows, killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

const WORKSPACE = {
  schemaVersion: 2,
  screens: [{ id: "s1", route: "/invoices", label: "Invoices", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 }],
};

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.describe.configure({ mode: "serial" });
// Killing processes by pid and their command lines: POSIX only (the Windows runner has no `ps`).
test.skip(isWindows, "kills the dev server through ps");

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-editor-app-stopped-");
  seedWorkspace(app, WORKSPACE);
  const started = await startInspa(app);
  inspa = started.child;
  baseUrl = started.url;
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa, { descendants: true });
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

/** The dev server's processes under `inspa` (npm run dev, its shell, vite), by their command lines. */
function devServerPids(root: number): number[] {
  const pids = descendantsOf(root);
  if (!pids.length) return [];
  const ps = spawnSync("ps", ["-o", "pid=,args=", "-p", pids.join(",")], { encoding: "utf8" });
  return (ps.stdout ?? "")
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => /\bvite\b|npm run dev|npm-cli\.js run dev/.test(l))
    .map((l) => Number(l.split(/\s+/)[0]))
    .filter((p) => p > 0);
}

async function open(page: Page): Promise<void> {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL("/?editor=2", baseUrl).toString());
  await expect(page.getByTestId("editor-frame")).toHaveCount(1, { timeout: 30_000 });
  await expect(page.getByTestId("editor-app-state")).toHaveText("Running", { timeout: 30_000 });
}

test("the app's dev server stopping shows the SF-8 error banner; Restart app brings it back and the banner leaves", async ({ page }) => {
  test.setTimeout(150_000);
  await open(page);
  await expect(page.getByTestId("editor-banner")).toHaveCount(0);

  const dev = devServerPids(inspa!.pid!);
  expect(dev.length, "the dev server inspa started runs under it").toBeGreaterThan(0);
  for (const pid of dev) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      /* already gone */
    }
  }

  const banner = page.getByTestId("editor-banner");
  await expect(banner).toHaveAttribute("data-kind", "app", { timeout: 15_000 });
  await expect(banner).toHaveAttribute("role", "alert");
  await expect(banner).toHaveClass(/v-banner--err/);
  await expect(banner).toContainText("The app stopped responding on /invoices");
  // A word and a mark, never colour alone.
  await expect(banner.locator(".ed-banner-mark")).toHaveText("!");
  await expect(page.getByRole("alert").filter({ hasText: "The app stopped responding" })).toHaveCount(1);
  const island = page.getByTestId("editor-app-state");
  await expect(island).toHaveText("App stopped");
  await expect(island).toHaveAttribute("data-status", "stopped");
  // The banner's own enter has settled before the picture (MO-SF-14: glide from above).
  await page.waitForTimeout(600);
  if (process.env.INSPA_SHOTS) {
    await page.screenshot({ path: join(process.env.INSPA_SHOTS, "app-stopped-banner.png") });
    await banner.screenshot({ path: join(process.env.INSPA_SHOTS, "app-stopped-banner-close.png") });
  }

  const restart = page.getByTestId("editor-banner-restart");
  await expect(restart).toHaveText("Restart app");
  await restart.click();
  // The island turns at once; the banner stays until the app answers again.
  await expect(island).toHaveText(/Starting|Running/);
  await expect(page.getByTestId("editor-banner")).toHaveCount(0, { timeout: 90_000 });
  await expect(island).toHaveText("Running");
  await expect(island).toHaveAttribute("data-status", "running");
  // inspa's own status agrees, and the next poll after it keeps the island Running.
  const status = async () => (await (await page.request.get(new URL("/api/app/status", baseUrl).toString())).json()) as { state: string };
  await expect.poll(async () => (await status()).state, { timeout: 30_000 }).toBe("running");
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(island).toHaveText("Running");
  await expect(page.getByTestId("editor-banner")).toHaveCount(0);
  expect(devServerPids(inspa!.pid!).length, "Restart app started a dev server again").toBeGreaterThan(0);
});

test("inspa itself stopping turns the island Disconnected, not Running", async ({ page }) => {
  test.setTimeout(90_000);
  await open(page);
  await killTree(inspa!, { descendants: true });
  const island = page.getByTestId("editor-app-state");
  await expect(island).toHaveText("Disconnected", { timeout: 15_000 });
  await expect(island).toHaveAttribute("data-status", "disconnected");
  const banner = page.getByTestId("editor-banner");
  await expect(banner).toHaveAttribute("data-kind", "disconnected");
  await expect(banner).toHaveAttribute("role", "alert");
  await expect(banner).toContainText("Disconnected");
  if (process.env.INSPA_SHOTS) await page.screenshot({ path: join(process.env.INSPA_SHOTS, "disconnected.png") });
});
