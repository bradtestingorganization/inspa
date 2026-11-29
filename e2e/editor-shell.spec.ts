// Playwright project `editor-shell` (derived from this file, see e2e/projects.mjs): the new editor's shell (#312,
// master doc › E00 Editor overhaul and C03 Canvas) on examples/ledgerly, behind its switch:
//   1. `?editor=2` opens @inspa/editor: the canvas fills the window edge to edge, the project island sits 12 px from
//      the top-left corner and the people island 12 px from the top-right; the project island says the project, that
//      its app is running and how many steps the session has.
//   2. The step counter opens History under the project island; Escape closes it and gives focus back. Space presses a
//      focused island button too (the canvas's Space-pan never takes it).
//   3. Settings › New editor is kept in the browser: with it on, `/` opens the new editor; the inspa menu's "Use the
//      classic editor" turns it off and the classic canvas opens again.
//   4. Free frames (#312, part 2): each screen of the layout is a frame with its name and route, the flow's arrows join
//      them, the layout's section is not drawn (no screen groups), and the canvas fits them as they arrive.
//   5. The camera: ⌘/Ctrl + wheel zooms about the pointer, the wheel pans, ⇧1 fits again; Space on a focused Fit fits,
//      a Space-drag with Fit focused pans without pressing it; a press selects a frame.
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

// Three screens in a row, a flow through them, and a section round them that the new canvas leaves out.
const WORKSPACE = {
  schemaVersion: 2,
  screens: [
    { id: "s1", route: "/dashboard", label: "Dashboard", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 },
    { id: "s2", route: "/invoices", label: "Invoices", viewport: "desktop", x: 1440, y: 0, w: 1280, h: 800 },
    { id: "s3", route: "/customers", label: "Customers", viewport: "desktop", x: 2880, y: 0, w: 1280, h: 800 },
  ],
  sections: [{ id: "g1", name: "Billing flow", x: -80, y: -80, w: 4320, h: 960, screens: ["s1", "s2", "s3"] }],
  flows: [{ id: "flow1", name: "Get paid", screens: ["s1", "s2", "s3"] }],
};

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-editor-shell-");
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

async function viewport(page: Page) {
  return page.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }));
}

test("?editor=2: the canvas is the whole window and the two islands sit 12 px from their corners", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL("/?editor=2", baseUrl).toString());
  const editor = page.getByTestId("editor");
  await expect(editor).toBeVisible({ timeout: 30_000 });
  // Nothing of the classic shell.
  await expect(page.getByTestId("canvas-space")).toHaveCount(0);

  const vp = await viewport(page);
  const canvas = await box(page.getByTestId("editor-canvas"));
  expect(canvas).toEqual({ x: 0, y: 0, width: vp.width, height: vp.height });

  const project = page.getByTestId("project-island");
  const people = page.getByTestId("people-island");
  await expect(page.getByTestId("editor-app-state")).toHaveText("Running", { timeout: 30_000 });
  await expect(page.getByTestId("editor-steps")).toHaveAttribute("aria-label", "History, no steps");
  await expect(page.getByTestId("editor-project")).not.toHaveText("");
  const p = await box(project);
  expect(p.x).toBe(12);
  expect(p.y).toBe(12);
  const q = await box(people);
  expect(vp.width - (q.x + q.width)).toBe(12);
  expect(q.y).toBe(12);
  // As drawn in E07 (SH-7, SH-13): both islands are 40 px, a 4 px inset round 32 px buttons.
  expect(p.height).toBe(40);
  expect(q.height).toBe(40);
  await expect(page.getByTestId("editor-handoff")).toHaveText("Send to dev");
});

test("the step counter opens History under the project island; Escape closes it and gives focus back", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL("/?editor=2", baseUrl).toString());
  const counter = page.getByTestId("editor-steps");
  await expect(counter).toBeVisible({ timeout: 30_000 });
  await counter.click();
  const history = page.getByRole("dialog", { name: "History" });
  await expect(history).toBeVisible();
  await expect(page.getByTestId("editor-history-empty")).toBeVisible();
  const h = await box(history);
  expect(h.x).toBe(12);
  expect(h.y).toBe(64);
  await page.keyboard.press("Escape");
  await expect(history).toHaveCount(0);
  await expect(counter).toBeFocused();

  // Space presses a focused island button, as Enter does: the canvas's Space-pan never takes it.
  await expect(counter).toHaveAttribute("aria-expanded", "false");
  await counter.focus();
  await page.keyboard.press("Space");
  await expect(counter).toHaveAttribute("aria-expanded", "true");
  await expect(history).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(history).toHaveCount(0);
});

test("Settings › New editor is kept in the browser, and the inspa menu goes back to the classic editor", async ({ page }) => {
  await page.goto(new URL("/", baseUrl).toString());
  await page.evaluate(() => localStorage.setItem("inspa.editor", "2"));
  await page.goto(new URL("/", baseUrl).toString());
  await expect(page.getByTestId("editor")).toBeVisible({ timeout: 30_000 });
  await page.getByTestId("editor-mark").click();
  await page.getByRole("menuitem", { name: "Use the classic editor" }).click();
  await expect(page.getByTestId("canvas-space")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("editor")).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem("inspa.editor"))).toBe("1");
});

