// Playwright project `editor-panels` (derived from this file, see e2e/projects.mjs): the new editor's rail and the
// Screens panel (#546; master doc › E08 Panels, PN-1 to PN-3; E14 SY-1) on examples/ledgerly:
//   1. The rail shows seven buttons 12 px from the left and 64 px from the top, Flows second (#881). ⌘1 opens Screens
//      and lists every frame (screens in flow order, then the draft) with no Flows section; ⌘1 again closes it, and so
//      does `\` (but not while typing in the search, where `\` and M are just typing). ⌘1 to ⌘7 each open one panel.
//   2. A click on a row flies the camera to that frame and selects it; Find a screen filters the rows and marks the
//      hit.
//   3. Dragging the panel's edge stops at 400 px, and a reload keeps the width and the open panel.
// Screenshots of the open panel in light and dark go to the test's output folder (the polish pass); INSPA_E2E_VIDEO=1
// also records a video of the run.
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

// Three screens listed out of flow order, a flow through them, and one draft.
const WORKSPACE = {
  schemaVersion: 2,
  screens: [
    { id: "s2", route: "/invoices", label: "Invoices", viewport: "desktop", x: 1440, y: 0, w: 1280, h: 800 },
    { id: "s1", route: "/dashboard", label: "Dashboard", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 },
    { id: "s3", route: "/customers", label: "Customers", viewport: "desktop", x: 2880, y: 0, w: 1280, h: 800 },
  ],
  flows: [{ id: "flow1", name: "Get paid", screens: ["s1", "s2", "s3"] }],
  scratch: [{ id: "d1", kind: "draft", name: "Empty state idea", x: 0, y: 1000, w: 640, h: 400, blocks: [] }],
};

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.use({ video: process.env.INSPA_E2E_VIDEO ? { mode: "on", size: { width: 1440, height: 900 } } : "off" });

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-editor-panels-");
  seedWorkspace(app, WORKSPACE);
  const started = await startInspa(app);
  inspa = started.child;
  baseUrl = started.url;
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

async function box(target: Locator) {
  const b = await target.boundingBox();
  if (!b) throw new Error("no box");
  return b;
}

async function open(page: Page) {
  // ledgerly is a repo: answer GET /api/drafts/file (#722) as a repo file, so the editor opens at a repo's depth
  // whatever the demo copy sits in, and no depth change lands mid-run.
  await page.route("**/api/drafts/file", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ repoLinked: true }) }),
  );
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL("/", baseUrl).toString());
  await expect(page.getByTestId("editor-frame")).toHaveCount(4, { timeout: 30_000 });
  return page.getByRole("navigation", { name: "Panels" });
}

const panel = (page: Page) => page.getByTestId("editor-panel");
const rows = (page: Page) => page.getByRole("listbox", { name: "Screens" }).getByRole("option");

