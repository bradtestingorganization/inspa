// Playwright project `editor-frames` (derived from this file, see e2e/projects.mjs): the v2 frame on the new canvas
// (#486, master doc › E04 Frames, FR-1, FR-2, FR-9) on examples/ledgerly, behind ?editor=2:
//   1. the header is 22 px tall and sits 6 px above its frame at 25%, 100% and 200%; under 15% the block carries the name;
//   2. dragging a header moves the frame, and the move is saved (still there after a reload);
//   3. double-click renames the canvas label; a draft shows the hatched Draft chip; hover and selected rings show;
//   4. dragging the right edge snaps to one of the app's stops, says which in words while dragging, and is saved.
import type { ChildProcess } from "node:child_process";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { designDir, killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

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
  const doc = JSON.parse(readFileSync(join(designDir(app), ".inspa", "workspace.json"), "utf8")) as {
    screens: Array<{ id: string; x: number; y: number; w: number; label?: string }>;
  };
  return doc.screens.find((s) => s.id === id)!;
};

async function open(page: Page) {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto(new URL("/?editor=2", baseUrl).toString());
  await expect(page.getByTestId("editor-frame")).toHaveCount(3, { timeout: 30_000 });
}

/**
 * Waits for the camera to land: SH-2's flights (#458) animate fit and zoom, so a box read mid-flight is wrong. No
 * data-flying on the canvas, and a frame's box the same on two reads in a row.
 */
async function settle(page: Page) {
  await expect(page.getByTestId("editor-canvas")).not.toHaveAttribute("data-flying", "");
  let prev = "";
  await expect
    .poll(
      async () => {
        const b = JSON.stringify(await page.locator("[data-frame] .ed-frame").first().boundingBox());
        const same = b === prev;
        prev = b;
        return same;
      },
      { intervals: [80] },
    )
    .toBe(true);
}

/**
 * Zooms to the ⌘= / ⌘− step nearest `want` percent, from ⌘0 (100%), and returns the readout it lands on. It reads
 * the steps instead of counting them, so it holds for the 1.25× steps (26%, 195%) and for SH-2's presets (#458:
 * 4, 10, 25, 50, 75, 100, 150, 200, 400%, which land exactly).
 */
async function zoomTo(page: Page, want: number): Promise<number> {
  const pct = page.getByTestId("editor-zoom-pct");
  const read = async () => Number((await pct.textContent())?.replace("%", ""));
  await page.getByTestId("editor-canvas").click({ position: { x: 1400, y: 880 } });
  await page.keyboard.press("Control+0");
  await expect(pct).toHaveText("100%");
  const [toward, back] = want > 100 ? ["Control+=", "Control+-"] : ["Control+-", "Control+="];
  let at = 100;
  for (let i = 0; i < 30 && at !== want; i++) {
    await page.keyboard.press(toward);
    await expect(pct).not.toHaveText(`${at}%`);
    const next = await read();
    if (want > 100 ? next < want : next > want) {
      at = next;
      continue;
    }
    // Reached or passed it: keep whichever step is nearer.
    if (Math.abs(next - want) <= Math.abs(at - want)) return next;
    await page.keyboard.press(back);
    await expect(pct).toHaveText(`${at}%`);
    return at;
  }
  return at;
}

/** ⌃-wheel about the window's centre until the camera's zoom is in [lo, hi]; returns it in percent. */
async function wheelTo(page: Page, lo: number, hi: number): Promise<number> {
  const zoomOf = () => page.getByTestId("editor-world").evaluate((el) => new DOMMatrixReadOnly(getComputedStyle(el).transform).a);
  const target = (lo + hi) / 2;
  await page.mouse.move(720, 450);
  for (let i = 0; i < 40; i++) {
    const z = await zoomOf();
    if (z >= lo && z <= hi) return z * 100;
    // The canvas zooms by exp(-deltaY / 100) per event, and takes at most 50 a time.
    await page.keyboard.down("Control");
    await page.mouse.wheel(0, Math.max(-50, Math.min(50, Math.log(z / target) * 100)));
    await page.keyboard.up("Control");
    await expect.poll(zoomOf).not.toBe(z);
  }
  throw new Error(`could not reach a zoom in [${lo}, ${hi}]`);
}

const frame = (page: Page, id: string) => page.locator(`[data-frame="${id}"]`);