test("frames: one free frame per screen with its name and route, flow arrows between them, and no screen groups", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL("/?editor=2", baseUrl).toString());
  const frames = page.getByTestId("editor-frame");
  await expect(frames).toHaveCount(3, { timeout: 30_000 });
  // The header starts with the name and route; the chips (size, theme, FR-5, FR-6) follow them.
  await expect(page.getByTestId("editor-frame-header")).toContainText(["Dashboard/dashboard", "Invoices/invoices", "Customers/customers"]);
  await expect(page.getByTestId("editor-flow")).toHaveCount(2);
  // The layout's section is not drawn: no screen groups on the new canvas.
  await expect(page.getByText("Billing flow")).toHaveCount(0);

  // Fit on arrival: every frame and its header is inside the window, under the top islands and above the bottom edge.
  const vp = await viewport(page);
  for (const header of await page.getByTestId("editor-frame-header").all()) {
    const h = await box(header);
    expect(h.y).toBeGreaterThanOrEqual(64);
  }
  for (const frame of await frames.all()) {
    const f = await box(frame);
    expect(f.x).toBeGreaterThanOrEqual(0);
    expect(f.x + f.width).toBeLessThanOrEqual(vp.width);
    expect(f.y + f.height).toBeLessThanOrEqual(vp.height);
  }
  // Each connector (E05, FR-12) runs from its dot on one frame's right edge to the next one's left edge: its box is
  // the route plus its 1.5 px stroke, which spills past the edges by up to 3 px on screen.
  const [dash, inv] = [await box(frames.nth(0)), await box(frames.nth(1))];
  const arrow = await box(page.getByTestId("editor-flow").first());
  expect(arrow.x).toBeGreaterThanOrEqual(dash.x + dash.width - 3);
  expect(arrow.x).toBeLessThanOrEqual(dash.x + dash.width + 1);
  expect(arrow.x + arrow.width).toBeLessThanOrEqual(inv.x + 3);
  expect(arrow.x + arrow.width).toBeGreaterThanOrEqual(inv.x - 3);

  // The frames are the live app: the Invoices frame shows the Invoices page. Fit is under 40%, where frames are
  // snapshots or blocks (SH-3, #407): at 100% the middle frame, Invoices, is live.
  await page.keyboard.press("Control+0");
  const invoices = page.frameLocator('iframe[title="Screen Invoices"]');
  await expect(invoices.getByRole("heading", { name: "Invoices" }).first()).toBeVisible({ timeout: 30_000 });
});

test("the camera: ⌘/Ctrl + wheel zooms about the pointer, the wheel pans, ⇧1 fits again; a press selects a frame", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL("/?editor=2", baseUrl).toString());
  const frames = page.getByTestId("editor-frame");
  await expect(frames).toHaveCount(3, { timeout: 30_000 });
  const pct = page.getByTestId("editor-zoom-pct");
  const fitted = await pct.textContent();
  expect(fitted).toMatch(/^\d+%$/);

  // Zoom in about a point on the Invoices frame: that point stays under the pointer.
  const inv0 = await box(frames.nth(1));
  const px = inv0.x + inv0.width * 0.25;
  const py = inv0.y + inv0.height * 0.5;
  await page.mouse.move(px, py);
  await page.keyboard.down("Control");
  await page.mouse.wheel(0, -100);
  await page.keyboard.up("Control");
  await expect(pct).not.toHaveText(fitted!);
  const inv1 = await box(frames.nth(1));
  expect(inv1.width).toBeGreaterThan(inv0.width);
  expect(Math.abs(inv1.x + (inv1.width * (px - inv0.x)) / inv0.width - px)).toBeLessThan(2);

  // The wheel pans.
  await page.mouse.wheel(120, 0);
  await expect.poll(async () => (await box(frames.nth(1))).x).toBeLessThan(inv1.x - 100);

  // ⇧1 fits every frame again.
  await page.keyboard.press("Shift+!");
  await expect(pct).toHaveText(fitted!);

  // Space on the focused Fit button presses it; a Space-drag with Fit still focused pans and does not fit on release.
  const fitButton = page.getByTestId("editor-fit");
  await page.mouse.move(px, py);
  await page.keyboard.down("Control");
  await page.mouse.wheel(0, -100);
  await page.keyboard.up("Control");
  await expect(pct).not.toHaveText(fitted!);
  await fitButton.focus();
  await page.keyboard.press("Space");
  await expect(pct).toHaveText(fitted!);
  await fitButton.click();
  await expect(fitButton).toBeFocused();
  const before = await box(frames.nth(1));
  const vp = await viewport(page);
  await page.mouse.move(vp.width / 2, vp.height - 140);
  await page.keyboard.down("Space");
  await page.mouse.down();
  await page.mouse.move(vp.width / 2 - 150, vp.height - 140, { steps: 5 });
  await page.mouse.up();
  await page.keyboard.up("Space");
  await expect.poll(async () => (await box(frames.nth(1))).x - before.x).toBeLessThan(-140);
  await expect(pct).toHaveText(fitted!);
  // Still panned a beat later: the Space keyup did not press Fit.
  await page.waitForTimeout(200);
  expect((await box(frames.nth(1))).x - before.x).toBeLessThan(-140);
  await page.keyboard.press("Shift+!");

  // A press on a frame selects it; Escape clears it.
  const dashboard = page.getByRole("group", { name: "Dashboard, /dashboard" });
  await dashboard.click();
  await expect(dashboard).toHaveAttribute("data-selected", "");
  await page.keyboard.press("Escape");
  await expect(dashboard).not.toHaveAttribute("data-selected", "");
});
