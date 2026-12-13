// Playwright project `editor-composer-marks` (derived from this file, see e2e/projects.mjs): drawn marks reach the prompt
// (#1515; master doc › E10 Composer CM-6, PM-Specs-OP OP-3), in the editor over the real daemon on examples/ledgerly with
// the fake agent. A mark is a shape drawn on the canvas over a live screen (E16, an annotation).
//   1. A box drawn over /invoices, nothing selected: the composer's marks chip reads "1 mark"; the prompt's
//      `POST /api/edit` is an open run carrying `marks[1]` (its box in the screen's own px), and the fake agent's summary
//      says "with 1 mark".
//   2. The same with the Invoices screen selected: the chip reads "1 mark" beside the screen chip; the edit is the
//      screen's, carries `marks[1]`, and the run's context line says "1 drawn mark".
// Screenshots of the composer with the marks chip (light and dark) go to the test's output folder (the polish pass).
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
};

test.describe.configure({ mode: "serial" });

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-editor-composer-marks-");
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

// Each test starts on an empty scene.
test.beforeEach(async ({ page, request }) => {
  const cleared = await request.put(new URL("/api/draft-scene", baseUrl).toString(), {
    data: { scene: { version: 1, layers: [] } },
    headers: { origin: new URL(baseUrl).origin },
  });
  expect(cleared.ok(), await cleared.text()).toBe(true);
  await page.addInitScript(() => {
    localStorage.removeItem("inspa:canvas-scene");
    localStorage.setItem("inspa.editor.welcomed", "1");
  });
});

async function open(page: Page, theme: "light" | "dark") {
  await page.emulateMedia({ colorScheme: theme });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL("/", baseUrl).toString());
  await expect(page.getByTestId("editor-frame")).toHaveCount(2, { timeout: 30_000 });
  await expect(page.getByTestId("editor-pages-bar")).toBeVisible({ timeout: 15_000 });
  await expect.poll(() => page.evaluate(() => document.querySelectorAll('[data-testid="editor-frame"] iframe').length), { timeout: 30_000 }).toBe(2);
}

/** A box drawn over the middle of the Invoices screen, then the selection let go. */
async function boxOverInvoices(page: Page) {
  const f = await page.locator('[data-frame="s2"]').boundingBox();
  if (!f) throw new Error("no Invoices frame");
  const cx = f.x + f.width / 2;
  const cy = f.y + f.height / 2;
  const a = await page.locator('[data-frame="s1"]').boundingBox();
  // A click on the empty canvas between the frames first, so the tool key goes to the canvas.
  await page.mouse.click((a!.x + a!.width + f.x) / 2, cy);
  await page.keyboard.press("r");
  await page.mouse.move(cx - 40, cy - 30);
  await page.mouse.down();
  await page.mouse.move(cx, cy, { steps: 4 });
  await page.mouse.move(cx + 40, cy + 30, { steps: 4 });
  await page.mouse.up();
  await expect(page.locator("[data-layer]")).toHaveCount(1);
  await page.keyboard.press("Escape"); // the drawn layer let go: nothing selected
  await expect(page.getByTestId("composer-draw-chip")).toHaveCount(0);
}

type Mark = { n: number; kind: string; rect: { x: number; y: number; width: number; height: number } };

