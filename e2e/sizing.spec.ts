// Playwright project `sizing` (derived from this file, see e2e/projects.mjs): Hug / Fill / Fixed (#422, #507): the Help chevron → Width (Hug, #1133) Fill → Hug → Fixed --space-6, each Apply writes the CSS and resizes it → 3 Undos; starts `inspa` itself
//
// E2E for the Inspector's Hug / Fill / Fixed sizing (#422, v3 criterion 7; ticket #507), with the fake
// agent: select the Help chevron in the sidebar (a <span> inside the `.sidebar__toggle` flex row, which
// spans the whole sidebar) → Width Fill writes `flex: 1 1 0` + `min-width: 0` and the chevron takes the
// row's free space → Hug writes `width: fit-content` + `flex: 0 0 auto` and it shrinks back to its glyph →
// Fixed with a token writes `width: var(--space-6)` and it is 32px wide → three Undos walk it back to the
// original file, one width at a time.
//
// #768: after an Apply + hot reload the Inspector re-reads the selection's computed style, so the Width
// control shows the applied mode without reselecting (the main test relies on it, the last test pins it).
//
// Runs against a throwaway copy of examples/ledgerly (see edit-loop.spec.ts for why it lives under examples/).
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { APP_FRAME, expectInApp, git, killTree, makeDemoCopy, openPanel, readText, removeDir, selectInApp, startInspa } from "./helpers";

let app = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-sizing-");
  const started = await startInspa(app);
  inspa = started.child;
  inspaUrl = new URL("/?view=editor", started.url).toString();
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

async function apply(page: Page): Promise<void> {
  const panel = page.getByRole("complementary", { name: "Inspector" });
  await panel.getByRole("button", { name: "Apply styles" }).click();
  await expect(page.getByRole("status").first()).toHaveAttribute("data-state", "done", { timeout: 60_000 });
  await expect(page.getByTestId("inspector-pending")).toHaveText("No changes");
}

test("Width Hug / Fill / Fixed: Fill → Hug → Fixed token, each Apply writes the CSS and resizes; Undo restores", async ({ page }) => {
  test.setTimeout(240_000);
  const file = join(app, "src", "layout", "Sidebar.tsx");
  const original = readFileSync(file, "utf8");
  const line = original.split("\n").findIndex((l) => l.includes('className="sidebar__chevron"')) + 1;
  expect(line).toBeGreaterThan(0);
  const frame = page.frameLocator(APP_FRAME);
  const chevron = frame.locator(".sidebar__chevron");
  const panel = page.getByRole("complementary", { name: "Inspector" });
  const sizing = panel.getByTestId("sizing-width");
  const row = panel.locator('[data-prop="sizing-width"]');
  const width = () => chevron.evaluate((el) => el.getBoundingClientRect().width);
  /** The chevron's row's free space: the toggle's content box minus the gap and the "Help" text. */
  const fillWidth = () =>
    chevron.evaluate((el) => {
      const row = el.parentElement!;
      const cs = getComputedStyle(row);
      const content = row.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
      const range = row.ownerDocument.createRange();
      range.selectNodeContents(row);
      range.setStartAfter(el);
      const text = range.getBoundingClientRect().width;
      return content - parseFloat(cs.columnGap) - text;
    });
  const sourceLine = () => readText(file).split("\n")[line - 1] ?? "";
  let glyph = 0;
  let filled = 0;

  await test.step("select the chevron: Width shows Hug (no width in its CSS, #1133), Hug / Fill / Fixed offered", async () => {
    await page.goto(inspaUrl);
    await expectInApp(page, () => expect(chevron).toBeVisible({ timeout: 30_000 }));
    await selectInApp(page, chevron, `Sidebar.tsx:${line}`);
    await openPanel(page, "inspector");
    await expect(sizing).toBeVisible();
    await expect(row).toHaveAttribute("data-mode", "hug");
    glyph = await width();
    filled = await fillWidth();
    expect(glyph).toBeGreaterThan(0);
    expect(filled, "the row has free space for Fill to take").toBeGreaterThan(glyph + 50);
  });

  await test.step("Fill → previews flex: 1 1 0 → Apply writes it; the chevron takes the row's free space", async () => {
    await sizing.getByRole("button", { name: "Fill" }).click();
    await expect(sizing.getByRole("button", { name: "Fill" })).toHaveAttribute("aria-pressed", "true");
    await expect(panel.getByTestId("sizing-css-width")).toHaveText("flex: 1 1 0; min-width: 0");
    await expect.poll(width).toBeGreaterThan(filled - 2);
    expect(git(app, "status", "--porcelain")).toBe("");
    await apply(page);
    expect(git(app, "status", "--porcelain").split("\n").map((l) => l.trim())).toEqual(["M src/layout/Sidebar.tsx"]);
    expect(sourceLine()).toMatch(/flex: "1 1 0"/);
    expect(sourceLine()).toMatch(/minWidth: "?0"?/);
    await expect(chevron).not.toHaveAttribute("data-inspa-preview", { timeout: 10_000 });
    await expectInApp(page, () => expect.poll(width, { timeout: 20_000 }).toBeGreaterThan(filled - 2), 75_000);
    await expect(row).toHaveAttribute("data-mode", "fill", { timeout: 20_000 });
  });

  await test.step("Hug → Apply writes width: fit-content + flex: 0 0 auto; the chevron hugs its glyph again", async () => {
    await sizing.getByRole("button", { name: "Hug" }).click();
    await expect(panel.getByTestId("sizing-css-width")).toHaveText("width: fit-content; flex: 0 0 auto");
    await expect.poll(width).toBeLessThan(glyph + 2);
    await apply(page);
    expect(sourceLine()).toMatch(/width: "fit-content"/);
    expect(sourceLine()).toMatch(/flex: "0 0 auto"/);
    await expect(chevron).not.toHaveAttribute("data-inspa-preview", { timeout: 10_000 });
    await expectInApp(page, () => expect.poll(width, { timeout: 20_000 }).toBeLessThan(glyph + 2), 75_000);
  });

  await test.step("Fixed with --space-6 → Apply writes width: var(--space-6); the chevron is 32px", async () => {
    await sizing.getByRole("button", { name: "Fixed" }).click();
    await expect(sizing.getByRole("button", { name: "Fixed" })).toHaveAttribute("aria-pressed", "true");
    const field = panel.getByRole("textbox", { name: "Width", exact: true });
    await expect(field).toBeVisible();
    await field.fill("var(--space-6)");
    await expect(panel.getByTestId("token-width")).toHaveText("--space-6");
    await expect.poll(width).toBe(32);
    await apply(page);
    expect(sourceLine()).toMatch(/width: "var\(--space-6\)"/);
    await expect(chevron).not.toHaveAttribute("data-inspa-preview", { timeout: 10_000 });
    await expectInApp(page, () => expect.poll(width, { timeout: 20_000 }).toBe(32), 75_000);
    await expect(row).toHaveAttribute("data-mode", "fixed", { timeout: 20_000 });
    await openPanel(page, "history");
    await expect(page.getByTestId("history-step-3")).toBeVisible();
    await expect(page.getByTestId("history-step-4")).toHaveCount(0);
  });

  await test.step("Undo ×3 → Hug, then Fill, then the original file and width", async () => {
    const undo = page.getByRole("button", { name: "Undo", exact: true });
    await undo.click();
    await expect.poll(sourceLine, { timeout: 60_000 }).not.toMatch(/--space-6/);
    await expectInApp(page, () => expect.poll(width, { timeout: 20_000 }).toBeLessThan(glyph + 2), 75_000);
    await undo.click();
    await expect.poll(sourceLine, { timeout: 60_000 }).not.toMatch(/fit-content/);
    await expectInApp(page, () => expect.poll(width, { timeout: 20_000 }).toBeGreaterThan(filled - 2), 75_000);
    await undo.click();
    await expect.poll(() => readText(file), { timeout: 60_000 }).toBe(original);
    await expectInApp(page, () => expect.poll(width, { timeout: 20_000 }).toBeCloseTo(glyph, 0), 75_000);
  });
});