test("the rail: seven buttons at 12 / 64; ⌘1 opens Screens with every frame, ⌘1 and \\ close it", async ({ page }) => {
  const rail = await open(page);
  const r = await box(rail);
  expect(r.x).toBe(12);
  expect(r.y).toBe(64);
  expect(r.width).toBe(40);
  const buttons = rail.locator(".v-railcol").getByRole("button");
  await expect(buttons).toHaveCount(7);
  for (const [i, name] of ["Screens", "Flows", "Layers", "Library", "Checks", "Comments", "Decisions"].entries()) {
    await expect(buttons.nth(i)).toHaveAttribute("aria-label", name);
    // SF-5: the name and key show in the kit tooltip (data-tip), not a native title.
    await expect(buttons.nth(i)).toHaveAttribute("data-tip", name);
    await expect(buttons.nth(i)).toHaveAttribute("data-tip-key", `⌘${i + 1}`);
    await expect(buttons.nth(i)).toHaveAttribute("aria-keyshortcuts", `Meta+${i + 1} Control+${i + 1}`);
    await expect(buttons.nth(i)).not.toHaveAttribute("title");
    expect((await box(buttons.nth(i))).height).toBe(32);
  }

  await page.keyboard.press("ControlOrMeta+1");
  await expect(page.getByRole("button", { name: "Screens", exact: true })).toHaveAttribute("aria-expanded", "true");
  await expect(panel(page)).toBeVisible();
  // Screens in flow order (the flow's steps, then the links found in the code; not the order the layout lists them),
  // then the draft.
  await expect(rows(page)).toHaveCount(4);
  expect(await rows(page).evaluateAll((els) => els.map((e) => e.getAttribute("data-frame-id")))).toEqual(["s1", "s2", "s3", "d1"]);
  await expect(page.getByTestId("editor-panel-count")).toHaveText("4");
  // PN-3: no Flows section in Screens; Flows are their own tab (⌘2).
  await expect(panel(page).getByRole("group", { name: "Flows" })).toHaveCount(0);
  await expect(panel(page).getByTestId("flows-row")).toHaveCount(0);
  await expect(panel(page).getByTestId("flows-new")).toHaveCount(0);
  const p = await box(panel(page));
  expect(p.width).toBe(264);
  expect(p.x).toBe(12 + 40);

  await page.keyboard.press("ControlOrMeta+1");
  await expect(page.getByRole("button", { name: "Screens", exact: true })).toHaveAttribute("aria-expanded", "false");
  await expect(panel(page)).toHaveCount(0);

  await page.keyboard.press("ControlOrMeta+1");
  await expect(panel(page)).toBeVisible();
  // In the search, \ and M are typing: the panel stays and the minimap doesn't open.
  const search = page.getByRole("textbox", { name: "Find a screen" });
  await search.click();
  await page.keyboard.type("\\m");
  await expect(search).toHaveValue("\\m");
  await expect(panel(page)).toBeVisible();
  await expect(page.getByTestId("editor-minimap")).toHaveCount(0);
  await search.fill("");
  await search.blur();
  await page.keyboard.press("Backslash");
  await expect(panel(page)).toHaveCount(0);

  // ⌘4 opens Library on its Components tab, with the app's components (ledgerly's Button among them).
  await page.keyboard.press("ControlOrMeta+4");
  await expect(panel(page)).toHaveAttribute("data-panel", "library");
  await expect(page.getByRole("button", { name: "Library", exact: true })).toHaveAttribute("aria-expanded", "true");
  await expect(panel(page).getByTestId("library-tab-components")).toHaveAttribute("aria-pressed", "true");
  await expect(panel(page).locator(`[data-testid="library-card"][data-name="Button"]`)).toBeVisible({ timeout: 15_000 });
});

test("⌘1 to ⌘7 each open one panel, in rail order, and ⌘2 is Flows (#881)", async ({ page }) => {
  await open(page);
  const ids = ["screens", "flows", "layers", "library", "checks", "comments", "decisions"];
  for (const [i, id] of ids.entries()) {
    await page.keyboard.press(`ControlOrMeta+${i + 1}`);
    await expect(panel(page)).toHaveCount(1);
    await expect(panel(page)).toHaveAttribute("data-panel", id);
    await expect(page.getByTestId(`rail-${id}`)).toHaveAttribute("aria-expanded", "true");
    await expect(page.locator(".v-railcol [aria-expanded=true]")).toHaveCount(1);
  }
  await page.keyboard.press("ControlOrMeta+7");
  await expect(panel(page)).toHaveCount(0);
  // The shortcuts sheet says ⌘1 to ⌘7.
  await page.mouse.click(720, 450);
  await page.keyboard.press("?");
  const sheet = page.getByTestId("editor-shortcuts-sheet");
  // ⌘ is Ctrl on Windows and Linux.
  const railRow = sheet.locator(".ed-set-row").filter({ hasText: "Rail panels" });
  await expect(railRow.locator("dd")).toHaveText(/^(⌘|Ctrl\+)1 to (⌘|Ctrl\+)7$/);
  await page.keyboard.press("Escape");
});

