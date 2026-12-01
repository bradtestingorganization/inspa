// Playwright project `editor-draw` (derived from this file, see e2e/projects.mjs): drawing on a draft (master doc ›
// E16 "Draw anywhere", DR-2, DR-7), in the editor over the real daemon on examples/ledgerly:
//   1. a blank draft is a surface you draw on, drawn by the draft host (a sandboxed iframe) from the scene: no dashed
//      "drag components here" area and no Draft chip;
//   2. the toolbar and the keys V F R O L ⇧L T N pick a tool; a drag draws a rectangle, an ellipse, a frame, a line and a
//      note as one scene op each; Text takes typing;
//   3. the host iframe is never reloaded while drawing, a draw is one undo step (⌘Z, ⇧⌘Z), Move selects and drags, and
//      Delete removes the selection;
//   4. nothing is written into the project's files while drawing.
import type { ChildProcess } from "node:child_process";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { expect, test, type FrameLocator, type Locator, type Page } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";
let gitBefore = "";

const git = (args: string[]) => {
  try {
    return execFileSync("git", args, { cwd: app, encoding: "utf8" });
  } catch {
    return "";
  }
};

test.beforeAll(async ({ request }) => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-editor-draw-");
  seedWorkspace(app, {
    schemaVersion: 2,
    screens: [{ id: "s1", route: "/invoices", label: "Invoices", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 }],
    flows: [],
    blankDrafts: [{ id: "d1", draft: "sketch", x: 1400, y: 0, w: 800, h: 600, items: [] }],
  });
  gitBefore = git(["status", "--porcelain"]);
  const started = await startInspa(app);
  inspa = started.child;
  baseUrl = started.url;
  const made = await request.post(new URL("/api/drafts/blank", baseUrl).toString(), {
    headers: { origin: new URL(baseUrl).origin },
    data: { name: "sketch" },
  });
  expect(made.status(), await made.text()).toBe(200);
  gitBefore = git(["status", "--porcelain"]);
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

async function open(page: Page): Promise<{ canvas: Locator; host: FrameLocator; layers: Locator; surface: Locator }> {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL("/", baseUrl).toString());
  await expect(page.getByTestId("editor-rail")).toBeVisible({ timeout: 30_000 });
  const canvas = page.locator('[data-frame="bd:d1"]').getByTestId("editor-draft-canvas");
  await expect(canvas).toHaveCount(1, { timeout: 30_000 });
  const host = canvas.frameLocator("iframe");
  // The host page has loaded once its (empty) scene root is there.
  await expect(host.locator("[data-scene]")).toHaveCount(1, { timeout: 30_000 });
  return { canvas, host, layers: host.locator("[data-layer]"), surface: canvas.locator(".ed-dc-surface") };
}

/** Drag on the surface from (x0, y0) to (x1, y1), in fractions of its size. */
async function dragOn(page: Page, surface: Locator, [x0, y0]: [number, number], [x1, y1]: [number, number]) {
  const b = (await surface.boundingBox())!;
  await page.mouse.move(b.x + b.width * x0, b.y + b.height * y0);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width * ((x0 + x1) / 2), b.y + b.height * ((y0 + y1) / 2), { steps: 4 });
  await page.mouse.move(b.x + b.width * x1, b.y + b.height * y1, { steps: 4 });
  await page.mouse.up();
}

test("a draft is a surface you draw on: no dashed area and no Draft chip", async ({ page }, info) => {
  test.setTimeout(120_000);
  const { canvas } = await open(page);
  const frame = page.locator('[data-frame="bd:d1"]');
  await expect(frame.getByTestId("editor-frame-draft")).toHaveCount(0);
  await expect(frame.getByTestId("editor-frame-draft-empty")).toHaveCount(0);
  await expect(canvas.getByRole("toolbar", { name: "Draw tools" }).getByRole("button")).toHaveCount(8);
  expect(await canvas.locator("iframe").getAttribute("sandbox")).toBe("allow-scripts");
  await info.attach("draft-empty.png", { body: await page.screenshot(), contentType: "image/png" });
});