test("the header lane is 24 px tall, 4 px above its frame (V3-02), at 20%, 25%, 100% and 200%; under 15% it keeps the name and route", async ({ page }) => {
  await open(page);
  for (const want of [100, 200, 25, 20]) {
    // The zoom keys step 25 → 10, so 20% (between --ed-chrome's 25% floor and 15%) is a ⌃-wheel zoom.
    const at = want === 20 ? await wheelTo(page, 0.17, 0.22) : await zoomTo(page, want);
    await settle(page);
    // On the step nearest the zoom asked for, and never under 15%, where the header starts to shrink with the canvas.
    expect(Math.abs(at - want) / want).toBeLessThan(0.15);
    expect(at).toBeGreaterThanOrEqual(15);
    const f = await box(frame(page, "s1").locator(".ed-frame"));
    const h = await box(frame(page, "s1").getByTestId("editor-frame-header"));
    expect(Math.abs(h.height - 24), `header height at ${at}%`).toBeLessThan(0.6);
    expect(Math.abs(f.y - (h.y + h.height) - 4), `header gap at ${at}%`).toBeLessThan(0.6);
  }
  // Under 15% the chips go; the name and route stay.
  const at = await zoomTo(page, 10);
  await settle(page);
  expect(at).toBeLessThan(15);
  await expect(frame(page, "s1").getByTestId("editor-frame-header")).toBeVisible();
  await expect(frame(page, "s1").getByTestId("editor-frame-header")).toHaveAttribute("data-mode", "rnone");
  await expect(frame(page, "s1").getByTestId("editor-frame-header")).toContainText("Dashboard");
});

test("dragging a header moves the frame, and it is saved", async ({ page }) => {
  await open(page);
  await page.keyboard.press("Shift+!");
  await settle(page);
  const head = frame(page, "s2").getByTestId("editor-frame-header");
  const h = await box(head);
  // Measured against s1, which stays put: selecting a frame may pan the camera to keep it clear of the inspector (#545).
  const rel = async () => {
    const [a, b] = [await box(frame(page, "s2").locator(".ed-frame")), await box(frame(page, "s1").locator(".ed-frame"))];
    return { x: a.x - b.x, y: a.y - b.y };
  };
  const f0 = await rel();
  await page.mouse.move(h.x + 20, h.y + 11);
  await page.mouse.down();
  await page.mouse.move(h.x + 60, h.y + 51, { steps: 6 });
  await page.mouse.up();
  await expect(frame(page, "s2")).toHaveAttribute("data-selected", "");
  await settle(page);
  const f1 = await rel();
  expect(Math.abs(f1.x - f0.x - 40)).toBeLessThan(2);
  expect(Math.abs(f1.y - f0.y - 40)).toBeLessThan(2);
  await expect.poll(() => savedScreen("s2").x).not.toBe(1440);
  const saved = savedScreen("s2");
  await page.reload();
  await expect(page.getByTestId("editor-frame")).toHaveCount(3, { timeout: 30_000 });
  const style = await frame(page, "s2").evaluate((el) => ({ left: el.style.left, top: el.style.top }));
  expect(style).toEqual({ left: `${saved.x}px`, top: `${saved.y}px` });
});

