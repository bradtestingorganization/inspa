// Playwright project `crit-deck` (derived from this file, see e2e/projects.mjs): Crit deck (#277, P1-6): three canvas screens, ×3 options Ready on Invoices → select the three → ⋯ › Crit deck → 4 slides → untick one → Download review page (offline .html, every kept slide titled, shots inlined) → open it, comment on two slides, Copy comments → Paste comments back → two designer notes on the right screens, listed in Review; starts `inspa` itself
//
// E2E for the crit deck (master doc › Designer panel actions › P1-6, gate test 8), with the fake agent. Ledgerly
// (examples/invoices) on three screens: s1 /invoices, s2 /dashboard, s3 /customers. Options are asked on s1 the way
// canvas-variants.spec.ts does and left un-picked, so the canvas keeps them. The review page is a standalone file:
// it is opened from disk with the network blocked, and its Copy comments shows the Markdown in a box (read here
// instead of the clipboard).
//
// Runs against a throwaway copy of examples/invoices (see edit-loop.spec.ts for why it lives under examples/).
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { canvasWorkspace } from "./canvas-screens.mjs";
import { expectInApp, killTree, makeDemoCopy, menuClick, removeDir, seedWorkspace, startInspa } from "./helpers";

let tmp = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  tmp = makeDemoCopy(".e2e-crit-deck-");
  seedWorkspace(tmp, canvasWorkspace(3));
  const started = await startInspa(tmp);
  inspa = started.child;
  inspaUrl = started.url;
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (tmp) await removeDir(tmp);
  expect(tmp && existsSync(tmp), `temp dir ${tmp} should be removed`).toBeFalsy();
});

const screenEl = (page: Page, id: string) => page.locator(`[data-testid="canvas-screen"][data-screen="${id}"]`);
const screenFrame = (page: Page, id: string) => screenEl(page, id).locator("iframe").contentFrame();

