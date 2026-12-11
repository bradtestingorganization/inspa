// Playwright project `editor-canvas-solid` (derived from this file, see e2e/projects.mjs): the canvas as E03 draws it
// (#1450, AU-14), on examples/ledgerly with the real daemon and INSPA_AGENT=fake.
//   1. SH-1: the canvas's right-click menu has Paste and Add a draft. Add a draft puts a drawn frame where the menu
//      opened; Paste puts the clipboard's text there as a text layer; ⌘Z takes each back.
//   2. SH-2: a ⌘-wheel / pinch zoom keeps the canvas point under the pointer within 1 px, up to 363% and back.
// Screenshots go to the test's output folder for the polish pass.
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

const WORKSPACE = {
  schemaVersion: 2,
  screens: [
    { id: "s1", route: "/dashboard", label: "Dashboard", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 },
    { id: "s2", route: "/invoices", label: "Invoices", viewport: "desktop", x: 1440, y: 0, w: 1280, h: 800 },
  ],
  flows: [],
};

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-canvas-solid-");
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

async function open(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(() => {
    try {
      localStorage.setItem("inspa.editor.welcomed", "1");
    } catch {
      // Storage blocked: the toast just shows.
    }
  });
  await page.goto(baseUrl);
  await expect(page.getByTestId("editor-frame")).toHaveCount(2, { timeout: 30_000 });
  await expect(page.getByTestId("editor-canvas")).toHaveAttribute("data-placed", "", { timeout: 15_000 });
}

type Cam = { x: number; y: number; zoom: number };

/** The camera the world layer draws: `translate(x, y) scale(zoom)`. */
async function camera(page: Page): Promise<Cam> {
  const t = await page.locator("[data-world]").evaluate((w) => (w as HTMLElement).style.transform);
  const m = /translate\(([-\d.e]+)px, ([-\d.e]+)px\) scale\(([-\d.e]+)\)/.exec(t);
  expect(m, `world transform "${t}"`).not.toBeNull();
  return { x: Number(m![1]), y: Number(m![2]), zoom: Number(m![3]) };
}

/** Waits until the world layer's transform has been the same for ten frames running (or 5 s). */
async function cameraStill(page: Page) {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        const w = document.querySelector<HTMLElement>("[data-world]");
        let last = "";
        let same = 0;
        const t0 = performance.now();
        const tick = () => {
          const t = w?.style.transform ?? "";
          same = t === last ? same + 1 : 0;
          last = t;
          if (same >= 10 || performance.now() - t0 > 5000) return resolve();
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      }),
  );
}

/** An empty spot on the canvas, in page px: right of the frames' row, under the top chrome. */
async function emptySpot(page: Page): Promise<{ x: number; y: number }> {
  const c = await page.getByTestId("editor-canvas").boundingBox();
  const frames = await page.getByTestId("editor-frame").evaluateAll((els) => els.map((e) => e.getBoundingClientRect().bottom));
  const below = Math.max(...frames) + 60;
  return { x: c!.x + c!.width / 2, y: Math.min(below, c!.y + c!.height - 140) };
}

test("SH-1: the canvas menu's Add a draft and Paste draw where it opened, one undo step each", async ({ page, context }, info) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await open(page);
  const at = await emptySpot(page);
  await page.mouse.move(at.x, at.y);
  await page.mouse.click(at.x, at.y, { button: "right" });
  const menu = page.getByTestId("editor-context-menu");
  await expect(menu).toBeVisible();
  const rows = await menu.getByRole("menuitem").allTextContents();
  // Board order (E03 SH-1): Paste, Add a draft, Add a note first.
  expect(rows.slice(0, 3).map((r) => r.replace(/⌘V|N$/, "").trim())).toEqual(["Paste", "Add a draft", "Add a note"]);
  await page.screenshot({ path: info.outputPath("canvas-menu.png") });

  // Add a draft: a drawn frame, named Draft, with its corner where the menu opened.
  await page.getByTestId("editor-ctx-draft").click();
  const draft = page.locator('[data-layer][data-kind="frame"]');
  await expect(draft).toHaveCount(1);
  const box = await draft.boundingBox();
  expect(Math.abs(box!.x - at.x)).toBeLessThan(3);
  expect(Math.abs(box!.y - at.y)).toBeLessThan(3);
  await page.screenshot({ path: info.outputPath("canvas-menu-draft.png") });

  // Paste: the clipboard's text as a text layer, to the right of the draft.
  await page.evaluate(() => navigator.clipboard.writeText("Quarterly revenue"));
  const at2 = { x: box!.x + box!.width + 40, y: at.y };
  await page.mouse.move(at2.x, at2.y);
  await page.mouse.click(at2.x, at2.y, { button: "right" });
  await page.getByTestId("editor-ctx-paste").click();
  const text = page.locator('[data-layer][data-kind="text"]');
  await expect(text).toHaveCount(1);
  await expect(text).toContainText("Quarterly revenue");
  await page.screenshot({ path: info.outputPath("canvas-menu-paste.png") });

  // ⌘Z takes back the paste, then the draft (one step each).
  await page.getByTestId("editor-canvas").click({ position: { x: 20, y: 300 } });
  await page.keyboard.press("ControlOrMeta+z");
  await expect(text).toHaveCount(0);
  await page.keyboard.press("ControlOrMeta+z");
  await expect(draft).toHaveCount(0);
});

test("SH-2: ⌘-wheel zoom keeps the point under the pointer within 1 px, to 363% and back", async ({ page }) => {
  await open(page);
  await cameraStill(page);
  const c = (await page.getByTestId("editor-canvas").boundingBox())!;
  const frame = (await page.locator('[data-frame="s1"]').boundingBox())!;
  // A point inside the first frame, off its centre so a drift in x or y shows.
  // Whole page px: the browser reports the pointer's clientX/clientY in whole px, so a fractional aim would read as drift.
  const p = { x: Math.round(frame.x + frame.width * 0.37), y: Math.round(frame.y + frame.height * 0.61) };
  const local = { x: p.x - c.x, y: p.y - c.y };
  const start = await camera(page);
  const pt = { x: (local.x - start.x) / start.zoom, y: (local.y - start.y) / start.zoom };
  const drift = (cam: Cam) => Math.hypot(cam.x + pt.x * cam.zoom - local.x, cam.y + pt.y * cam.zoom - local.y);

  await page.mouse.move(p.x, p.y);
  await page.keyboard.down("Control");
  let cam = start;
  for (let i = 0; i < 80 && cam.zoom < 3.63; i++) {
    await page.mouse.wheel(0, -Math.min(20, Math.max(1, Math.log(3.63 / cam.zoom) * 100)));
    cam = await camera(page);
  }
  await page.keyboard.up("Control");
  await cameraStill(page);
  cam = await camera(page);
  expect(cam.zoom).toBeGreaterThan(3.5);
  expect(drift(cam), `drift at ${Math.round(cam.zoom * 100)}%`).toBeLessThanOrEqual(1);

  // And back out, pinching the other way about the same point.
  await page.keyboard.down("Control");
  for (let i = 0; i < 20; i++) await page.mouse.wheel(0, 15);
  await page.keyboard.up("Control");
  await cameraStill(page);
  cam = await camera(page);
  expect(cam.zoom).toBeLessThan(start.zoom * 3);
  expect(drift(cam), `drift at ${Math.round(cam.zoom * 100)}%`).toBeLessThanOrEqual(1);
});
