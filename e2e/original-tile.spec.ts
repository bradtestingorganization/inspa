// Playwright project `original-tile` (derived from this file, see e2e/projects.mjs): the Original tile (#336): 3 options with a held fake agent → Original is live first; starts `inspa` itself
//
// E2E for the Original tile (#336): while the agent builds 3 options (the fake agent held with
// INSPA_FAKE_HOLD_FILE, e2e/fake-hold.ts, until the spec has looked), the board already shows the
// live app first as "Original", loaded and interactive, before any option is ready. Once the options
// are there it stays first, can't be picked, and opens full screen next to an option.
import { type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { fakeHold, type FakeHold } from "./fake-hold";
import { expectInApp, killTree, makeDemoCopy, removeDir, startInspa } from "./helpers";

let app = "";
let hold: FakeHold | undefined;
let inspa: ChildProcess | undefined;
let inspaUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-original-tile-");
  hold = fakeHold(app);
  const started = await startInspa(app, hold.env, { screenshots: true });
  inspa = started.child;
  inspaUrl = new URL("/?view=editor", started.url).toString();
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  hold?.remove();
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

test("3 options with a slow agent: the Original tile is first and live before any option finishes", async ({ page }) => {
  test.setTimeout(300_000);
  const slug = "bolder-header";
  const board = page.getByTestId("board-view");
  await page.goto(inspaUrl);
  const frame = page.frameLocator('iframe[title="Your app"]');
  const target = frame.getByRole("columnheader", { name: "Customer" });
  await expectInApp(page, () => expect(target).toBeVisible({ timeout: 30_000 }));
  await expect(async () => {
    await target.click();
    await expect(page.getByTestId("selection-chip")).toContainText("<InvoiceTable>", { timeout: 1000 });
  }).toPass({ timeout: 30_000 });

  await page.getByLabel("Describe the change").fill("Bolder header, give me 3 options");
  await expect(page.getByTestId("options-x3")).toHaveAttribute("data-value", "3");
  await page.getByRole("button", { name: "Create 3" }).click();

  // While the options are being built: Original first, then a running tile per option.
  const original = board.getByTestId("variant-original");
  await expect(board.getByTestId("pending-c")).toBeVisible();
  await expect(original).toBeVisible();
  const order = await board.locator(".ip-board-grid > .ip-tile").evaluateAll((els) => els.map((e) => e.getAttribute("data-testid")));
  expect(order).toEqual(["variant-original", "pending-a", "pending-b", "pending-c"]);
  const originalFrame = page.frameLocator('iframe[title="Original preview"]');
  await expect(originalFrame.getByRole("columnheader", { name: "Customer" })).toBeVisible({ timeout: 60_000 });
  await expect(original).toHaveAttribute("data-state", "ready");
  // ...and it's interactive: the real app, at the same 1280px desktop viewport as the options.
  // Retried: the app's dev server reloads its pages once or twice in the first second after the options
  // are requested (their worktrees appear under the app), and a reload that lands during the evaluate
  // destroys its execution context. That failed this line in 3 of 30 runs, with the old fixed delay and with the hold alike.
  await expect(async () => {
    expect(await originalFrame.locator("body").evaluate(() => window.innerWidth)).toBe(1280);
  }).toPass({ timeout: 30_000 });
  // No option has finished yet: the board is still the pending one.
  await expect(board.getByTestId("pending-a")).toBeVisible();
  await expect(board.getByTestId(`variant-${slug}-a`)).toHaveCount(0);
  // The canvas behind the board isn't moved by the Original tile's frame.
  await expect(page.getByTestId("selection-chip")).toContainText("<InvoiceTable>");

  // Release the fake agent. The options arrive: Original is still first, and can't be picked.
  hold!.release();
  await expect(board.getByTestId(`variant-${slug}-a`)).toBeVisible({ timeout: 180_000 });
  const ready = await board.locator(".ip-board-grid > .ip-tile").evaluateAll((els) => els.map((e) => e.getAttribute("data-testid")));
  expect(ready).toEqual(["variant-original", `variant-${slug}-a`, `variant-${slug}-b`, `variant-${slug}-c`]);
  await expect(original.getByRole("button", { name: /pick|hand off/i })).toHaveCount(0);
  await expect(page.frameLocator('iframe[title="Original preview"]').getByRole("columnheader", { name: "Customer" })).toBeVisible({
    timeout: 60_000,
  });

  // Full screen: option A with the Original next to it.
  await original.getByRole("button", { name: "Open Original full screen" }).click();
  const fs = page.getByTestId("variant-fullscreen");
  await expect(fs).toHaveAttribute("data-variant", `${slug}-a`);
  await expect(fs.getByText("Original (your app)")).toBeVisible();
  await expect(page.frameLocator('iframe[title="Original full screen"]').getByRole("columnheader", { name: "Customer" })).toBeVisible({ timeout: 60_000 });
  await fs.getByRole("button", { name: "Back to board" }).click();

  // Side by side: Original + A + B.
  await board.getByRole("checkbox", { name: "Select Original" }).check();
  await board.getByRole("checkbox", { name: "Select A" }).check();
  await board.getByRole("checkbox", { name: "Select B" }).check();
  await board.getByTestId("view-selected").click();
  await expect(page.getByTestId("compare-pane-original")).toBeVisible();
  // Esc closes the view from the editor's window (VariantCompare's keydown listener). The view focuses itself on
  // open, but its panes are the app in iframes: once one of them holds focus, a key pressed goes to that app and the
  // editor never sees it. That is the likeliest reason the view stayed open over the board, and Pick A timed out behind it for 5 min (#322,
  // run 46222522007: '<iframe title="Option A full screen"> ... intercepts pointer events'). Focus the view, as a
  // person's Esc after looking at it would land there, and check it closed before going on.
  const compare = page.getByTestId("variant-compare");
  await compare.focus();
  await page.keyboard.press("Escape");
  await expect(compare).toBeHidden({ timeout: 10_000 });

  // Pick A: the other options' worktrees and dev servers are cleaned up.
  await board.getByTestId(`pick-${slug}-a`).click();
  await expect(board).toBeHidden({ timeout: 120_000 });
});
