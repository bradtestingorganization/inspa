// One undo (issues 1926 to 1929) on examples/ledgerly with the fake agent: ⌘Z takes back the last thing you did, whatever
// it was (a page moved on the canvas, a hand edit, a drawing, a chat's change), and ⌘⇧Z brings each back in turn. A change
// made after an undo keeps what was undone in History, a save from your own editor never blocks an undo, and what a
// toast's Undo offered still works from the keys once the toast is gone.
import type { ChildProcess } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { designDir, killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

const WORKSPACE = {
  schemaVersion: 2,
  screens: [
    { id: "s1", route: "/invoices", label: "Invoices", viewport: "custom", x: 0, y: 0, w: 900, h: 640 },
    { id: "s2", route: "/dashboard", label: "Dashboard", viewport: "custom", x: 1000, y: 0, w: 420, h: 640 },
  ],
  sections: [],
  flows: [],
};
const CSS = "src/components/Button.css";
const TABLE = "src/billing/InvoiceTable.tsx";

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.use({ actionTimeout: 20_000 });
test.beforeEach(async ({ page }) => {
  test.setTimeout(240_000);
  app = makeDemoCopy(".e2e-undo-order-");
  seedWorkspace(app, WORKSPACE);
  const started = await startInspa(app);
  inspa = started.child;
  baseUrl = started.url;
  await page.addInitScript(() => localStorage.setItem("inspa.editor.welcomed", "1"));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL("/", baseUrl).toString());
  await expect(page.locator(`[data-frame="s1"] iframe.ed-app`)).toHaveAttribute("data-loaded", "", { timeout: 60_000 });
  await expect(page.getByTestId("editor-pages-bar")).toBeVisible({ timeout: 15_000 });
});
test.afterEach(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
});

const source = (file: string) => {
  try {
    return readFileSync(join(designDir(app), file), "utf8").replace(/\r\n/g, "\n");
  } catch {
    return ""; // no design yet
  }
};
const layers = (page: Page) => page.locator("[data-layer]");
const bold = () => /\.button-new-invoice \{[^}]*font-weight: 700/.test(source(CSS));
/** Where a page is on the canvas, whatever the zoom. */
const place = (page: Page, id: string) =>
  page.locator(`[data-frame="${id}"]`).evaluate((el: HTMLElement) => ({ x: Math.round(parseFloat(el.style.left)), y: Math.round(parseFloat(el.style.top)) }));

/** The keys go to the canvas, not to a field or a page's own app. */
const canvasKeys = (page: Page) => page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
async function undo(page: Page) {
  await canvasKeys(page);
  await page.keyboard.press("ControlOrMeta+z");
}
async function redo(page: Page) {
  await canvasKeys(page);
  await page.keyboard.press("ControlOrMeta+Shift+z");
}