for (const theme of ["light", "dark"] as const) {
  test(`AC1: a mark on /invoices, nothing selected: the open run carries marks[1] and the agent says "with 1 mark" (${theme})`, async ({
    page,
  }, info) => {
    test.setTimeout(180_000);
    await open(page, theme);
    await boxOverInvoices(page);
    await page.keyboard.press("ControlOrMeta+k");
    await expect(page.getByTestId("composer-target")).toHaveCount(0);
    // CM-6: the chip says what goes with the prompt.
    await expect(page.getByTestId("composer-marks")).toHaveText("1 mark");
    await expect(page.getByTestId("composer-marks")).toHaveAttribute("data-kind", "marks");
    await page.keyboard.type("make what I boxed bolder");
    await page.getByTestId("composer").screenshot({ path: info.outputPath(`composer-marks-open-${theme}.png`) });
    const edit = page.waitForRequest((r) => r.url().endsWith("/api/edit") && r.method() === "POST");
    await page.keyboard.press("Enter");
    const req = await edit;
    const body = req.postDataJSON() as { selection?: unknown; target?: { kind: string }; marks?: Mark[] };
    expect(body.selection).toBeUndefined();
    expect(body.target?.kind).toBe("open");
    expect(body.marks).toHaveLength(1);
    const m = body.marks![0]!;
    expect(m).toMatchObject({ n: 1, kind: "box" });
    // In the screen's own px: the box was drawn around its middle (1280 × 800), 80 × 60 screen px at the fit zoom.
    expect(m.rect.x + m.rect.width / 2).toBeGreaterThan(560);
    expect(m.rect.x + m.rect.width / 2).toBeLessThan(720);
    expect(m.rect.y + m.rect.height / 2).toBeGreaterThan(320);
    expect(m.rect.y + m.rect.height / 2).toBeLessThan(480);
    const res = await req.response();
    expect(await res!.text()).toContain("(with 1 mark)");
    await page.screenshot({ path: info.outputPath(`run-with-mark-${theme}.png`) });
  });
}

test("AC2: the same with the Invoices screen selected: the screen's edit carries marks[1]", async ({ page }, info) => {
  test.setTimeout(180_000);
  await open(page, "light");
  await boxOverInvoices(page);
  await page.keyboard.press("ControlOrMeta+p");
  await page.keyboard.type("Invoices");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("composer-target")).toHaveText(/^Invoices/);
  await page.keyboard.press("Escape");
  await page.keyboard.press("ControlOrMeta+k");
  await expect(page.getByTestId("composer-target")).toHaveText(/^Invoices/);
  await expect(page.getByTestId("composer-marks")).toHaveText("1 mark");
  await page.keyboard.type("make what I boxed bolder");
  await page.getByTestId("composer").screenshot({ path: info.outputPath("composer-marks-screen-light.png") });
  const edit = page.waitForRequest((r) => r.url().endsWith("/api/edit") && r.method() === "POST");
  await page.keyboard.press("Enter");
  const req = await edit;
  const body = req.postDataJSON() as { selection?: { src: string }; target?: unknown; screen?: { route: string }; marks?: Mark[] };
  expect(body.target).toBeUndefined();
  expect(body.screen?.route).toBe("/invoices");
  expect(body.marks).toHaveLength(1);
  expect(body.marks![0]).toMatchObject({ n: 1, kind: "box" });
  // The engine's context line for the run names the mark (the selection run's fake summary doesn't list marks yet).
  const res = await req.response();
  expect(await res!.text()).toContain("1 drawn mark");
});

test("a mark on Dashboard goes with nothing selected but not with Invoices selected", async ({ page }) => {
  test.setTimeout(120_000);
  await open(page, "light");
  const f = await page.locator('[data-frame="s1"]').boundingBox();
  const b = await page.locator('[data-frame="s2"]').boundingBox();
  await page.mouse.click((f!.x + f!.width + b!.x) / 2, f!.y + f!.height / 2);
  await page.keyboard.press("r");
  await page.mouse.move(f!.x + 40, f!.y + 40);
  await page.mouse.down();
  await page.mouse.move(f!.x + 120, f!.y + 90, { steps: 4 });
  await page.mouse.up();
  await page.keyboard.press("Escape");
  await page.keyboard.press("ControlOrMeta+k");
  await expect(page.getByTestId("composer-marks")).toHaveText("1 mark");
  await page.keyboard.press("Escape");
  await page.keyboard.press("ControlOrMeta+p");
  await page.keyboard.type("Invoices");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("composer-target")).toHaveText(/^Invoices/);
  await expect(page.getByTestId("composer-marks")).toHaveCount(0);
});
