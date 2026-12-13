// Playwright project `editor-prompt-drafts` (derived from this file, see e2e/projects.mjs): Home › Start something new ›
// From a prompt writes drafts, not routes (#1195; master doc › C02, PM-Specs-DX DX-1). The launcher opens the editor with
// `?drafts=<prompt>`; the editor starts the first run by itself (no key press), the fake agent writes one screen draft in
// inspa/drafts/, the run card names it, and the draft lands on the canvas as a draft frame. No route is written.
import type { ChildProcess } from "node:child_process";
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, startInspa } from "./helpers";

const PROMPT = "A habit tracker with a daily view";
let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-editor-prompt-drafts-");
  const started = await startInspa(app);
  inspa = started.child;
  baseUrl = started.url;
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
});

test("a prompt project's first run starts by itself and writes draft frames, never a route", async ({ page }) => {
  test.setTimeout(120_000);
  const tracked = () => execFileSync("git", ["ls-files", "--others", "--modified", "--exclude-standard", "src"], { cwd: app, encoding: "utf8" }).trim();
  const srcBefore = tracked();
  const u = new URL(baseUrl);
  u.searchParams.set("drafts", PROMPT);
  await page.goto(u.toString());
  await expect(page.getByTestId("editor-rail")).toBeVisible({ timeout: 30_000 });

  // AC1: the run is there with no key press, and the address no longer carries the prompt.
  const card = page.getByTestId("runs-stack").locator(`[data-testid="run-card"][aria-label*=${JSON.stringify(`First drafts: ${PROMPT}`)}]`);
  await expect(card).toHaveCount(1, { timeout: 10_000 });
  await expect.poll(() => new URL(page.url()).searchParams.get("drafts")).toBeNull();

  // AC2: one screen draft in inspa/drafts/, on the canvas as a draft frame; no route written under src/.
  const drafts = join(app, "inspa", "drafts");
  await expect
    .poll(() => (existsSync(drafts) ? readdirSync(drafts).filter((d) => existsSync(join(drafts, d, "A.tsx"))) : []), { timeout: 60_000 })
    .toHaveLength(1);
  const slug = readdirSync(drafts).find((d) => existsSync(join(drafts, d, "A.tsx")))!;
  // Its folder keeps whole words; the run card says which draft it made, in words (C02: no file names).
  expect(slug).toBe("a-habit-tracker");
  await expect(page.getByTestId("runs-stack").locator(`[data-testid="run-card"][aria-label*=${JSON.stringify(`Made the draft “${PROMPT}”`)}]`)).toHaveCount(1, {
    timeout: 30_000,
  });
  // The layout holds it as a frame at the draft's own page (the harness), never an app route; the canvas draws it.
  type Layout = { screens: Array<{ id: string; route: string; label?: string }> };
  const readLayout = (): Layout => {
    try {
      return JSON.parse(readFileSync(join(app, ".inspa", "workspace.json"), "utf8")) as Layout;
    } catch {
      return { screens: [] };
    }
  };
  await expect.poll(() => readLayout().screens.some((s) => s.route === `/__inspa/proto/${slug}`), { timeout: 30_000 }).toBe(true);
  const layout = readLayout();
  const screen = layout.screens.find((s) => s.route === `/__inspa/proto/${slug}`);
  expect(screen?.label).toBe(PROMPT);
  expect(layout.screens.filter((s) => !s.route.startsWith("/__inspa/proto/")).map((s) => s.route)).not.toContain(`/${slug}`);
  const frame = page.locator(`[data-frame="${screen!.id}"]`);
  await expect(frame).toHaveCount(1, { timeout: 30_000 });
  await expect(frame).toHaveAttribute("data-frame-name", PROMPT);
  expect(tracked()).toBe(srcBefore);

  // A reload does not start it again.
  await page.reload();
  await expect(page.getByTestId("editor-rail")).toBeVisible({ timeout: 30_000 });
  await page.waitForTimeout(1500);
  expect(readdirSync(drafts).filter((d) => existsSync(join(drafts, d, "A.tsx")))).toHaveLength(1);
});