test("the Flows panel lists the flow; picking it expands its steps, a step flies to its frame, Play walks it", async ({ page }) => {
  await open(page);
  await page.keyboard.press("ControlOrMeta+2");
  await expect(panel(page)).toHaveAttribute("data-panel", "flows");
  await expect(page.getByTestId("editor-panel-count")).toHaveText("1");
  const row = panel(page).getByTestId("flows-row");
  await expect(row).toHaveCount(1);
  await expect(row).toContainText("Get paid");
  await expect(row).toHaveAttribute("aria-pressed", "false");
  await expect(panel(page).getByTestId("flows-step")).toHaveCount(0);
  await row.click();
  await expect(row).toHaveAttribute("aria-pressed", "true");
  const steps = panel(page).getByTestId("flows-step");
  await expect(steps).toHaveCount(3);
  expect(await steps.evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.frameId))).toEqual(["s1", "s2", "s3"]);
  await expect(steps.nth(1)).toContainText("2");
  // Picked on the canvas: the draft dims, the steps carry their numbers.
  await expect(page.locator("[data-testid=editor-frame][data-dim]")).toHaveCount(1);
  await expect(page.locator('[data-frame="s2"]').getByTestId("editor-step")).toHaveText("2");
  // A step flies to its frame and selects it.
  await steps.nth(2).click();
  await expect(page.getByRole("group", { name: "Customers, /customers" })).toHaveAttribute("data-selected", "");
  // Play walks the flow full-window.
  await panel(page).getByTestId("flows-play").click();
  await expect(page.getByTestId("flow-play")).toBeVisible();
  await expect(page.getByTestId("flow-play-step")).toHaveText("1 of 3 · Dashboard");
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("flow-play")).toHaveCount(0);
  // Picking again puts it down.
  await row.click();
  await expect(page.locator("[data-testid=editor-frame][data-dim]")).toHaveCount(0);
  await expect(panel(page).getByTestId("flows-step")).toHaveCount(0);
});

test("SF-3: a Flows row has its own menu with the row's verbs; ↵ picks, ⇧F10 opens it, Play runs from it, Esc gives focus back", async ({ page }) => {
  await open(page);
  await page.keyboard.press("ControlOrMeta+2");
  const row = panel(page).getByTestId("flows-row");
  await expect(row).toHaveCount(1);
  await row.click({ button: "right" });
  const menu = page.getByTestId("editor-context-menu");
  await expect(menu).toHaveAttribute("data-target", "flows-row");
  await expect(menu).toHaveAccessibleName("Flow menu");
  await expect(menu.getByRole("menuitem")).toHaveText(["Pick↵", "Play", "Report"]);
  expect(await menu.innerText()).not.toMatch(/\b(commit|branch|PR|pull|push|main|merge)\b/i);
  // Typing filters; ↵ runs the item: the same as the row's click.
  await page.keyboard.type("pic");
  await expect(menu.getByRole("menuitem")).toHaveText(["Pick↵"]);
  // The "p" typed into the menu is the menu's: it doesn't also turn on Sketch (P).
  await expect(page.getByTestId("composer-tool-sketch")).toHaveAttribute("aria-checked", "false");
  await page.keyboard.press("Enter");
  await expect(menu).toHaveCount(0);
  await expect(row).toHaveAttribute("aria-pressed", "true");

  // Keyboard only: ⇧F10 on the focused row; Esc closes only the menu and focus goes back to the row.
  await row.focus();
  await page.keyboard.press("Shift+F10");
  await expect(menu).toBeFocused();
  await expect(menu.getByRole("menuitem").first()).toHaveText("Put down↵");
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(row).toBeFocused();
  await expect(panel(page)).toHaveAttribute("data-panel", "flows");

  // Play from the menu walks the flow, as the Play button does.
  await row.click({ button: "right" });
  await menu.getByRole("menuitem", { name: "Play" }).click();
  await expect(page.getByTestId("flow-play-step")).toHaveText("1 of 3 · Dashboard");
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("flow-play")).toHaveCount(0);
});