test("a one-step flick out of the header still moves the frame, and a later hover or click moves nothing", async ({ page }) => {
  await open(page);
  await page.keyboard.press("Shift+!");
  await settle(page);
  const el = frame(page, "s2");
  const head = el.getByTestId("editor-frame-header");
  const place = () => el.evaluate((n) => ({ left: n.style.left, top: n.style.top, moving: "moving" in n.dataset }));
  const zoom = (await box(el.locator(".ed-frame"))).width / 1280;
  const before = savedScreen("s2");
  // The first move lands 60 px below, over the frame's body: the header has the pointer from the press on.
  let h = await box(head);
  await page.mouse.move(h.x + 20, h.y + 11);
  await page.mouse.down();
  await page.mouse.move(h.x + 20, h.y + 71);
  await page.mouse.up();
  const dy = Math.round(60 / zoom);
  await expect.poll(() => savedScreen("s2").y).not.toBe(before.y);
  expect(Math.abs(savedScreen("s2").y - (before.y + dy))).toBeLessThan(4);
  expect(savedScreen("s2").x).toBe(before.x);
  const flicked = savedScreen("s2");
  const moved = await place();
  expect(moved).toEqual({ left: `${flicked.x}px`, top: `${flicked.y}px`, moving: false });

  // No listener is left behind: a hover with no button held, then a click, move nothing and save nothing.
  h = await box(head);
  await page.mouse.move(h.x + 20, h.y + 11);
  await page.mouse.move(h.x + h.width - 10, h.y + 14, { steps: 6 });
  expect(await place()).toEqual(moved);
  await page.mouse.click(h.x + h.width - 10, h.y + 11);
  expect(await place()).toEqual(moved);
  await page.waitForTimeout(300);
  expect(savedScreen("s2")).toMatchObject({ x: flicked.x, y: flicked.y });

  // A press near the header's top edge, then a drag up and out of it, moves the frame up.
  const y0 = flicked.y;
  h = await box(head);
  await page.mouse.move(h.x + 20, h.y + 3);
  await page.mouse.down();
  await page.mouse.move(h.x + 20, h.y - 57, { steps: 6 });
  await page.mouse.up();
  await expect.poll(() => savedScreen("s2").y).not.toBe(y0);
  expect(Math.abs(savedScreen("s2").y - (y0 - dy))).toBeLessThan(2);
  expect(await place()).toEqual({ left: `${before.x}px`, top: `${savedScreen("s2").y}px`, moving: false });
});

