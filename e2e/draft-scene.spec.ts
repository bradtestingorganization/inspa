// Playwright project `draft-scene` (derived from this file, see e2e/projects.mjs): a draft with no repo keeps its drawing
// in its own folder's canvas document, `<projects folder>/<name>/inspa/canvas.json` (#1150; master doc › E16 › DR-1 and
// DR-7 "Stored", Terms › Draft), with the fake agent. The demo copy sits in the projects folder (INSPA_PROJECTS_DIR) with
// no remote, as Start from zero leaves it. Run one after another, on one server:
//   1. AC1: a frame with a rectangle and text, drawn and closed, reopens in a fresh browser (no localStorage), and the
//      file is on disk;
//   2. AC3: a drawing made before the change (in this browser's localStorage) appears once, is then in the file, and
//      the localStorage key is gone;
//   3. AC4: a corrupt file opens an empty drawing with a warning, and the bad file is kept aside;
//   4. AC5: drawing makes no write per pointer move, and one burst of changes is one save.
import type { ChildProcess } from "node:child_process";
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { type Browser, expect, type Page, test } from "@playwright/test";
import { designDir, killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

const WORKSPACE = {
  schemaVersion: 2,
  screens: [
    { id: "s1", route: "/dashboard", label: "Dashboard", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 },
    { id: "s2", route: "/invoices", label: "Invoices", viewport: "desktop", x: 1440, y: 0, w: 1280, h: 800 },
  ],
};
const LOCAL_KEY = "inspa:canvas-scene";

test.describe.configure({ mode: "serial" });

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";
/** The draft's canvas document: `inspa/canvas.json` in its design. */
const docFile = () => join(designDir(app), "inspa", "canvas.json");
/** The drawing AC1 saved: AC3 seeds it into localStorage as a drawing from before the change. */
let drawn: { version: number; layers: { kind: string }[] } | undefined;

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-draft-scene-");
  seedWorkspace(app, WORKSPACE);
  const projects = dirname(app);
  const started = await startInspa(app, { INSPA_PROJECTS_DIR: projects });
  inspa = started.child;
  baseUrl = started.url;
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

const layers = (page: Page) => page.locator("[data-layer]");
const onDisk = () => (existsSync(docFile()) ? (JSON.parse(readFileSync(docFile(), "utf8")) as { scene?: { layers?: { kind: string }[] } }) : undefined);

async function open(page: Page) {
  await page.goto(new URL("/", baseUrl).toString());
  await expect(page.getByTestId("editor-frame")).toHaveCount(2, { timeout: 30_000 });
  await expect(page.getByTestId("editor-pages-bar")).toBeVisible({ timeout: 15_000 });
}

/** A click on the empty canvas between the two frames. */
async function clickGap(page: Page) {
  const [a, b] = [await page.locator('[data-frame="s1"]').boundingBox(), await page.locator('[data-frame="s2"]').boundingBox()];
  if (!a || !b) throw new Error("no frames");
  await page.mouse.click((a.x + a.width + b.x) / 2, 575);
}

async function drag(page: Page, a: [number, number], b: [number, number]) {
  await page.mouse.move(a[0], a[1]);
  await page.mouse.down();
  await page.mouse.move((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, { steps: 4 });
  await page.mouse.move(b[0], b[1], { steps: 4 });
  await page.mouse.up();
}

/** Open the editor in a new browser context: no localStorage, no cookies. */
async function fresh(browser: Browser, seed?: (page: Page) => Promise<void>) {
  const context = await browser.newContext();
  const page = await context.newPage();
  if (seed) await seed(page);
  await open(page);
  return { page, close: () => context.close() };
}

test("AC1: a no-repo draft's frame with a rectangle and text reopens in a fresh browser, from its folder", async ({ browser }) => {
  test.setTimeout(90_000);
  const first = await fresh(browser);
  const page = first.page;
  await clickGap(page);
  await page.keyboard.press("f");
  await drag(page, [450, 520], [900, 640]);
  await page.keyboard.press("r");
  await drag(page, [470, 540], [560, 600]);
  await page.keyboard.press("t");
  // Under the rectangle, clear of what floats over the frame: the rectangle's "Add to message", the toast, the tool bar.
  await drag(page, [470, 610], [600, 632]);
  await page.keyboard.type("Total");
  await page.keyboard.press("Escape");
  await expect(layers(page)).toHaveCount(3);
  await expect.poll(() => (onDisk()?.scene?.layers ?? []).map((l) => l.kind).sort(), { timeout: 10_000 }).toEqual(["frame", "rect", "text"]);
  const localCopy = await page.evaluate((k) => localStorage.getItem(k), LOCAL_KEY);
  expect(localCopy, "the drawing is not kept in this browser").toBeNull();
  await first.close();

  drawn = onDisk()!.scene as typeof drawn;
  // The rectangle and the text are inside the frame, in the file and on the reopened canvas.
  const saved = drawn!.layers as unknown as { id: string; kind: string; parent: string | null }[];
  const frame = saved.find((l) => l.kind === "frame")!;
  expect(saved.filter((l) => l.kind !== "frame").map((l) => l.parent)).toEqual([frame.id, frame.id]);
  const again = await fresh(browser);
  await expect(layers(again.page)).toHaveCount(3, { timeout: 15_000 });
  expect((await again.page.locator("[data-layer]").evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.kind))).sort()).toEqual([
    "frame",
    "rect",
    "text",
  ]);
  const inside = await again.page
    .locator("[data-layer]")
    .evaluateAll((els) =>
      els.filter((e) => (e as HTMLElement).dataset.kind !== "frame").map((e) => !!e.parentElement?.closest('[data-layer][data-kind="frame"]')),
    );
  expect(inside).toEqual([true, true]);
  await again.close();
});

