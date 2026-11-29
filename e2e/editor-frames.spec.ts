// Playwright project `editor-frames` (derived from this file, see e2e/projects.mjs): the v2 frame on the new canvas
// (#486, master doc › E04 Frames, FR-1, FR-2, FR-9) on examples/ledgerly, behind ?editor=2:
//   1. the header is 22 px tall and sits 6 px above its frame at 25%, 100% and 200%; at 10% only the name shows;
//   2. dragging a header moves the frame, and the move is saved (still there after a reload);
//   3. dragging the right edge snaps to one of the app's stops, says which while dragging, and is saved;
//   4. double-click renames the canvas label; a draft shows the hatched Draft chip; hover and selected rings show.
import type { ChildProcess } from "node:child_process";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

const WORKSPACE = {
  schemaVersion: 2,
  screens: [
    { id: "s1", route: "/dashboard", label: "Dashboard", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 },
    { id: "s2", route: "/invoices", label: "Invoices", viewport: "desktop", x: 1440, y: 0, w: 1280, h: 800 },
  ],
  scratch: [{ id: "d1", kind: "draft", name: "Empty state idea", x: 0, y: 1000, w: 1280, h: 800 }],
};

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

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-editor-frames-");
  seedWorkspace(app, WORKSPACE);
  gitBefore = git(["status", "--porcelain"]);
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

const savedScreen = (id: string) => {
  const doc = JSON.parse(readFileSync(join(app, ".inspa", "workspace.json"), "utf8")) as {
    screens: Array<{ id: string; x: number; y: number; w: number; label?: string }>;
  };
  return doc.screens.find((s) => s.id === id)!;
};

async function open(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL("/?editor=2", baseUrl).toString());
  await expect(page.getByTestId("editor-frame")).toHaveCount(3, { timeout: 30_000 });
}

/** Sets the zoom with ⌘0 (100%) then ⌘= / ⌘− steps of 1.25. */
async function zoomTo(page: Page, steps: number) {
  await page.getByTestId("editor-canvas").click({ position: { x: 700, y: 880 } });
  await page.keyboard.press("Control+0");
  for (let i = 0; i < Math.abs(steps); i++) await page.keyboard.press(steps > 0 ? "Control+=" : "Control+-");
}

const frame = (page: Page, id: string) => page.locator(`[data-frame="${id}"]`);

test("the header is 22 px tall, 6 px above its frame, at 25%, 100% and 200%; at 10% only the name shows", async ({ page }) => {
  await open(page);
  const pct = page.getByTestId("editor-zoom-pct");
  for (const [steps, want] of [
    [0, "100%"],
    [3, "195%"],
    [-6, "26%"],
  ] as const) {
    await zoomTo(page, steps);
    await expect(pct).toHaveText(want);
    const f = await box(frame(page, "s1").locator(".ed-frame"));
    const h = await box(frame(page, "s1").getByTestId("editor-frame-header"));
    expect(Math.abs(h.height - 22)).toBeLessThan(0.6);
    expect(Math.abs(f.y - (h.y + h.height) - 6)).toBeLessThan(0.6);
  }
  await zoomTo(page, -11);
  await expect(pct).toHaveText("9%");
  await expect(frame(page, "s1").getByTestId("editor-frame-header")).toHaveText("Dashboard");
});

test("dragging a header moves the frame, and it is saved", async ({ page }) => {
  await open(page);
  await page.keyboard.press("Shift+!");
  const head = frame(page, "s2").getByTestId("editor-frame-header");
  const h = await box(head);
  const f0 = await box(frame(page, "s2").locator(".ed-frame"));
  await page.mouse.move(h.x + 20, h.y + 11);
  await page.mouse.down();
  await page.mouse.move(h.x + 60, h.y + 51, { steps: 6 });
  await page.mouse.up();
  await expect(frame(page, "s2")).toHaveAttribute("data-selected", "");
  const f1 = await box(frame(page, "s2").locator(".ed-frame"));
  expect(Math.abs(f1.x - f0.x - 40)).toBeLessThan(2);
  expect(Math.abs(f1.y - f0.y - 40)).toBeLessThan(2);
  await expect.poll(() => savedScreen("s2").x).not.toBe(1440);
  const saved = savedScreen("s2");
  await page.reload();
  await expect(page.getByTestId("editor-frame")).toHaveCount(3, { timeout: 30_000 });
  const style = await frame(page, "s2").evaluate((el) => ({ left: el.style.left, top: el.style.top }));
  expect(style).toEqual({ left: `${saved.x}px`, top: `${saved.y}px` });
});

test("dragging the right edge snaps to a stop, says which, and is saved", async ({ page }) => {
  await open(page);
  await page.keyboard.press("Shift+!");
  const stops = await page.evaluate(async () => {
    const v = (await (await fetch("/api/app/viewports")).json()) as { breakpoints: { width: number }[]; presets: { width: number }[] };
    return (v.breakpoints.length ? v.breakpoints : v.presets).map((b) => b.width);
  });
  const zoom = (await box(frame(page, "s1").locator(".ed-frame"))).width / 1280;
  const edge = await box(frame(page, "s1").getByTestId("editor-frame-edge-right"));
  // Aim 20 canvas px past the widest stop under 1280: inside SNAP_PX, so it snaps back to that stop.
  const target = Math.max(...stops.filter((w) => w < 1260));
  await page.mouse.move(edge.x + edge.width / 2, edge.y + 100);
  await page.mouse.down();
  await page.mouse.move(edge.x + edge.width / 2 - (1280 - target - 20) * zoom, edge.y + 100, { steps: 8 });
  await expect(page.getByTestId("editor-frame-measure")).toContainText(`${target}`);
  await page.mouse.up();
  await expect(page.getByTestId("editor-frame-measure")).toHaveCount(0);
  await expect.poll(() => savedScreen("s1").w).toBe(target);
  expect(await frame(page, "s1").evaluate((el) => el.style.width)).toBe(`${target}px`);
});

test("double-click renames the canvas label; the draft has its chip; hover and selected rings; only canvas.json changes", async ({ page }) => {
  await open(page);
  await page.keyboard.press("Shift+!");
  const name = frame(page, "s1").getByTestId("editor-frame-header").locator("b");
  await name.dblclick();
  const field = page.getByTestId("editor-frame-rename");
  await field.fill("Overview");
  await field.press("Enter");
  await expect(frame(page, "s1").getByTestId("editor-frame-header")).toContainText("Overview");
  await expect.poll(() => savedScreen("s1").label).toBe("Overview");
  expect(savedScreen("s1")).toMatchObject({ id: "s1" });

  const draft = frame(page, "d1");
  await expect(draft.getByTestId("editor-frame-draft")).toHaveText("Draft");
  await expect(draft.getByTestId("editor-frame-draft")).toHaveClass(/v-chip--draft/);
  await expect(draft.getByTestId("editor-frame-draft-empty")).toHaveText("Drag components here, or describe it");

  const ring = (id: string) =>
    frame(page, id)
      .locator(".ed-frame")
      .evaluate((el) => getComputedStyle(el).boxShadow);
  const rest = await ring("s2");
  await frame(page, "s2").locator(".ed-frame").hover();
  await expect.poll(() => ring("s2")).not.toBe(rest);
  await frame(page, "s2").locator(".ed-frame").click();
  await expect(frame(page, "s2")).toHaveAttribute("data-selected", "");

  const after = git(["status", "--porcelain"]).split("\n").filter(Boolean);
  const before = gitBefore.split("\n").filter(Boolean);
  expect(after.filter((l) => !before.includes(l) && !l.includes("inspa/"))).toEqual([]);
});
