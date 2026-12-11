// Playwright project `draft-motion` (derived from this file, see e2e/projects.mjs): motion on a drawn draft element is
// stored and previewed live (#1600; master doc › PM-Specs-DX › DX-13, PM-Specs-MO MO-1). A no-repo draft (the demo
// copy in INSPA_PROJECTS_DIR, as Start from zero leaves it), the fake agent:
//   1. a rectangle (the draft "button") is drawn and saved in the draft's canvas document;
//   2. a hover colour and a 150 ms transition are set on it with the Motion-section change (POST /api/draft-scene/motion,
//      the change MO-1's inspector sends; the inspector UI itself is #1507);
//   3. after a reload the motion is still there, and hovering the rectangle on the canvas turns it the hover colour
//      through a 150 ms transition; moving off turns it back.
// Make it real writing the motion (MO-2 #1533) is not covered here yet.
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

const WORKSPACE = {
  schemaVersion: 2,
  screens: [
    { id: "s1", route: "/dashboard", label: "Dashboard", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 },
    { id: "s2", route: "/invoices", label: "Invoices", viewport: "desktop", x: 1440, y: 0, w: 1280, h: 800 },
  ],
};
const HOVER = "rgb(220, 38, 38)";

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";
let docFile = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-draft-motion-");
  seedWorkspace(app, WORKSPACE);
  const projects = dirname(app);
  docFile = join(projects, basename(app), "inspa", "canvas.json");
  const started = await startInspa(app, { INSPA_PROJECTS_DIR: projects });
  inspa = started.child;
  baseUrl = started.url;
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
});

type Doc = { scene?: { layers?: { id: string; kind: string }[] }; motion?: { scenes?: Record<string, Record<string, unknown>> } };
const onDisk = (): Doc | undefined => (existsSync(docFile) ? (JSON.parse(readFileSync(docFile, "utf8")) as Doc) : undefined);

async function open(page: Page) {
  await page.goto(new URL("/", baseUrl).toString());
  await expect(page.getByTestId("editor-frame")).toHaveCount(2, { timeout: 30_000 });
  await expect(page.getByTestId("editor-pages-bar")).toBeVisible({ timeout: 15_000 });
}

async function drag(page: Page, a: [number, number], b: [number, number]) {
  await page.mouse.move(a[0], a[1]);
  await page.mouse.down();
  await page.mouse.move((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, { steps: 4 });
  await page.mouse.move(b[0], b[1], { steps: 4 });
  await page.mouse.up();
}

test("a hover colour and a 150 ms transition on a draft rectangle are kept and previewed on hover", async ({ page }) => {
  test.setTimeout(90_000);
  await open(page);
  const [a, b] = [await page.locator('[data-frame="s1"]').boundingBox(), await page.locator('[data-frame="s2"]').boundingBox()];
  if (!a || !b) throw new Error("no frames");
  const gapX = (a.x + a.width + b.x) / 2;
  await page.mouse.click(gapX, 575);
  await page.keyboard.press("r");
  await drag(page, [gapX - 60, 540], [gapX + 60, 600]);
  await page.keyboard.press("Escape");
  await page.keyboard.press("v");
  await expect(page.locator("[data-layer]")).toHaveCount(1);
  await expect.poll(() => (onDisk()?.scene?.layers ?? []).length, { timeout: 10_000 }).toBe(1);
  const id = onDisk()!.scene!.layers![0]!.id;

  // The Motion-section change on the draft element.
  const posted = await page.request.post(new URL("/api/draft-scene/motion", baseUrl).toString(), {
    headers: { origin: new URL(baseUrl).origin },
    data: {
      layer: id,
      patch: {
        transition: [{ property: "background-color", durationMs: 150, easing: "ease-out", delayMs: 0 }],
        states: { hover: [{ prop: "background-color", value: HOVER }] },
      },
    },
  });
  expect(posted.ok(), await posted.text()).toBeTruthy();
  expect(onDisk()?.motion?.scenes?._canvas?.[id]).toBeTruthy();

  // Reload: the motion is kept and previewed.
  await open(page);
  const rect = page.locator(`[data-layer="${id}"]`);
  await expect(rect).toHaveCount(1, { timeout: 15_000 });
  await expect(page.locator("style[data-draft-motion]")).toHaveCount(1);
  const look = () => rect.evaluate((el) => ({ bg: getComputedStyle(el).backgroundColor, dur: getComputedStyle(el).transitionDuration }));
  const before = await look();
  expect(before.dur).toBe("0.15s");
  expect(before.bg).not.toBe(HOVER);
  const box = (await rect.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 3 });
  await expect.poll(async () => (await look()).bg, { timeout: 2_000 }).toBe(HOVER);
  await page.screenshot({ path: test.info().outputPath("draft-motion-hover.png") });
  await page.mouse.move(box.x + box.width / 2, box.y + box.height + 120, { steps: 3 });
  await expect.poll(async () => (await look()).bg, { timeout: 2_000 }).toBe(before.bg);
});