test("AC3: a drawing left in localStorage before the change appears once, then lives in the file", async ({ browser }) => {
  test.setTimeout(90_000);
  expect(drawn, "AC1 saved a drawing to seed").toBeTruthy();
  rmSync(docFile(), { force: true }); // the document has no drawing yet, as before the upgrade
  const old = await fresh(browser, async (page) => {
    // Seed once, before the editor's scripts run; a reload must not put it back.
    await page.addInitScript(
      ([k, v]) => {
        if (!sessionStorage.getItem("seeded")) {
          localStorage.setItem(k!, v!);
          sessionStorage.setItem("seeded", "1");
        }
      },
      [LOCAL_KEY, JSON.stringify(drawn)],
    );
  });
  await expect(layers(old.page)).toHaveCount(3, { timeout: 15_000 });
  await expect.poll(() => onDisk()?.scene?.layers?.length ?? 0, { timeout: 10_000 }).toBe(3);
  await expect.poll(() => old.page.evaluate((k) => localStorage.getItem(k), LOCAL_KEY), { timeout: 10_000 }).toBeNull();
  // Once: a reload in the same browser reads the file, and there is still one drawing.
  await old.page.reload();
  await expect(layers(old.page)).toHaveCount(3, { timeout: 15_000 });
  await old.close();
  const other = await fresh(browser);
  await expect(layers(other.page)).toHaveCount(3, { timeout: 15_000 });
  await other.close();
});

test("AC4: a corrupt drawing file opens an empty draft with a warning and is kept aside", async ({ browser }) => {
  test.setTimeout(90_000);
  writeFileSync(docFile(), "{ this is not json");
  const draft = await fresh(browser);
  const warning = draft.page.getByTestId("editor-toast").filter({ hasText: "Your saved drawing couldn't be read" });
  await expect(warning).toBeVisible({ timeout: 15_000 });
  await expect(warning).toContainText("this draft opened empty");
  await expect(warning).toContainText("canvas.json.corrupt-");
  await expect(layers(draft.page)).toHaveCount(0);
  const aside = readdirSync(dirname(docFile())).filter((f) => f.startsWith("canvas.json.corrupt-"));
  expect(aside).toHaveLength(1);
  expect(readFileSync(join(dirname(docFile()), aside[0]!), "utf8")).toBe("{ this is not json");
  await draft.page.screenshot({ path: test.info().outputPath("corrupt-warning.png") });
  await draft.close();
});

test("AC5: no write per pointer move; one burst of changes is one save", async ({ browser }) => {
  test.setTimeout(90_000);
  const draft = await fresh(browser);
  const page = draft.page;
  const puts: number[] = [];
  page.on("request", (r) => {
    if (r.method() === "PUT" && new URL(r.url()).pathname === "/api/draft-scene") puts.push(Date.now());
  });
  await clickGap(page);
  await page.keyboard.press("r");
  // One rectangle drawn with many pointer moves.
  await page.mouse.move(470, 540);
  await page.mouse.down();
  await page.mouse.move(620, 610, { steps: 40 });
  await page.mouse.up();
  await expect(layers(page)).toHaveCount(1);
  await expect.poll(() => puts.length, { timeout: 10_000 }).toBe(1);
  await page.waitForTimeout(1500); // nothing more lands after the debounced save
  expect(puts, "one debounced save for the gesture, none per move").toHaveLength(1);
  await draft.close();
});
