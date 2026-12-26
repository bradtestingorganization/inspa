// Designs in the editor, on a copy of examples/ledgerly with INSPA_AGENT=fake: the first change starts a design and the
// user's folder stays as it was; History goes back to an earlier point; the menu makes and switches designs without
// mixing them; Compare; picking pages; one page open alone.
import type { ChildProcess } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { git, killTree, makeDemoCopy, removeDir, startInspa } from "./helpers";

test.describe.configure({ mode: "serial" });
test.setTimeout(120_000);

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.beforeAll(async () => {
  app = makeDemoCopy(".e2e-editor-designs-");
  const started = await startInspa(app);
  inspa = started.child;
  baseUrl = started.url;
});
test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
});

const crumb = (page: Page) => page.getByTestId("editor-session");
const frame = (page: Page, name: string) => page.locator(`[data-testid="editor-frame"][aria-label^="${name},"]`);
const heading = (page: Page) => frame(page, "Invoices").locator("iframe.ed-app").contentFrame().locator("h1").first();
const inDesign = (slug: string) => readFileSync(join(app, ".inspa/worktrees/designs", slug, "src/billing/InvoicesPage.tsx"), "utf8");
const row = (page: Page, name: string) => page.locator(`[data-testid="screens-row"][title^="${name} ·"]`);

async function open(page: Page, design: string) {
  await page.addInitScript(() => localStorage.setItem("inspa.editor.welcomed", "1"));
  await page.goto(baseUrl);
  await expect(frame(page, "Invoices")).toBeVisible({ timeout: 60_000 });
  await expect(crumb(page)).toHaveText(design, { timeout: 30_000 });
}

test("the first change starts a design, and the folder stays as it was", async ({ page }) => {
  await open(page, "Original app");
  await page.getByTestId("rail-screens").click();
  await row(page, "Invoices").dblclick();
  await expect(heading(page)).toHaveText("Invoices", { timeout: 30_000 });
  for (const words of ["First words", "Second words"]) {
    await page.keyboard.press("e");
    // The page shows before it can be edited: double-click until it takes.
    await expect(async () => {
      await heading(page).dblclick();
      await expect(heading(page)).toHaveAttribute("contenteditable", /.*/, { timeout: 3000 });
    }).toPass({ timeout: 40_000 });
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.type(words);
    await page.keyboard.press("Enter");
    await expect(crumb(page)).toHaveText("New design", { timeout: 60_000 });
    await expect.poll(() => inDesign("new-design"), { timeout: 30_000 }).toContain(words);
    await expect(heading(page)).toHaveText(words, { timeout: 30_000 });
  }
  expect(git(app, "status", "--short")).toBe("");
});

test("History shows an earlier point, and goes back to it in one new step", async ({ page }) => {
  await open(page, "New design");
  await page.getByTestId("rail-history").click();
  const steps = page.getByTestId("history-entry");
  await expect(steps).toHaveCount(3);
  await expect(steps.last()).toContainText("Design created");
  await steps.nth(1).click();
  await expect(page.getByTestId("history-viewing")).toContainText("You're looking at");
  await page.getByTestId("history-back-to-now").click();
  await expect(page.getByTestId("history-viewing")).toHaveCount(0);
  // With another page open alone, a step opens the page it changed.
  await page.getByTestId("rail-screens").click();
  await row(page, "Customers").dblclick();
  await expect(frame(page, "Customers")).toHaveAttribute("data-focused", "");
  await page.getByTestId("rail-history").click();
  await steps.nth(1).click();
  await expect(frame(page, "Invoices")).toHaveAttribute("data-focused", "");
  await page.getByTestId("history-back-to-now").click();
  await expect(frame(page, "Invoices")).toHaveAttribute("data-focused", "");
  await page.getByTestId("open-page-back").click();
  await expect(page.locator("[data-focused]")).toHaveCount(0);
  await steps.nth(1).click();
  await page.getByTestId("history-banner-restore").click();
  await expect(steps).toHaveCount(4, { timeout: 30_000 });
  await expect.poll(() => inDesign("new-design")).toContain("First words");
  await page.getByTestId("rail-screens").click();
  await expect(page.getByTestId("screens-changed")).toHaveCount(1);
});

test("a design of picked pages opens with only those pages; switching mixes nothing; Compare shows both", async ({ page }) => {
  await open(page, "New design");
  const all = await page.getByTestId("editor-frame").count();
  await page.getByTestId("rail-screens").click();
  await row(page, "Customers").click();
  await row(page, "Invoices").click({ modifiers: ["Shift"] });
  await page.getByTestId("pick-design").click();
  await page.getByTestId("new-design-name").fill("Shorter list");
  await page.getByRole("button", { name: "Create design" }).click();
  await expect(crumb(page)).toHaveText("Shorter list", { timeout: 90_000 });
  await expect(page.getByTestId("editor-frame")).toHaveCount(2);
  await crumb(page).click();
  await page.locator('[data-design="new-design"]').click();
  await expect(crumb(page)).toHaveText("New design", { timeout: 60_000 });
  await expect(page.getByTestId("editor-frame")).toHaveCount(all);
  expect(inDesign("shorter-list")).not.toContain("First words");
  await page.getByTestId("editor-compare").click();
  await expect(page.getByTestId("compare-side")).toHaveCount(2);
  const rows = page.getByTestId("compare-list").locator("tbody tr");
  await expect(rows).toHaveCount(1, { timeout: 30_000 });
  await expect(rows).toContainText("HeadingAs it wasFirst words");
  await expect(rows.getByRole("button")).toHaveCount(0); // the original app takes no changes
  // Copied to the other design, it is no difference any more.
  await page.getByRole("combobox", { name: "Design" }).first().selectOption({ label: "Shorter list" });
  await rows.getByRole("button", { name: "Copy to Shorter list" }).click();
  await expect(page.getByTestId("compare-list")).toContainText("is the same in both", { timeout: 30_000 });
  expect(inDesign("shorter-list")).toContain("First words");
  expect(git(app, "status", "--short")).toBe("");
});