test("SF-3: a Library card has its own menu with the card's verbs; ⇧F10 opens it, Esc gives focus back, Props and variants opens the detail", async ({
  page,
}) => {
  await open(page);
  await page.keyboard.press("ControlOrMeta+4");
  const card = panel(page).locator(`[data-testid="library-card"][data-name="Button"]`);
  await expect(card).toBeVisible({ timeout: 15_000 });
  await card.click({ button: "right" });
  const menu = page.getByTestId("editor-context-menu");
  await expect(menu).toHaveAttribute("data-target", "library-card");
  await expect(menu).toHaveAccessibleName("Component menu");
  await expect(menu.getByRole("menuitem")).toHaveText(["Insert↵", "Props and variants"]);
  expect(await menu.innerText()).not.toMatch(/\b(commit|branch|PR|pull|push|main|merge)\b/i);
  // The card's i button carries the same name as the menu item.
  await expect(panel(page).getByRole("button", { name: "About Button" })).toHaveAttribute("title", "Props and variants");
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);

  // Keyboard only: ⇧F10 on the focused card; Esc closes only the menu and focus goes back to the card.
  await card.focus();
  await page.keyboard.press("Shift+F10");
  await expect(menu).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(card).toBeFocused();
  await expect(panel(page)).toHaveAttribute("data-panel", "library");

  // Typing filters; ↵ runs the item: Props and variants opens the card's detail, as its i button does.
  await page.keyboard.press("Shift+F10");
  await page.keyboard.type("props");
  await expect(menu.getByRole("menuitem")).toHaveText(["Props and variants"]);
  await page.keyboard.press("Enter");
  await expect(menu).toHaveCount(0);
  await expect(panel(page).getByTestId("library-detail")).toBeVisible();
});

test("a row's click flies to its frame and selects it; Find a screen filters and marks the hit", async ({ page }) => {
  await open(page);
  await page.keyboard.press("ControlOrMeta+1");
  const customers = page.getByRole("group", { name: "Customers, /customers" });
  const before = await box(customers);
  await rows(page).filter({ hasText: "Customers" }).click();
  await expect(customers).toHaveAttribute("data-selected", "");
  await expect(rows(page).filter({ hasText: "Customers" })).toHaveAttribute("aria-selected", "true");
  // The flight ends with the frame centred in the canvas right of the panel.
  const free = { left: 12 + 40 + 264 + 24, right: 1440 - 48 };
  await expect
    .poll(async () => {
      const b = await box(customers);
      return Math.round(b.x + b.width / 2 - (free.left + free.right) / 2);
    })
    .toBe(0);
  expect((await box(customers)).x).not.toBe(before.x);
  expect((await box(customers)).x).toBeGreaterThan(12 + 40 + 264);

  const search = page.getByRole("textbox", { name: "Find a screen" });
  await search.fill("invo");
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page).first().locator("mark")).toHaveText(["Invo", "invo"]);
  await search.fill("nothing like it");
  await expect(panel(page).getByText("No screens match “nothing like it”")).toBeVisible();
});

test("the edge drags the panel to 400 at most, and a reload keeps the width", async ({ page }) => {
  await open(page);
  await page.keyboard.press("ControlOrMeta+1");
  const edge = page.getByRole("separator", { name: "Panel width" });
  const e = await box(edge);
  await page.mouse.move(e.x + e.width / 2, e.y + e.height / 2);
  await page.mouse.down();
  await page.mouse.move(e.x + 100, e.y + 200, { steps: 4 });
  await page.mouse.move(e.x + 300, e.y + 200, { steps: 4 });
  await page.mouse.up();
  await expect(edge).toHaveAttribute("aria-valuenow", "400");
  expect((await box(panel(page))).width).toBe(400);

  await page.reload();
  await expect(page.getByTestId("editor-frame")).toHaveCount(4, { timeout: 30_000 });
  // The open panel survives the reload too (Rail.tsx, `inspa:open-panel`): Screens comes back open at 400, no ⌘1 needed
  // (a ⌘1 here would race the restore and close it).
  await expect(page.getByRole("button", { name: "Screens", exact: true })).toHaveAttribute("aria-expanded", "true");
  await expect(panel(page)).toBeVisible();
  await expect(edge).toHaveAttribute("aria-valuenow", "400");
  expect((await box(panel(page))).width).toBe(400);
  // ⌘1 still closes the restored panel.
  await page.keyboard.press("ControlOrMeta+1");
  await expect(panel(page)).toHaveCount(0);
});