async function drag(page: Page, a: [number, number], b: [number, number]) {
  await page.mouse.move(...a);
  await page.mouse.down();
  await page.mouse.move((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, { steps: 4 });
  await page.mouse.move(...b, { steps: 4 });
  await page.mouse.up();
}

/** Moves a page down by its header. */
async function moveFrame(page: Page, id: string) {
  const h = (await page.locator(`[data-frame="${id}"]`).getByTestId("editor-frame-header").boundingBox())!;
  await drag(page, [h.x + 24, h.y + 10], [h.x + 24, h.y + 70]);
  await expect.poll(async () => (await place(page, id)).y).toBeGreaterThan(0);
}

async function draw(page: Page, dx = 0) {
  await canvasKeys(page);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await page.keyboard.press("v");
  const n = await layers(page).count();
  const f = (await page.locator('[data-frame="s1"]').boundingBox())!;
  await page.keyboard.press("r");
  await expect(page.getByTestId("editor-canvas")).toHaveAttribute("data-draw", "rect");
  await drag(page, [f.x + 20 + dx, f.y + f.height + 25], [f.x + 80 + dx, f.y + f.height + 60]);
  await expect(layers(page)).toHaveCount(n + 1);
}

/** Picks what the page shows as `name`, in Edit. */
async function pick(page: Page, name: string, css: string) {
  const el = page.frameLocator(`[data-frame="s1"] iframe.ed-app`).locator(css, { hasText: name }).first();
  await expect(page.getByTestId("editor-overlay")).toHaveAttribute("data-boxes", /[1-9]/, { timeout: 30_000 });
  await expect(async () => {
    await page.keyboard.press("Escape");
    await page.keyboard.press("e");
    await el.click({ modifiers: ["ControlOrMeta"], timeout: 5000 });
    await expect(page.getByTestId("editor-inspector-name")).toBeVisible({ timeout: 3000 });
  }).toPass({ timeout: 40_000 });
}

async function makeBold(page: Page) {
  await pick(page, "New invoice", "button");
  await page.getByTestId("editor-design-weight-700").click();
}

async function ask(page: Page, text: string) {
  await pick(page, "Status", "th");
  await page.getByTestId("composer-input").fill(text);
  await page.keyboard.press("Enter");
  await expect(
    page
      .getByTestId("chat-entry")
      .filter({ hasText: text })
      .getByTestId("chat-changes"),
  ).toBeVisible({ timeout: 90_000 });
}

test("⌘Z takes back the last thing done, whatever it was, and ⌘⇧Z brings each back", async ({ page }) => {
  const home = await place(page, "s2");
  await moveFrame(page, "s2");
  const moved = await place(page, "s2");
  expect(moved.y).toBeGreaterThan(home.y);
  await makeBold(page);
  await expect.poll(bold, { timeout: 60_000 }).toBe(true);
  await draw(page);
  const before = source(TABLE);
  await ask(page, "Make this louder");
  const after = source(TABLE);
  expect(after).not.toBe(before);

  const now = async () => ({ chat: source(TABLE) === after, drawn: await layers(page).count(), bold: bold(), moved: (await place(page, "s2")).y !== home.y });
  const is = (want: Awaited<ReturnType<typeof now>>) => expect.poll(now, { timeout: 30_000 }).toEqual(want);
  const states = [
    { chat: true, drawn: 1, bold: true, moved: true },
    { chat: false, drawn: 1, bold: true, moved: true },
    { chat: false, drawn: 0, bold: true, moved: true },
    { chat: false, drawn: 0, bold: false, moved: true },
    { chat: false, drawn: 0, bold: false, moved: false },
  ];
  await is(states[0]!);
  for (const s of states.slice(1)) {
    await undo(page);
    await is(s);
  }
  for (const s of states.slice(0, -1).reverse()) {
    await redo(page);
    await is(s);
  }
  expect(await place(page, "s2")).toEqual(moved);
});

test("⌘Z right after a hand edit takes that edit back, not the page moved before it", async ({ page }) => {
  await moveFrame(page, "s2");
  const moved = await place(page, "s2");
  await makeBold(page);
  await undo(page); // before the edit is saved
  await expect(page.getByTestId("editor-your-edits")).toContainText("No changes yet", { timeout: 60_000 });
  await expect.poll(bold, { timeout: 30_000 }).toBe(false);
  expect(await place(page, "s2")).toEqual(moved);
});

test("a change made after an undo keeps the undone one in History, and going back to it works", async ({ page }) => {
  const before = source(TABLE);
  await ask(page, "Make this louder");
  const after = source(TABLE);
  await undo(page);
  await expect.poll(() => source(TABLE), { timeout: 30_000 }).not.toBe(after);
  await makeBold(page);
  await expect.poll(bold, { timeout: 60_000 }).toBe(true);
  expect(source(TABLE)).toBe(before || source(TABLE));

  await canvasKeys(page);
  await page.keyboard.press("Shift+H");
  await expect(page.getByTestId("history-entry").filter({ hasText: /weight|bold/i }).first()).toBeVisible({ timeout: 30_000 });
  const row = page.getByTestId("history-entry").filter({ hasText: "Make this louder" });
  await expect(row).toContainText("undone");
  await row.click();
  await page.getByTestId("history-banner-restore").click();
  await expect.poll(() => source(TABLE), { timeout: 30_000 }).toBe(after);
  await expect.poll(bold).toBe(false);
  await undo(page);
  await expect.poll(bold, { timeout: 30_000 }).toBe(true);
  expect(source(TABLE)).not.toBe(after);
});

test("a file saved in your own editor never blocks ⌘Z, and keeps what you saved", async ({ page }) => {
  await ask(page, "Make this louder");
  const after = source(TABLE);
  writeFileSync(join(designDir(app), TABLE), `${after}\n// mine\n`);
  await undo(page);
  await expect.poll(() => source(TABLE), { timeout: 30_000 }).toMatch(/\n\/\/ mine\n$/);
  await expect.poll(() => source(TABLE).replace("\n// mine\n", ""), { timeout: 30_000 }).not.toBe(after);
  await redo(page);
  await expect.poll(() => source(TABLE), { timeout: 30_000 }).toBe(`${after}\n// mine\n`);
});

test("a page taken off the canvas comes back with ⌘Z after its toast is gone", async ({ page }) => {
  await page.locator('[data-frame="s2"]').getByTestId("editor-frame-header").locator("b").click();
  await page.keyboard.press("Delete");
  await expect(page.locator('[data-frame="s2"]')).toHaveCount(0);
  const toast = page.getByText("Removed from canvas");
  await expect(toast).toBeVisible();
  await expect(toast).toHaveCount(0, { timeout: 20_000 });
  await undo(page);
  await expect(page.locator('[data-frame="s2"]')).toHaveCount(1);
  await redo(page);
  await expect(page.locator('[data-frame="s2"]')).toHaveCount(0);
});