// #768: after Apply + hot reload the Width control should show Fill without reselecting the element.
test("#768: the Inspector reads the applied sizing without reselecting", async ({ page }) => {
  // Starts inspa's page and waits out one agent Apply + hot reload: well past the default 30s on a busy runner.
  test.setTimeout(120_000);
  const file = join(app, "src", "layout", "Sidebar.tsx");
  const line = readFileSync(file, "utf8").split("\n").findIndex((l) => l.includes('className="sidebar__chevron"')) + 1;
  const chevron = page.frameLocator(APP_FRAME).locator(".sidebar__chevron");
  const panel = page.getByRole("complementary", { name: "Inspector" });
  await page.goto(inspaUrl);
  await expectInApp(page, () => expect(chevron).toBeVisible({ timeout: 30_000 }));
  await selectInApp(page, chevron, `Sidebar.tsx:${line}`);
  await openPanel(page, "inspector");
  await panel.getByTestId("sizing-width").getByRole("button", { name: "Fill" }).click();
  await apply(page);
  await expect(panel.locator('[data-prop="sizing-width"]')).toHaveAttribute("data-mode", "fill", { timeout: 20_000 });
});

// #1133: an element whose CSS sets no height (the page title h1) reads Height Hug, not Fixed from its px box.
test("#1133: the page title h1 shows Width Fill and Height Hug", async ({ page }) => {
  test.setTimeout(90_000);
  const file = join(app, "src", "layout", "PageHeader.tsx");
  const line = readFileSync(file, "utf8").split("\n").findIndex((l) => l.includes('className="page-header__title"')) + 1;
  expect(line).toBeGreaterThan(0);
  const title = page.frameLocator(APP_FRAME).locator(".page-header__title").first();
  const panel = page.getByRole("complementary", { name: "Inspector" });
  await page.goto(inspaUrl);
  await expectInApp(page, () => expect(title).toBeVisible({ timeout: 30_000 }));
  await selectInApp(page, title, `PageHeader.tsx:${line}`);
  await openPanel(page, "inspector");
  await expect(panel.locator('[data-prop="sizing-width"]')).toHaveAttribute("data-mode", "fill");
  await expect(panel.locator('[data-prop="sizing-height"]')).toHaveAttribute("data-mode", "hug");
});
