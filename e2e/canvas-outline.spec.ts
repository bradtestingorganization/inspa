// Playwright project `canvas-outline` (derived from this file, see e2e/projects.mjs): the canvas home's Screens sidebar (#1365): Add menu, a row's Open and More menu (rename, settings, link, duplicate, delete + Undo), flow rows, keyboard, collapse and remembered width; starts `inspa` itself
//
// E2E for the Screens sidebar (#1365). On a canvas with three screens and a flow:
//   - rows are a flat list and show their viewport;
//   - pointing at a row shows Open and More; the More menu renames (the canvas title follows),
//     opens Settings, starts a Link, duplicates and deletes (the canvas Undo brings it back);
//   - the Flows tab presents a flow; + Flow adds a flow;
//   - the header's Add menu adds a screen from a page and viewport;
//   - keyboard: ↓ moves between rows, F2 renames, Delete deletes, Enter opens the editor;
//   - the sidebar hides and shows, and its width survives a reload.
//
// Runs against a throwaway copy of examples/ledgerly (see edit-loop.spec.ts for why it lives under examples/).
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

let tmp = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

const WORKSPACE = {
  schemaVersion: 1,
  screens: [
    { id: "s1", route: "/dashboard", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 },
    { id: "s2", route: "/invoices", viewport: "desktop", x: 1700, y: 0, w: 1280, h: 800 },
    { id: "s3", route: "/settings", viewport: "phone", x: 3100, y: 0, w: 390, h: 844 },
  ],
  flows: [{ id: "flow1", name: "Pay an invoice", screens: ["s2", "s3"] }],
};

test.beforeAll(async () => {
  test.setTimeout(120_000);
  tmp = makeDemoCopy(".e2e-canvas-outline-");
  seedWorkspace(tmp, WORKSPACE);
  const started = await startInspa(tmp);
  inspa = started.child;
  inspaUrl = started.url;
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (tmp) await removeDir(tmp);
  expect(tmp && existsSync(tmp), `temp dir ${tmp} should be removed`).toBeFalsy();
});

interface Saved {
  screens: Array<{ id: string; route: string; viewport: string; label?: string }>;
  sections?: Array<{ name: string; screens: string[] }>;
  flows?: Array<{ name: string; screens: string[] }>;
}
const saved = (): Saved => {
  try {
    return JSON.parse(readFileSync(join(tmp, ".inspa", "workspace.json"), "utf8")) as Saved;
  } catch {
    return { screens: [] };
  }
};

const outline = (page: Page) => page.getByTestId("canvas-outline");
const screenRow = (page: Page, id: string) => outline(page).locator(`[data-testid="outline-screen"][data-screen="${id}"]`);
/** Point at a row (its actions show), open its More menu and choose an item. */
async function more(page: Page, id: string, item: string) {
  await screenRow(page, id).hover();
  await screenRow(page, id).getByRole("button", { name: /^More actions for/ }).click();
  await page.getByRole("menuitem", { name: item }).click();
  await expect(page.getByRole("menu")).toHaveCount(0);
}