test("double-click renames the canvas label; the draft has its chip; hover and selected rings; only canvas.json changes", async ({ page }) => {
  await open(page);
  await page.keyboard.press("Shift+!");
  await settle(page);
  const name = frame(page, "s1").getByTestId("editor-frame-header").locator("b");
  await name.dblclick();
  const field = page.getByTestId("editor-frame-rename");
  await field.fill("Overview");
  await field.press("Enter");
  await expect(frame(page, "s1").getByTestId("editor-frame-header")).toContainText("Overview");
  await expect.poll(() => savedScreen("s1").label).toBe("Overview");
  expect(savedScreen("s1")).toMatchObject({ id: "s1" });

  const draft = frame(page, "d1");
  // E16: a draft is just a frame (no Draft chip, no dashed "drag components here" area).
  await expect(draft.getByTestId("editor-frame-draft")).toHaveCount(0);
  await expect(draft.getByTestId("editor-frame-draft-empty")).toHaveCount(0);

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

test("#1418: at low zoom the rename field shows the whole name, at least 120 px wide, selected or not", async ({ page }) => {
  await open(page);
  await page.keyboard.press("Shift+!");
  await settle(page);
  await wheelTo(page, 0.17, 0.22);
  await settle(page);
  const head = frame(page, "s2").getByTestId("editor-frame-header");
  const original = (await head.locator("b").textContent()) ?? "";
  const field = page.getByTestId("editor-frame-rename");
  // The whole value is in view: the field is wide enough that it never scrolls, and never under 120 px on screen.
  const readable = async (value: string) => {
    await expect(field).toHaveValue(value);
    const m = await field.evaluate((el: HTMLInputElement) => ({ w: el.getBoundingClientRect().width, sw: el.scrollWidth, cw: el.clientWidth }));
    expect(m.w, `field width for "${value}"`).toBeGreaterThanOrEqual(119.5);
    expect(m.sw, `"${value}" scrolls in its field`).toBeLessThanOrEqual(m.cw + 1);
    return m.w;
  };

  // Selected first (its state chip grows into the island beside the name), then a double-click on the name.
  await frame(page, "s2").locator(".ed-frame").click();
  await expect(frame(page, "s2")).toHaveAttribute("data-selected", "");
  await settle(page);
  await head.locator("b").dblclick({ force: true });
  await readable(original);
  // The field draws its own ring; the editor's overlay ring would stay behind at the field's first size.
  await expect(page.getByTestId("editor-focus-ring")).toBeHidden();
  const long = "Invoices waiting on the finance team";
  await field.fill(long);
  const wide = await readable(long);
  // Wider than the frame's lane at this zoom: the field is not squeezed by the scaled header.
  expect(wide).toBeGreaterThan((await box(frame(page, "s2").locator(".ed-frame"))).width / 2);
  await field.press("Enter");
  await expect.poll(() => savedScreen("s2").label).toBe(long);

  // Not selected: the long name opens whole too, and Escape keeps it.
  await page.keyboard.press("Escape");
  await settle(page);
  await head.locator("b").dblclick({ force: true });
  await readable(long);
  await field.press("Escape");
  await expect(field).toHaveCount(0);
  expect(savedScreen("s2").label).toBe(long);

  // Put the name back for the tests after this one.
  await head.locator("b").dblclick({ force: true });
  await field.fill(original);
  await field.press("Enter");
  await expect.poll(() => savedScreen("s2").label ?? original).toBe(original);
});

test("dragging the right edge snaps to a stop, says which, and is saved", async ({ page }) => {
  await open(page);
  await page.keyboard.press("Shift+!");
  await settle(page);
  type Stop = { name?: string; width: number };
  const v = await page.evaluate(async () => (await (await fetch("/api/app/viewports")).json()) as { breakpoints: Stop[]; presets: Stop[] });
  const presets = !v.breakpoints.length;
  const stops = [...(presets ? v.presets : v.breakpoints)].sort((a, b) => a.width - b.width);
  const zoom = (await box(frame(page, "s1").locator(".ed-frame"))).width / 1280;
  const edge = await box(frame(page, "s1").getByTestId("editor-frame-edge-right"));
  // Aim 20 canvas px past the widest stop under 1280: inside SNAP_PX, so it snaps back to that stop.
  const target = stops.filter((s) => s.width < 1260).at(-1)!;
  // The words: a breakpoint names the widths from it up to the next ("md · 768 → lg 1024"); a device preset names
  // only its own width, so a 1280 frame is no Tablet on an app with no breakpoints ("1280 → Tablet 834").
  const named = (w: number) => (presets ? stops.find((s) => s.width === w) : stops.filter((s) => s.width <= w).at(-1));
  const from = named(1280)?.name;
  const label = `${from ? `${from} · ` : ""}1280 → ${target.name ? `${target.name} ` : ""}${target.width}`;
  await page.mouse.move(edge.x + edge.width / 2, edge.y + 100);
  await page.mouse.down();
  await page.mouse.move(edge.x + edge.width / 2 - (1280 - target.width - 20) * zoom, edge.y + 100, { steps: 8 });
  await expect(page.getByTestId("editor-frame-measure")).toHaveText(label);
  await page.mouse.up();
  await expect(page.getByTestId("editor-frame-measure")).toHaveCount(0);
  await expect.poll(() => savedScreen("s1").w).toBe(target.width);
  expect(await frame(page, "s1").evaluate((el) => el.style.width)).toBe(`${target.width}px`);
});

test("⇧S spreads a frame's states under a bracket with its label; Collapse folds them back (FR-7)", async ({ page }) => {
  await open(page);
  // Let s2's live iframe report inspa:ready (Data5) before Shift+! zooms out to snapshot LOD and unmounts it.
  await page.keyboard.press("Control+0");
  await expect(frame(page, "s2").locator("iframe")).toHaveAttribute("data-loaded", "", { timeout: 15_000 });
  await expect(frame(page, "s2").getByTestId("editor-frame-state")).toContainText("5", { timeout: 10_000 });
  await page.keyboard.press("Shift+!");
  await settle(page);
  await frame(page, "s2").getByTestId("editor-frame-header").locator("b").click();
  await expect(frame(page, "s2")).toHaveAttribute("data-selected", "");
  await page.keyboard.press("Shift+S");
  const spread = page.locator('[data-frame^="s2~state-"]');
  await expect.poll(() => spread.count(), { timeout: 15_000 }).toBeGreaterThan(1);
  // The row shows every state: Invoices in its own, then one frame per other state, so the label counts the chip's states.
  const n = await spread.count();
  const chip = frame(page, "s2").getByTestId("editor-frame-state");
  await expect(chip).toContainText(String(n + 1));
  const bracket = page.getByTestId("editor-spread");
  await expect(bracket).toHaveCount(1);
  await expect(bracket).toHaveAttribute("data-spread", "s2");
  await expect(bracket.locator(".t")).toHaveText(`Spread · Invoices · ${n + 1} states`);
  await expect(bracket.getByTestId("editor-spread-collapse")).toHaveText(/^Collapse(⇧|Shift\+)S$/);
  // Fit the whole row in the window with nothing selected (no inspector), so Collapse is clear of the islands.
  await page.keyboard.press("Escape");
  await expect(frame(page, "s2")).not.toHaveAttribute("data-selected", "");
  await page.keyboard.press("Shift+!");
  await settle(page);
  // The bracket spans the screen and its row of states, and sits above every header in the row.
  // Read in one go, so a camera still landing can't put the bracket and the frames at different moments.
  const ends = () =>
    page.evaluate(() => {
      const r = (el: Element) => el.getBoundingClientRect();
      const br = r(document.querySelector('[data-testid="editor-spread"]')!);
      const first = r(document.querySelector('[data-frame="s2"] .ed-frame')!);
      const right = Math.max(...Array.from(document.querySelectorAll('[data-frame^="s2~state-"] .ed-frame')).map((el) => r(el).right));
      return Math.max(Math.abs(br.left - first.left), Math.abs(br.right - right)) < 2;
    });
  await expect.poll(ends).toBe(true);
  const b = await box(bracket);
  const label = await box(bracket.locator(".t"));
  const heads = await page
    .locator('[data-frame^="s2"] [data-testid="editor-frame-header"]')
    .evaluateAll((els) => els.map((el) => el.getBoundingClientRect().top));
  expect(label.y + label.height).toBeLessThanOrEqual(Math.min(...heads));
  expect(b.y + b.height).toBeLessThanOrEqual(Math.min(...heads));
  if (process.env.INSPA_SHOTS) await page.screenshot({ path: join(process.env.INSPA_SHOTS, "spread-bracket.png") });

  await bracket.getByTestId("editor-spread-collapse").click();
  await expect(spread).toHaveCount(0);
  await expect(bracket).toHaveCount(0);
  await expect(page.getByTestId("editor-frame")).toHaveCount(3);

  // Spreading Dashboard: its row sits 80 px apart, Invoices (in the way) moves aside, and Collapse brings it back.
  // Spread is this person's view only (E04 FR-7): the saved layout never changes, and the spread survives a reload.
  const layout = () => readFileSync(join(designDir(app), ".inspa", "workspace.json"), "utf8");
  const fileBefore = layout();
  const s2Before = savedScreen("s2");
  const s2Left = () => frame(page, "s2").evaluate((n) => Number.parseFloat(n.style.left));
  expect(await s2Left()).toBe(s2Before.x);
  // Fit again first: the camera is still on the spread row's fit (about 24% on a fresh workspace), where Dashboard's
  // header chips leave its name 0 px wide. Then select Dashboard by its body, which is there at any zoom.
  await page.keyboard.press("Shift+!");
  await settle(page);
  await frame(page, "s1").locator(".ed-frame").click();
  await expect(frame(page, "s1")).toHaveAttribute("data-selected", "");
  await page.keyboard.press("Shift+S");
  const row = page.locator('[data-frame^="s1~state-"]');
  await expect.poll(() => row.count(), { timeout: 15_000 }).toBeGreaterThan(1);
  await expect.poll(s2Left).toBeGreaterThan(s2Before.x);
  const spreadCount = await row.count();
  const s2Aside = await s2Left();
  expect(layout()).toBe(fileBefore);
  await page.reload();
  await expect(row).toHaveCount(spreadCount, { timeout: 30_000 });
  await expect(page.getByTestId("editor-spread")).toHaveAttribute("data-spread", "s1");
  expect(await s2Left()).toBe(s2Aside);
  expect(layout()).toBe(fileBefore);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Shift+!");
  await settle(page);
  const s1 = savedScreen("s1");
  const s1Box = await box(frame(page, "s1").locator(".ed-frame"));
  const lefts = (await row.locator(".ed-frame").evaluateAll((els) => els.map((el) => el.getBoundingClientRect().left))).sort((p, q) => p - q);
  const toCanvas = s1.w / s1Box.width;
  expect(Math.abs((lefts[0]! - (s1Box.x + s1Box.width)) * toCanvas - 80)).toBeLessThan(2);
  if (process.env.INSPA_SHOTS) await page.screenshot({ path: join(process.env.INSPA_SHOTS, "spread-aside.png") });
  await page.getByTestId("editor-spread").getByTestId("editor-spread-collapse").click();
  await expect(row).toHaveCount(0);
  await expect.poll(s2Left).toBe(s2Before.x);
  expect(await frame(page, "s2").evaluate((n) => Number.parseFloat(n.style.top))).toBe(s2Before.y);
  expect(layout()).toBe(fileBefore);
});

// OV-13 alignment guides while a frame is dragged by its header (#561, master doc › E06 Overlay), restored from the
// editor-measure-guides spec #885 folded away. Each drag starts from wherever an earlier test left the frame.
const savedAny = (id: string) => {
  const doc = JSON.parse(readFileSync(join(designDir(app), ".inspa", "workspace.json"), "utf8")) as {
    screens: Array<{ id: string; x: number; y: number; w: number }>;
    scratch?: Array<{ id: string; x: number; y: number; w: number }>;
  };
  return [...doc.screens, ...(doc.scratch ?? [])].find((s) => s.id === id)!;
};

/** The camera's zoom, from the world layer's transform. */
const zoomOf = (page: Page) => page.getByTestId("editor-world").evaluate((el) => new DOMMatrixReadOnly(getComputedStyle(el).transform).a);

/** Fits the canvas, presses `id`'s header (selecting it), lets the camera settle, and returns where to grab it. */
async function grab(page: Page, id: string) {
  await open(page);
  await page.keyboard.press("Shift+!");
  await settle(page);
  const head = frame(page, id).getByTestId("editor-frame-header");
  const h = await box(head);
  await page.mouse.click(h.x + 20, h.y + 11);
  await expect(frame(page, id)).toHaveAttribute("data-selected", "");
  await settle(page);
  const h2 = await box(head);
  return { x: h2.x + 20, y: h2.y + 11 };
}

test("OV-13: a frame dragged to about 80 px beside another snaps to the house gap, with a gap line and an 80 label, and is saved there", async ({ page }) => {
  const at = await grab(page, "s2");
  const zoom = await zoomOf(page);
  // The 80 gap after s1's right edge, from where s1 is now: an earlier test in this worker may have resized it.
  const s1 = savedAny("s1");
  const snapped = s1.x + s1.w + 80;
  // To 3 canvas px past it, within SNAP_PX on screen.
  const dx = (snapped + 3 - savedAny("s2").x) * zoom;
  type Long = { start: number; end: number; name: string };
  await page.evaluate(() => {
    const w = window as unknown as { __long: Long[] };
    w.__long = [];
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) w.__long.push({ start: e.startTime, end: e.startTime + e.duration, name: e.name });
    }).observe({ type: "longtask" });
  });
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  await page.mouse.move(at.x + dx, at.y + 1, { steps: 12 });
  // Mid-drag: the gap guide (horizontal, data-axis="y") and its label, and the frame drawn at the snapped place. Only
  // the s1-s2 gap is asserted: where an earlier test in this worker left s1 narrower (the edge-resize test), s2 lands
  // over d1 and can also snap to an 80 gap above it, a second, vertical guide (#1726).
  const gapGuide = page.locator('[data-testid="editor-guide"][data-axis="y"][data-gap="80"]');
  await expect(gapGuide).toHaveCount(1);
  const gap = page.getByTestId("editor-guides").locator("span", { has: gapGuide }).getByTestId("editor-guide-gap");
  await expect(gap).toHaveText("80");
  await expect(frame(page, "s2")).toHaveCSS("left", `${snapped}px`);
  // The label reads at screen size whatever the zoom (16 px tall), and the line is one device pixel.
  expect(Math.abs((await box(gap)).height - 16)).toBeLessThan(1);
  const line = await box(gapGuide);
  expect(line.height).toBeLessThan(1.5);
  // Its two ends are the two frames' facing edges, on screen.
  const [a, b] = [await box(frame(page, "s1").locator(".ed-frame")), await box(frame(page, "s2").locator(".ed-frame"))];
  expect(Math.abs(line.x - (a.x + a.width))).toBeLessThan(1.5);
  expect(Math.abs(line.x + line.width - b.x)).toBeLessThan(1.5);
  // The screenshot is the test's own work, not the drag's: a long task overlapping it is left out of the reading below;
  // every other one from the press to the save still counts. The message names where each fell (#1726: a 53 ms one
  // failed main once, when it was not recorded).
  const shotFrom = await page.evaluate(() => performance.now());
  await page.screenshot({ path: test.info().outputPath("guides-gap-mid-drag.png") });
  const shotTo = await page.evaluate(() => performance.now());
  await page.mouse.up();
  await expect(page.getByTestId("editor-guides")).toHaveCount(0);
  await expect.poll(() => savedAny("s2").x).toBe(snapped);
  const all = await page.evaluate(() => (window as unknown as { __long: Long[] }).__long);
  const say = (l: Long) => `${Math.round(l.end - l.start)} ms (${l.name}) at ${Math.round(l.start)}`;
  const long = all.filter((l) => l.end < shotFrom || l.start > shotTo).map(say);
  expect(long, `long tasks: ${long.join(", ")} (all: ${all.map(say).join(", ") || "none"}; screenshot ${Math.round(shotFrom)}-${Math.round(shotTo)})`).toEqual(
    [],
  );
  await page.reload();
  await expect(page.getByTestId("editor-frame")).toHaveCount(3, { timeout: 30_000 });
  await expect(frame(page, "s2")).toHaveCSS("left", `${snapped}px`);
});