test("tools draw one scene op each, in the host, with no reload and no files written", async ({ page }, info) => {
  test.setTimeout(120_000);
  const { canvas, host, layers, surface } = await open(page);
  // Count the host page's loads: it loads once, and drawing never loads it again.
  let loads = 0;
  page.on("framenavigated", (f) => f.url().endsWith("/draft-host.html") && loads++);
  const frameHandle = await canvas.locator("iframe").elementHandle();

  await canvas.getByRole("button", { name: "Frame (F)" }).click();
  await dragOn(page, surface, [0.08, 0.1], [0.6, 0.7]);
  await expect(layers).toHaveCount(1);
  await expect(host.locator('[data-kind="frame"]')).toHaveCount(1);

  // The keys pick tools too: R draws a rectangle inside the frame, O an ellipse.
  await surface.click({ position: { x: 4, y: 4 } }); // a click on the surface focuses the draft, so its keys work
  await page.keyboard.press("r");
  await dragOn(page, surface, [0.12, 0.2], [0.3, 0.4]);
  await expect(host.locator('[data-kind="rect"]')).toHaveCount(1);
  await page.keyboard.press("o");
  await dragOn(page, surface, [0.35, 0.2], [0.5, 0.4]);
  await expect(host.locator('[data-kind="ellipse"]')).toHaveCount(1);
  await page.keyboard.press("l");
  await dragOn(page, surface, [0.12, 0.5], [0.5, 0.6]);
  await expect(host.locator('[data-kind="line"]')).toHaveCount(1);
  await page.keyboard.press("Shift+L");
  await dragOn(page, surface, [0.12, 0.62], [0.5, 0.66]);
  await expect(host.locator('[data-kind="arrow"]')).toHaveCount(1);

  // A note off the frame is canvas-only; typing sets its text.
  await page.keyboard.press("n");
  await dragOn(page, surface, [0.65, 0.1], [0.92, 0.35]);
  await expect(host.locator('[data-kind="note"]')).toHaveCount(1);
  await page.keyboard.type("Empty state?");
  await page.keyboard.press("Control+Enter");
  await expect(host.locator('[data-kind="note"]')).toHaveText("Empty state?");

  // Text takes a click, then typing.
  await surface.click({ position: { x: 4, y: 4 } }); // a click on the surface focuses the draft, so its keys work
  await page.keyboard.press("t");
  const b = (await surface.boundingBox())!;
  await page.mouse.click(b.x + b.width * 0.15, b.y + b.height * 0.8);
  await page.keyboard.type("Hello");
  await page.keyboard.press("Enter");
  await expect(host.locator('[data-kind="text"]')).toHaveText("Hello");
  await expect(layers).toHaveCount(7);

  // The iframe element is the one we started with: nothing reloaded it.
  expect(await frameHandle!.evaluate((el) => el.isConnected)).toBe(true);
  expect(loads, "the draft host page loaded after the first drawing").toBe(0);
  await info.attach("draft-drawn.png", { body: await page.screenshot(), contentType: "image/png" });

  // Drawing writes nothing into the project (the scene is in the canvas document until Make it real).
  expect(git(["status", "--porcelain"])).toBe(gitBefore);
});

test("a draw is one undo step; Move selects and drags; Delete removes", async ({ page }) => {
  test.setTimeout(120_000);
  const { host, layers, surface } = await open(page);
  const before = await layers.count();
  await surface.click({ position: { x: 4, y: 4 } }); // a click on the surface focuses the draft, so its keys work
  await page.keyboard.press("r");
  await dragOn(page, surface, [0.7, 0.55], [0.9, 0.75]);
  await expect(layers).toHaveCount(before + 1);

  await page.keyboard.press("Control+z");
  await expect(layers).toHaveCount(before);
  await page.keyboard.press("Control+Shift+z");
  await expect(layers).toHaveCount(before + 1);

  // Move: the new rectangle is picked (outlined by the host), then dragged.
  await page.keyboard.press("v");
  const b = (await surface.boundingBox())!;
  await page.mouse.click(b.x + b.width * 0.8, b.y + b.height * 0.65);
  const picked = host.locator("[data-selected]");
  await expect(picked).toHaveCount(1);
  const at = (await picked.boundingBox())!;
  await dragOn(page, surface, [0.8, 0.65], [0.6, 0.65]);
  await expect.poll(async () => (await picked.boundingBox())!.x).toBeLessThan(at.x - 20);

  await page.keyboard.press("Delete");
  await expect(layers).toHaveCount(before);
  await page.keyboard.press("Control+z");
  await expect(layers).toHaveCount(before + 1);
});