test("the Screens sidebar: Add, row actions, flow rows, keyboard, collapse and width", async ({ page }) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(inspaUrl);
  await expect(page.getByTestId("canvas-home")).toBeVisible({ timeout: 30_000 });
  const screens = page.getByTestId("canvas-screen");
  await expect(screens).toHaveCount(3);

  await test.step("rows: a flat list with the viewport and no section rows", async () => {
    await expect(outline(page).getByTestId("outline-section")).toHaveCount(0);
    await expect(screenRow(page, "s1").getByTestId("outline-viewport")).toHaveText("Desktop");
    await expect(screenRow(page, "s3").getByTestId("outline-viewport")).toHaveText("Phone");
    // Flows are their own tab.
    await outline(page).getByRole("tab", { name: "Flows" }).click();
    await expect(outline(page).getByTestId("flows-panel").getByTestId("flow")).toHaveAttribute("data-name", "Pay an invoice");
    await outline(page).getByRole("tab", { name: "Screens" }).click();
    await test.info().attach("screens-sidebar-1280.png", { body: await page.screenshot(), contentType: "image/png" });
    // INSPA_E2E_SHOT_DIR=<dir> also writes the screenshot there (for a ticket or a PR).
    if (process.env.INSPA_E2E_SHOT_DIR) await page.screenshot({ path: join(process.env.INSPA_E2E_SHOT_DIR, "screens-sidebar-1280.png") });
  });

  await test.step("a row's actions show when you point at it: More → Rename renames the screen on the canvas", async () => {
    const row = screenRow(page, "s1");
    await expect(row.getByRole("button", { name: "Open /dashboard" })).toBeHidden();
    await row.hover();
    await expect(row.getByRole("button", { name: "Open /dashboard" })).toBeVisible();
    await row.getByRole("button", { name: "More actions for /dashboard" }).click();
    await expect(page.getByRole("menuitem")).toHaveText([/^Rename/, "Settings", "Link to the next screen", "Duplicate", "Delete"]);
    // Delete is the danger item.
    await expect(page.getByRole("menuitem", { name: "Delete" })).toHaveAttribute("data-danger", "");
    await page.getByRole("menuitem", { name: /^Rename/ }).click();
    const field = outline(page).getByLabel("Screen name");
    await expect(field).toBeFocused();
    await field.fill("Home");
    await field.press("Enter");
    await expect(row).toContainText("Home");
    await expect(page.locator('[data-testid="canvas-screen"][data-screen="s1"]').getByTestId("canvas-screen-title")).toContainText("Home");
    await expect.poll(() => saved().screens.find((s) => s.id === "s1")?.label, { timeout: 10_000 }).toBe("Home");
  });

  await test.step("More → Settings, Link to the next screen, Duplicate, Delete; the canvas Undo restores", async () => {
    await more(page, "s1", "Settings");
    await expect(page.getByRole("complementary", { name: "Screen settings" })).toBeVisible();
    await page.getByRole("complementary", { name: "Screen settings" }).getByRole("button", { name: "Close" }).click();

    await more(page, "s1", "Link to the next screen");
    await expect(page.getByTestId("canvas-linking")).toContainText("Home");
    // "Esc cancels", wherever focus is: here it is on the outline row's More trigger, outside the canvas space (#15).
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("canvas-linking")).toHaveCount(0);
    // Link from the screen header's ⋯ menu closes the menu, and one Esc cancels the Link (QA on #90).
    const header = page.locator('[data-testid="canvas-screen"][data-screen="s1"]');
    await header.hover();
    await page.getByTestId("screen-more-s1").click();
    await header.getByRole("button", { name: "Link Home to the next screen" }).click();
    await expect(page.getByTestId("canvas-linking")).toContainText("Home");
    await expect(page.getByTestId("screen-more-s1")).toHaveAttribute("aria-expanded", "false");
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("canvas-linking")).toHaveCount(0);

    await more(page, "s1", "Duplicate");
    await expect(screens).toHaveCount(4);
    await expect.poll(() => saved().screens.length, { timeout: 10_000 }).toBe(4);
    const copy = saved().screens.find((s) => s.label === "Home copy")!;
    expect(copy).toBeTruthy();

    await more(page, copy.id, "Delete");
    await expect(screens).toHaveCount(3);
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    await expect(screens).toHaveCount(4);
    await more(page, copy.id, "Delete");
    await expect(screens).toHaveCount(3);
    await expect.poll(() => saved().screens.length, { timeout: 10_000 }).toBe(3);
  });

  await test.step("flows: Present from the Flows tab, + Flow adds one", async () => {
    await outline(page).getByRole("tab", { name: "Flows" }).click();
    await outline(page).getByRole("button", { name: "Present Pay an invoice" }).click();
    await expect(page.getByTestId("present")).toBeVisible();
    await expect(page.getByTestId("present-indicator")).toHaveText("1 / 2 · /invoices");
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("present")).toHaveCount(0);

    await outline(page).getByRole("button", { name: "+ Flow" }).click();
    await expect(outline(page).getByTestId("flows-panel").getByTestId("flow")).toHaveCount(2);
    await expect.poll(() => saved().flows?.length, { timeout: 10_000 }).toBe(2);
    await outline(page).getByRole("tab", { name: "Screens" }).click();
  });

  await test.step("Add: a screen from a page and viewport", async () => {
    await outline(page).getByRole("button", { name: "Add to the canvas" }).click();
    await expect(page.getByRole("menuitem")).toHaveText(["Screen from a page…", "All pages", "New screen…"]);
    await page.getByRole("menuitem", { name: "Screen from a page…" }).click();
    const form = outline(page).getByRole("form", { name: "Add a screen from a page" });
    await form.getByRole("combobox", { name: "Page for the screen" }).click();
    await page.getByRole("option", { name: "/customers", exact: true }).click();
    // Resolution presets: the device type, then the preset (the iPad is the tablet class's default size).
    await form.getByRole("button", { name: /^Viewport for the screen/ }).click();
    await page.getByRole("group", { name: "Viewport for the screen presets" }).getByRole("button", { name: "iPad 768×1024" }).click();
    await form.getByRole("button", { name: "Add screen" }).click();
    await expect(screens).toHaveCount(4);
    await expect.poll(() => saved().screens.find((s) => s.route === "/customers")?.viewport, { timeout: 10_000 }).toBe("tablet");
    await form.getByRole("button", { name: "Close this form" }).click();
    await expect(form).toHaveCount(0);
  });

  await test.step("keyboard: ↓ moves between rows, F2 renames, Delete deletes, Enter opens the editor", async () => {
    const first = screenRow(page, "s1").locator("[data-outline-row]");
    await first.focus();
    await page.keyboard.press("ArrowDown");
    await expect(screenRow(page, "s2").locator("[data-outline-row]")).toBeFocused();
    // The new /customers screen sits last.
    await page.keyboard.press("End");
    const customers = saved().screens.find((s) => s.route === "/customers")!;
    await expect(screenRow(page, customers.id).locator("[data-outline-row]")).toBeFocused();
    await page.keyboard.press("F2");
    const field = outline(page).getByLabel("Screen name");
    await expect(field).toBeFocused();
    await field.fill("Clients");
    await field.press("Enter");
    await expect(screenRow(page, customers.id).locator("[data-outline-row]")).toBeFocused();
    await expect(screenRow(page, customers.id)).toContainText("Clients");
    await page.keyboard.press("Delete");
    await expect(screens).toHaveCount(3);
    await expect(outline(page).locator("[data-outline-row]:focus")).toHaveCount(1);

    await first.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("canvas-home")).toHaveCount(0);
    await expect(page.getByRole("button", { name: /back to the canvas$/i })).toBeVisible({ timeout: 30_000 });
    await page.getByRole("button", { name: /back to the canvas$/i }).click();
    await expect(page.getByTestId("canvas-home")).toBeVisible();
  });

  await test.step("it hides and shows, and its width survives a reload", async () => {
    const edge = outline(page).getByRole("separator", { name: "Resize screens sidebar" });
    const before = (await outline(page).boundingBox())!.width;
    await edge.focus();
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
    expect((await outline(page).boundingBox())!.width).toBe(before + 32);
    await page.getByRole("button", { name: "Hide screens sidebar" }).click();
    await expect(outline(page)).toHaveCount(0);
    await page.reload();
    await expect(page.getByTestId("canvas-home")).toBeVisible({ timeout: 30_000 });
    await expect(outline(page)).toHaveCount(0);
    await page.getByRole("button", { name: "Show screens sidebar" }).click();
    expect((await outline(page).boundingBox())!.width).toBe(before + 32);
    await page.getByTestId("canvas-space").focus();
    await page.keyboard.press("[");
    await expect(outline(page)).toHaveCount(0);
    await page.keyboard.press("[");
    await expect(outline(page)).toBeVisible();
  });
});
