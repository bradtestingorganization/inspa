// Playwright project `depth-switch` (derived from this file, see e2e/projects.mjs): Simple and Pro (#31): the switch in the editor's top bar and the canvas bar, pressed state, one choice for both, remembered across a reload; starts `inspa` itself
//
// E2E for the depth switch, with the fake agent: the editor opens in Pro (no project default yet), Simple is one
// click, and the choice survives a reload; the canvas bar has the same switch, showing the same choice. Panels hiding themselves in Simple is the editor lane's wiring of the
// flags (packages/ui/src/modes), checked there.
//
// Runs against a throwaway copy of examples/ledgerly (see edit-loop.spec.ts for why it lives under examples/).
import type { ChildProcess } from "node:child_process";
import { expect, test } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, startInspa } from "./helpers";

let tmp = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";
let canvasUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  tmp = makeDemoCopy(".e2e-depth-");
  const started = await startInspa(tmp);
  inspa = started.child;
  inspaUrl = new URL("/?view=editor", started.url).toString();
  canvasUrl = new URL("/?view=canvas", started.url).toString();
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  removeDir(tmp);
});

test("there is no Simple/Pro switch in the editor (Decisions: depth follows the file)", async ({ page }) => {
  await page.goto(inspaUrl);
  await expect(page.getByTestId("project-island")).toBeVisible();
  await expect(page.getByTestId("depth-switch")).toHaveCount(0);
  await expect(page.getByRole("group", { name: "Depth" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Simple" })).toHaveCount(0);
});

test("the canvas has no depth switch either; its islands are the project and people islands", async ({ page }, info) => {
  await page.goto(canvasUrl);
  await expect(page.getByTestId("canvas-home")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("depth-switch")).toHaveCount(0);
  await expect(page.getByTestId("project-island")).toBeVisible();
  await expect(page.getByTestId("people-island")).toBeVisible();
  await info.attach("canvas-islands", { body: await page.screenshot(), contentType: "image/png" });
});
