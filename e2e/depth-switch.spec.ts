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

test("the depth switch: Pro by default, Simple on a click, remembered after a reload", async ({ page }, info) => {
  await page.goto(inspaUrl);
  const sw = page.getByTestId("depth-switch");
  await expect(sw).toBeVisible();
  const simple = sw.getByRole("button", { name: "Simple" });
  const pro = sw.getByRole("button", { name: "Pro" });
  await expect(pro).toHaveAttribute("aria-pressed", "true");
  await info.attach("topbar-pro", { body: await page.locator(".ip-topbar").screenshot(), contentType: "image/png" });

  await simple.click();
  await expect(simple).toHaveAttribute("aria-pressed", "true");
  await expect(sw).toHaveAttribute("data-depth", "simple");
  await info.attach("topbar-simple", { body: await page.locator(".ip-topbar").screenshot(), contentType: "image/png" });

  await page.reload();
  await expect(page.getByTestId("depth-switch")).toHaveAttribute("data-depth", "simple");
  await expect(page.getByTestId("depth-switch").getByRole("button", { name: "Simple" })).toHaveAttribute("aria-pressed", "true");
  // Neutral until panels read the flags: the tooltip names nothing it would hide.
  await expect(page.getByTestId("depth-switch")).toHaveAttribute("title", "Simple or Pro: how much of the machinery you see");
});

test("the canvas bar has the same switch, showing the same choice", async ({ page }, info) => {
  await page.goto(canvasUrl);
  await expect(page.getByTestId("canvas-home")).toBeVisible({ timeout: 30_000 });
  const bar = page.getByRole("toolbar", { name: "Canvas" });
  const sw = bar.getByTestId("depth-switch");
  await expect(sw).toHaveCount(1);
  await expect(page.getByTestId("depth-switch")).toHaveCount(1);
  // Each test gets a fresh browser context, so this one starts at Pro.
  await expect(sw).toHaveAttribute("data-depth", "pro");
  await sw.getByRole("button", { name: "Simple" }).click();
  await expect(sw).toHaveAttribute("data-depth", "simple");
  await info.attach("canvas-bar-simple", { body: await bar.screenshot(), contentType: "image/png" });

  // In the editor the canvas under it keeps an empty bar: one switch on the page, the editor's, with the same choice.
  await page.goto(inspaUrl);
  await expect(page.getByTestId("depth-switch")).toHaveCount(1);
  await expect(page.getByTestId("depth-switch")).toHaveAttribute("data-depth", "simple");
});