test("pages are picked with their checkboxes, and one opens alone while the others stop loading", async ({ page }) => {
  await open(page, "New design");
  await page.getByTestId("rail-screens").click();
  await row(page, "Invoices").click();
  await expect(page.getByTestId("pick-bar")).toHaveCount(0); // one page has its own header for that
  await expect(page.getByTestId("editor-frame-pick")).toHaveCount(0);
  await row(page, "Customers").click({ modifiers: ["Shift"] });
  await expect(page.getByTestId("pick-bar")).toContainText("2 pages");
  await expect(page.locator('[data-testid="editor-frame-pick"][aria-checked="true"]')).toHaveCount(2);
  await page.getByTestId("pick-clear").click();
  await row(page, "Invoices").dblclick();
  await expect(page.getByTestId("open-page-bar")).toBeVisible();
  await expect(page.locator("iframe.ed-app")).toHaveCount(1);
  // A click beside the page lets go of the element, and the page stays open.
  const source = page.getByTestId("editor-inspector-src").filter({ hasText: /:\d+/ });
  await page.keyboard.press("e");
  await expect(async () => {
    await heading(page).click({ timeout: 3000 });
    await expect(source).toBeVisible({ timeout: 2000 });
  }).toPass({ timeout: 40_000 });
  const canvas = (await page.getByTestId("editor-canvas").boundingBox())!;
  const below = (await frame(page, "Invoices").boundingBox())!;
  await page.mouse.click(below.x + 20, (below.y + below.height + canvas.y + canvas.height) / 2);
  await expect(source).toHaveCount(0);
  await expect(page.getByTestId("open-page-bar")).toBeVisible();
  const size = page.getByTestId("open-page-size");
  await expect(size).toHaveText("Desktop1280 × 800");
  await size.click();
  await page.getByTestId("open-page-size-menu").getByRole("menuitemradio", { name: "Phone 390 × 844" }).click();
  await expect(size).toHaveText("Phone390 × 844");
  await size.click();
  await page.getByTestId("open-page-w").fill("1920");
  await page.getByTestId("open-page-w").press("Enter");
  await expect.poll(async () => (await frame(page, "Invoices").getAttribute("style")) ?? "").toContain("width: 1920px");
  await expect(size).toHaveText("Custom1920 × 844");
  // The first Esc is the menu's, the next one the page's.
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("open-page-size-menu")).toHaveCount(0);
  await expect(page.getByTestId("open-page-bar")).toBeVisible();
  await page.getByTestId("open-page-back").click();
  await expect(page.getByTestId("open-page-bar")).toHaveCount(0);
});

test("a page taken off the canvas is listed under the others, and a click puts it back", async ({ page }) => {
  await open(page, "New design");
  await page.getByTestId("rail-screens").click();
  await row(page, "Customers").click();
  await page.keyboard.press("Delete");
  await expect(row(page, "Customers")).toHaveCount(0);
  await page.locator('[data-testid="screens-add"][data-route="/customers"]').click();
  await expect(row(page, "Customers")).toHaveCount(1);
  await expect(frame(page, "Customers")).toBeInViewport();
});

test("an undo while the new design's page is still loading shows on that page", async ({ page }) => {
  await open(page, "New design");
  await crumb(page).click();
  await page.locator('[data-design="original"]').click();
  await expect(crumb(page)).toHaveText("Original app", { timeout: 60_000 });
  await page.getByTestId("rail-screens").click();
  await row(page, "Invoices").dblclick();
  await expect(heading(page)).toHaveText("Invoices", { timeout: 30_000 });
  await page.keyboard.press("e");
  await expect(async () => {
    await heading(page).dblclick();
    await expect(heading(page)).toHaveAttribute("contenteditable", /.*/, { timeout: 3000 });
  }).toPass({ timeout: 40_000 });
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("Third words");
  // A slow start: the design's page has been sent the code with the change, and runs it only once the undo is done.
  let release = () => {};
  const undone = new Promise<void>((resolve) => (release = resolve));
  const sent = page.waitForEvent("console", { predicate: (m) => m.text() === "sent", timeout: 60_000 });
  await page.route(/InvoicesPage\.tsx/, async (route) => {
    const response = await route.fetch();
    if ((await response.text()).includes("Third words")) {
      await page.evaluate(() => console.log("sent"));
      await undone;
    }
    await route.fulfill({ response });
  });
  await page.keyboard.press("Enter");
  await sent;
  await page.keyboard.press("ControlOrMeta+z");
  await expect(page.getByTestId("editor-toast").filter({ hasText: "Undid" })).toBeVisible({ timeout: 30_000 });
  release();
  await expect(page.locator("iframe.ed-held")).toHaveCount(0, { timeout: 30_000 });
  await expect(heading(page)).toHaveText("Invoices", { timeout: 30_000 });
});
