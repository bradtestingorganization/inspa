// No keyboard trap on the canvas (#1037, WCAG 2.1.2), on examples/invoices in Select mode:
//   1. Nothing selected: Tab from the top of the page reaches the canvas (the app iframe) right after
//      its scroll area ("App canvas", #1003); Shift+Tab from there goes back to it (the overlay leaves
//      Tab to the browser).
//   2. With a selection, Tab / Shift+Tab inside the frame still move the selection (#504) and focus
//      stays on the canvas; Esc clears the selection, after which Shift+Tab walks out of the frame.
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { APP_FRAME, expectInApp, killTree, makeDemoCopy, removeDir, selectInApp, startInspa } from "./helpers";

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-canvas-tab-exit-");
  const started = await startInspa(app);
  inspa = started.child;
  baseUrl = started.url;
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

/** The title of the focused iframe, or null when focus is on the Inspa page itself. */
const iframeFocused = (page: Page) =>
  page.evaluate(() => (document.activeElement instanceof HTMLIFrameElement ? document.activeElement.title : null));

/** The accessible name (aria-label or text) of the focused element on the Inspa page. */
const focusedName = (page: Page) =>
  page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null;
    return el ? el.getAttribute("aria-label") ?? el.textContent?.trim() ?? "" : "";
  });

test("Tab and Shift+Tab leave the canvas when nothing is selected; Esc then Shift+Tab leaves it after a selection", async ({ page }) => {
  test.setTimeout(120_000);
  const frame = page.frameLocator(APP_FRAME);
  const button = frame.getByRole("button", { name: "New invoice" }).first();
  const chip = page.getByTestId("selection-chip");
  await page.goto(new URL("/?view=editor", baseUrl).toString());
  await expectInApp(page, () => expect(button).toBeVisible({ timeout: 30_000 }));
  await expect(chip).toContainText("Click an element");

  await test.step("nothing selected: Tab reaches the canvas, Shift+Tab returns to the scroll area", async () => {
    let i = 0;
    for (; i < 60 && (await iframeFocused(page)) !== "Your app"; i++) await page.keyboard.press("Tab");
    expect(await iframeFocused(page), `Tab reached the canvas in ${i} presses`).toBe("Your app");
    await page.keyboard.press("Shift+Tab");
    await expect.poll(() => iframeFocused(page)).toBeNull();
    expect(await focusedName(page)).toBe("App canvas");
  });

  await test.step("with a selection Tab moves it and keeps focus on the canvas", async () => {
    await selectInApp(page, button, "InvoicesPage.tsx");
    const selected = (await chip.textContent()) ?? "";
    await page.keyboard.press("Tab");
    await expect(chip).not.toHaveText(selected, { timeout: 10_000 });
    expect(await iframeFocused(page)).toBe("Your app");
  });

  await test.step("Esc clears the selection, then Shift+Tab walks out of the frame", async () => {
    await page.keyboard.press("Escape");
    await expect(chip).toContainText("Click an element", { timeout: 10_000 });
    let i = 0;
    for (; i < 30 && (await iframeFocused(page)) === "Your app"; i++) await page.keyboard.press("Shift+Tab");
    expect(await iframeFocused(page), `Shift+Tab left the canvas in ${i} presses`).toBeNull();
  });
});