test("OV-13: a frame's left edge snaps to another's left edge, with a vertical guide on it", async ({ page }) => {
  const start = savedAny("d1").x;
  const at = await grab(page, "d1");
  const zoom = await zoomOf(page);
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  // Out past the slop first, then to 3 canvas px right of s1's left edge (0).
  await page.mouse.move(at.x + 40, at.y, { steps: 4 });
  await page.mouse.move(at.x + (3 - start) * zoom, at.y, { steps: 10 });
  await expect(page.locator('[data-testid="editor-guide"][data-axis="x"][data-at="0"]')).toHaveCount(1);
  await expect(frame(page, "d1")).toHaveCSS("left", "0px");
  await page.screenshot({ path: test.info().outputPath("guides-edge-mid-drag.png") });
  await page.mouse.up();
  await expect(page.getByTestId("editor-guides")).toHaveCount(0);
  await expect.poll(() => savedAny("d1").x).toBe(0);
});

test("OV-13: with ⌘ (Ctrl) held, the same drag does not snap and shows no guide; letting go snaps again", async ({ page }) => {
  const start = savedAny("d1").x;
  const at = await grab(page, "d1");
  const zoom = await zoomOf(page);
  const to = at.x + (3 - start) * zoom;
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  await page.mouse.move(at.x + 40, at.y, { steps: 4 });
  await page.keyboard.down("Control");
  await page.mouse.move(to, at.y, { steps: 6 });
  await expect(page.getByTestId("editor-guides")).toHaveCount(0);
  const left = () => frame(page, "d1").evaluate((el) => parseFloat(el.style.left));
  expect(Math.abs((await left()) - 3)).toBeLessThanOrEqual(1);
  // Letting go of ⌘ mid-drag snaps again on the next move.
  await page.keyboard.up("Control");
  await page.mouse.move(to, at.y + 2);
  await expect(page.locator('[data-testid="editor-guide"][data-axis="x"][data-at="0"]')).toHaveCount(1);
  expect(await left()).toBe(0);
  // ⌘ again, and the release saves the unsnapped place.
  await page.keyboard.down("Control");
  await page.mouse.move(to, at.y);
  await expect(page.getByTestId("editor-guides")).toHaveCount(0);
  await page.mouse.up();
  await page.keyboard.up("Control");
  await expect.poll(() => Math.abs(savedAny("d1").x - 3)).toBeLessThanOrEqual(1);
});

test("a slow page says it is starting, and shows once it has drawn, though one of its images never answers", async ({ page }) => {
  let release = () => {};
  const held = new Promise<void>((r) => (release = r));
  await page.route("https://stuck.example/**", () => {});
  await page.route("**/api/canvas/shot**", (route) => route.abort());
  await page.route(/\/invoices(\?|$)/, async (route) => {
    if (route.request().resourceType() !== "document") return route.continue();
    await held;
    const answer = await route.fetch();
    const body = (await answer.text()).replace("</body>", '<img src="https://stuck.example/a.png" alt=""></body>');
    await route.fulfill({ response: answer, body });
  });
  await open(page);
  const frame = page.locator('[data-frame="s2"]');
  await frame.locator(".ed-frame").dblclick();
  await expect(frame.getByTestId("editor-frame-skeleton")).toHaveText("Starting this page. The first time can take a minute.", { timeout: 15_000 });
  await page.screenshot({ path: test.info().outputPath("starting.png") });
  release();
  await expect(frame.locator("iframe.ed-app")).toHaveCSS("opacity", "1", { timeout: 20_000 });
  await expect(frame.getByTestId("editor-frame-skeleton")).toHaveCount(0);
});