for (const scheme of ["light", "dark"] as const) {
  test(`polish: the open Screens panel, ${scheme}`, async ({ page }, info) => {
    await page.emulateMedia({ colorScheme: scheme });
    await open(page);
    await page.screenshot({ path: info.outputPath(`rail-closed-${scheme}.png`) });
    await page.keyboard.press("ControlOrMeta+1");
    await rows(page).filter({ hasText: "Invoices" }).click();
    await page.getByRole("textbox", { name: "Find a screen" }).fill("in");
    await page.waitForTimeout(700);
    await page.screenshot({ path: info.outputPath(`screens-panel-${scheme}.png`) });
    await page.getByRole("textbox", { name: "Find a screen" }).fill("");
    await page.keyboard.press("ControlOrMeta+4");
    await page.waitForTimeout(300);
    await page.screenshot({ path: info.outputPath(`library-panel-${scheme}.png`) });
    // The Flows tab (#881), with Get paid picked and expanded to its steps.
    await page.keyboard.press("ControlOrMeta+2");
    await page.getByTestId("flows-row").click();
    await page.waitForTimeout(400);
    await page.screenshot({ path: info.outputPath(`flows-panel-${scheme}.png`) });
    await page.getByTestId("flows-row").click();
  });
}

test("no long task over 50 ms while the edge drags or a row's flight runs; popovers draw over the rail", async ({ page }, info) => {
  await open(page);
  await page.evaluate(() => {
    const w = window as unknown as { __long: number[] };
    w.__long = [];
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) w.__long.push(e.duration);
    }).observe({ type: "longtask" });
  });
  await page.keyboard.press("ControlOrMeta+1");
  const edge = page.getByRole("separator", { name: "Panel width" });
  const e = await box(edge);
  await page.mouse.move(e.x + e.width / 2, e.y + 300);
  await page.mouse.down();
  for (let i = 1; i <= 12; i++) await page.mouse.move(e.x + i * 8, e.y + 300);
  await page.mouse.up();
  await rows(page).filter({ hasText: "Customers" }).click();
  await expect(page.getByRole("group", { name: "Customers, /customers" })).toHaveAttribute("data-selected", "");
  await page.waitForTimeout(600);
  const long = await page.evaluate(() => (window as unknown as { __long: number[] }).__long);
  // Timing is noise on CI's loaded runners (INSPA_E2E_SKIP_PERF, as the perf spec): recorded there, asserted locally.
  test.info().annotations.push({ type: "long tasks", description: JSON.stringify(long.map(Math.round)) });
  if (!process.env.INSPA_E2E_SKIP_PERF)
    expect(
      long.filter((d) => d > 50),
      `long tasks ${long.join(", ")}`,
    ).toEqual([]);

  // The island popovers drop over the rail's corner: they draw on top of it, with a panel open or not.
  await page.getByTestId("editor-mark").click();
  const menu = page.getByRole("menu").first();
  await expect(menu).toBeVisible();
  const m = await box(menu);
  const onTop = await page.evaluate(([x, y]) => document.elementFromPoint(x!, y!)?.closest("[role=menu]") != null, [m.x + 20, m.y + m.height - 12]);
  expect(onTop).toBe(true);
  await page.screenshot({ path: info.outputPath("menu-over-rail.png") });
});

test.describe("reduced motion, at 2x", () => {
  test.use({ reducedMotion: "reduce", deviceScaleFactor: 2 });

  test("a row's click moves the camera at once, with no flight", async ({ page }, info) => {
    await open(page);
    await page.keyboard.press("ControlOrMeta+1");
    const customers = page.getByRole("group", { name: "Customers, /customers" });
    await rows(page).filter({ hasText: "Customers" }).click();
    // Two frames later the camera is already where it lands.
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    const b = await box(customers);
    const free = { left: 12 + 40 + 264 + 24, right: 1440 - 48 };
    expect(Math.abs(b.x + b.width / 2 - (free.left + free.right) / 2)).toBeLessThan(1);
    await page.screenshot({ path: info.outputPath("screens-panel-reduced-2x.png") });
  });
});