test("frames plus options → crit deck → offline review page → comments back as designer notes", async ({ page, context }) => {
  test.setTimeout(420_000);
  await page.setViewportSize({ width: 1920, height: 1080 });
  const home = page.getByTestId("canvas-home");
  const sheet = page.getByTestId("crit-deck");
  const option = (letter: string) => page.locator(`[data-testid="canvas-option"][data-letter="${letter}"]`);

  await test.step("the canvas: three screens running live", async () => {
    await page.goto(inspaUrl);
    await expect(home).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId("canvas-screen")).toHaveCount(3);
    await menuClick(page.getByRole("button", { name: "Zoom to fit" }), "canvas-zoom-menu");
    for (const id of ["s1", "s2", "s3"]) await expect(screenFrame(page, id).locator("h1.page-header__title")).toBeVisible({ timeout: 60_000 });
  });

  await test.step("×3 options on Invoices, Ready, then back to the canvas without picking", async () => {
    await screenEl(page, "s1").locator(".ip-screen-shield").dblclick();
    const app = page.frameLocator('iframe[title="Your app"]');
    const target = app.getByRole("columnheader", { name: "Customer" });
    await expectInApp(page, () => expect(target).toBeVisible({ timeout: 30_000 }), 60_000);
    await expect(async () => {
      await target.click();
      await expect(page.getByTestId("selection-chip")).toContainText("<InvoiceTable>", { timeout: 1000 });
    }).toPass({ timeout: 30_000 });
    await page.getByLabel("Describe the change").fill("Bolder header, give me 3 options");
    await page.getByRole("button", { name: "Create 3" }).click();
    for (const l of ["A", "B", "C"]) await expect(option(l)).toHaveAttribute("data-state", "ready", { timeout: 150_000 });
    await page.getByTestId("session-name").click();
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await expect(home).toBeVisible({ timeout: 10_000 });
    await expect(screenEl(page, "s1").getByTestId("canvas-options-chip")).toHaveText("3 options");
  });

  await test.step("select the three screens → ⋯ › Crit deck: 3 screen slides and 1 options slide", async () => {
    await screenEl(page, "s1").locator(".ip-screen-shield").click();
    await screenEl(page, "s2")
      .locator(".ip-screen-shield")
      .click({ modifiers: ["Shift"] });
    await screenEl(page, "s3")
      .locator(".ip-screen-shield")
      .click({ modifiers: ["Shift"] });
    await expect(page.locator('[data-testid="canvas-screen"][data-selected]')).toHaveCount(3);
    // From /dashboard's ⋯ (Invoices' title bar sits under its option row's Pick buttons at this zoom): the whole selection.
    await expect(screenEl(page, "s2").getByTestId("canvas-crit-deck")).toHaveAttribute("aria-label", "Crit deck of the selected screens");
    await menuClick(screenEl(page, "s2").getByTestId("canvas-crit-deck"), "screen-more-s2");
    await expect(sheet).toBeVisible({ timeout: 10_000 });
    await expect(sheet.getByTestId("crit-slides").locator("li")).toHaveCount(4);
    await expect(sheet.getByTestId("crit-slide-s1:options")).toContainText("original + 3 options");
    await expect(sheet.getByText("4 of 4 slides.")).toBeVisible();
    // E12 SF-1: focus moves into the sheet and stays there; Tab never lands on the canvas behind it.
    await expect(sheet.getByTestId("crit-title")).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Shift+Tab");
    await expect(sheet.locator(":focus")).toHaveCount(1);
  });

  let file = "";
  let html = "";
  await test.step("untick /customers, Download review page: one self-contained .html with the kept slides and their shots", async () => {
    await sheet.getByLabel("Include /customers").uncheck();
    await expect(sheet.getByText("3 of 4 slides.")).toBeVisible();
    if (process.env.INSPA_E2E_SHOT_DIR) await page.screenshot({ path: join(process.env.INSPA_E2E_SHOT_DIR, "crit-deck-sheet.png") });
    const [download] = await Promise.all([page.waitForEvent("download", { timeout: 120_000 }), sheet.getByTestId("crit-download").click()]);
    expect(download.suggestedFilename()).toMatch(/-crit\.html$/);
    file = join(tmp, ".e2e-crit.html");
    await download.saveAs(file);
    html = readFileSync(file, "utf8");
    for (const t of ["/invoices", "/invoices · options", "/dashboard"]) expect(html).toContain(`<h2>${t}</h2>`);
    expect(html).not.toContain("<h2>/customers</h2>");
    expect(html).toContain('<img src="data:image/');
    // Option shots of an option's own dev server are the engine's follow-up: the tiles say so, no fake image.
    expect(html).toContain("No screenshot of option B yet");
    expect(html).not.toMatch(/(src|href)="https?:/);
  });

  let markdown = "";
  await test.step("the page opens offline: comment on two slides, Copy comments", async () => {
    const review = await context.newPage();
    const asked: string[] = [];
    await review.route(/^https?:/, (r) => {
      asked.push(r.request().url());
      return r.abort();
    });
    await review.goto(`file://${file}`);
    await expect(review.locator("section.slide")).toHaveCount(3);
    await expect(review.locator("section.slide img").first()).toBeVisible();
    expect(await review.locator("section.slide img").evaluateAll((imgs) => imgs.every((i) => (i as HTMLImageElement).naturalWidth > 0))).toBe(true);
    await review.locator('section.slide[data-title="/invoices · options"] textarea').fill("B, but calmer.");
    await review.locator('section.slide[data-title="/dashboard"] textarea').fill("Totals first.");
    await review.getByRole("button", { name: "Copy comments" }).click();
    const out = review.locator("#crit-out");
    await expect(out).toBeVisible();
    markdown = await out.inputValue();
    expect(markdown).toContain("## /invoices · options\n\nB, but calmer.");
    expect(markdown).toContain("## /dashboard\n\nTotals first.");
    expect(asked).toEqual([]);
    if (process.env.INSPA_E2E_SHOT_DIR) await review.screenshot({ path: join(process.env.INSPA_E2E_SHOT_DIR, "crit-deck-review.png"), fullPage: true });
    await review.close();
  });

  await test.step("Paste comments back: two new designer notes on the right screens", async () => {
    await sheet.getByTestId("crit-paste").fill(markdown);
    await sheet.getByTestId("crit-paste-add").click();
    await expect(sheet.getByTestId("crit-paste-result")).toHaveText("Added 2 notes.", { timeout: 15_000 });
    const stored = (await page.evaluate(async () => (await fetch("/api/session/notes")).json())) as { notes: { text: string; route?: string; src: string }[] };
    expect(stored.notes.map((n) => [n.route, n.text])).toEqual([
      ["/invoices", "B, but calmer."],
      ["/dashboard", "Totals first."],
    ]);
    for (const n of stored.notes) expect(n.src).toMatch(/^[^\s:][^:]*:\d+(:\d+)?$/);
    // Esc closes the sheet and nothing else (E12 SF-1): the three screens stay selected, and focus goes back to the
    // button that opened it, the screen's ⋯ (a pointer click on its item had left focus on the canvas).
    await page.keyboard.press("Escape");
    await expect(sheet).toHaveCount(0);
    await expect(page.locator('[data-testid="canvas-screen"][data-selected]')).toHaveCount(3);
    await expect(page.getByTestId("screen-more-s2")).toBeFocused();
  });

  await test.step("from the keyboard: Enter on ⋯ › Crit deck opens it, ⌘K over it does nothing, ⌘K's own entry gives focus back to the canvas", async () => {
    // The ⋯ has focus: Enter opens its menu, Enter on the item opens the sheet (not the selected screen).
    const trigger = page.getByTestId("screen-more-s2");
    const item = screenEl(page, "s2").getByTestId("canvas-crit-deck");
    // A menu closes when the window loses focus (a frame still loading can take it): open and check until it shows.
    await expect(async () => {
      if ((await trigger.getAttribute("aria-expanded")) !== "true") {
        await trigger.focus();
        await page.keyboard.press("Enter");
      }
      await item.waitFor({ state: "visible", timeout: 1_500 });
    }).toPass({ timeout: 20_000 });
    await expect(page.getByTestId("focus-editor")).toHaveCount(0);
    await item.focus();
    await page.keyboard.press("Enter");
    await expect(sheet).toBeVisible({ timeout: 10_000 });
    await expect(page.getByTestId("focus-editor")).toHaveCount(0);
    // E12 SF-1, one at a time: no palette over the sheet, so Esc closes the sheet and nothing is left open.
    await page.keyboard.press("ControlOrMeta+k");
    await expect(page.getByTestId("command-palette")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(sheet).toHaveCount(0);
    await expect(page.getByTestId("command-palette")).toHaveCount(0);

    await page.getByTestId("canvas-space").focus();
    await page.keyboard.press("ControlOrMeta+k");
    const palette = page.getByTestId("command-palette");
    await expect(palette).toBeVisible();
    await page.keyboard.type("crit deck");
    await expect(palette.getByRole("option", { selected: true })).toContainText("Make a crit deck from 3 screens");
    await page.keyboard.press("Enter");
    await expect(sheet).toBeVisible({ timeout: 10_000 });
    await expect(palette).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(sheet).toHaveCount(0);
    await expect(page.getByTestId("canvas-space")).toBeFocused();
    await expect(page.locator('[data-testid="canvas-screen"][data-selected]')).toHaveCount(3);
  });

  await test.step("a click on a screen's title, then Enter, still opens that screen (Enter is the canvas's off a menu item)", async () => {
    await screenEl(page, "s2").getByTestId("canvas-screen-title").locator(".ip-screen-name").click();
    await expect(page.locator('[data-testid="canvas-screen"][data-selected]')).toHaveCount(1);
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("focus-editor")).toBeVisible({ timeout: 30_000 });
  });

  await test.step("the notes are the session's designer notes: the Review tab lists both (the ticket's History › Notes)", async () => {
    // Open on /dashboard from the step before.
    await expect(page.getByTestId("focus-editor")).toBeVisible({ timeout: 30_000 });
    const review = page.getByRole("tab", { name: "Review" });
    await expect(async () => {
      await review.click({ timeout: 5_000 });
      await expect(review).toHaveAttribute("aria-selected", "true", { timeout: 2_000 });
    }).toPass({ timeout: 30_000 });
    const section = page.getByTestId("notes-section");
    await expect(section).toContainText("Totals first.", { timeout: 15_000 });
    await expect(section).toContainText("B, but calmer.");
    if (process.env.INSPA_E2E_SHOT_DIR) await page.screenshot({ path: join(process.env.INSPA_E2E_SHOT_DIR, "crit-deck-notes.png") });
  });
});
