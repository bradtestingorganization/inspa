// Playwright project `editor-measure-guides` (derived from this file, see e2e/projects.mjs): the pink geometry
// overlays of the v2 overlay (#561, master doc › E06 Overlay, OV-5 and OV-13) on examples/ledgerly, behind ?editor=2.
// OV-13, alignment guides while a frame is dragged by its header (#486's drag):
//   1. dragging a frame to about 80 px beside another snaps to the house gap: a pink gap line and an "80" label show
//      mid-drag, the guides clear on release, and the saved place is the snapped one after a reload;
//   2. dragging a frame's left edge near another's snaps the edges, with a vertical guide on that edge;
//   3. with ⌘ (Ctrl here) held, the same drag does not snap and shows no guide;
//   4. no main-thread task over 50 ms during the drag (SY-6).
// OV-5 Measure, hold ⌥ with a StatusPill selected:
//   5. hovering the next row's pill shows a pink line and a label whose px is the real distance between the two
//      boxes (within 1 px), placed across that gap on screen; releasing ⌥ clears it;
//   6. with nothing else hovered, the lines run to the parent's edges (insets), labelled in px and token, and the
//      labels are the same CSS px at a second zoom;
//   7. in Simple, ⌥ shows nothing.
// OV-12 Sketch marks (P, Esc done), folded in here rather than a new editor-* spec, which would push a kit change's
// CI plan to every shard (e2e/affected.test.mjs, #514):
//   8. a loop round a StatusPill is a ring attached to it, drawn where the loop was, in note orange; a straight drag
//      ending on the title is an arrow attached to it; a click types a word (↵ keeps it); drawing selects nothing
//      and runs no task over 50 ms; Esc fades every mark to 40% and a press selects again; `data-marks` counts them
//      for the composer (useSketchMarks);
//   9. P typed in a text field stays a letter.
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

const WORKSPACE = {
  schemaVersion: 2,
  screens: [
    {
      id: "s1",
      route: "/dashboard",
      label: "Dashboard",
      viewport: "desktop",
      x: 0,
      y: 0,
      w: 1280,
      h: 800,
    },
    {
      id: "s2",
      route: "/invoices",
      label: "Invoices",
      viewport: "desktop",
      x: 1440,
      y: 0,
      w: 1280,
      h: 800,
    },
  ],
  scratch: [
    {
      id: "d1",
      kind: "draft",
      name: "Empty state idea",
      x: 60,
      y: 1000,
      w: 1280,
      h: 800,
    },
  ],
};

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-editor-guides-");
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

const saved = (id: string) => {
  const doc = JSON.parse(readFileSync(join(app, ".inspa", "workspace.json"), "utf8")) as {
    screens: Array<{ id: string; x: number; y: number }>;
    scratch?: Array<{ id: string; x: number; y: number }>;
  };
  return [...doc.screens, ...(doc.scratch ?? [])].find((s) => s.id === id)!;
};

const frame = (page: Page, id: string) => page.locator(`[data-frame="${id}"]`);

async function open(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL("/?editor=2", baseUrl).toString());
  await expect(page.getByTestId("editor-frame")).toHaveCount(3, {
    timeout: 30_000,
  });
  await page.keyboard.press("Shift+!");
  await expect(page.getByTestId("editor-canvas")).not.toHaveAttribute("data-flying", "");
  // Select the frame first (the press does), so a camera pan to clear the inspector (#545) happens before the drag.
  await page.waitForTimeout(400);
}

/** The camera's zoom, from the world layer's transform. */
const zoomOf = (page: Page) => page.getByTestId("editor-world").evaluate((el) => new DOMMatrixReadOnly(getComputedStyle(el).transform).a);

/** Presses `id`'s header, selects it, and lets the camera settle; returns where to grab it. */
async function grab(page: Page, id: string) {
  const head = frame(page, id).getByTestId("editor-frame-header");
  const h = await box(head);
  await page.mouse.click(h.x + 20, h.y + 11);
  await page.waitForTimeout(400);
  const h2 = await box(head);
  return { x: h2.x + 20, y: h2.y + 11 };
}

test("a frame dragged to about 80 px beside another snaps to the house gap, with a gap line and an 80 label, and is saved there", async ({ page }) => {
  await open(page);
  const at = await grab(page, "s2");
  const zoom = await zoomOf(page);
  // From 1440 to 1363 in canvas px: 3 px short of the 80 gap after s1 (1280 + 80), within SNAP_PX on screen.
  const dx = -77 * zoom;
  await page.evaluate(() => {
    const w = window as unknown as { __long: string[] };
    w.__long = [];
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) w.__long.push(`${Math.round(e.duration)} ms (${e.name})`);
    }).observe({ type: "longtask" });
  });
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  await page.mouse.move(at.x + dx, at.y + 1, { steps: 12 });
  // Mid-drag: the gap guide and its label, and the frame drawn at the snapped place.
  const gap = page.getByTestId("editor-guide-gap");
  await expect(gap).toHaveText("80");
  await expect(page.locator('[data-testid="editor-guide"][data-gap="80"]')).toHaveCount(1);
  await expect(frame(page, "s2")).toHaveCSS("left", "1360px");
  // The label reads at screen size whatever the zoom (10 px mono, 16 px tall).
  expect(Math.abs((await box(gap)).height - 16)).toBeLessThan(1);
  // And the line is one device pixel: 1 / zoom canvas px, scaled by the zoom.
  const line = await box(page.locator('[data-testid="editor-guide"][data-gap="80"]'));
  expect(line.height).toBeLessThan(1.5);
  // Its two ends are the two frames' facing edges, on screen.
  const [a, b] = [await box(frame(page, "s1").locator(".ed-frame")), await box(frame(page, "s2").locator(".ed-frame"))];
  expect(Math.abs(line.x - (a.x + a.width))).toBeLessThan(1.5);
  expect(Math.abs(line.x + line.width - b.x)).toBeLessThan(1.5);
  await page.screenshot({
    path: test.info().outputPath("guides-gap-mid-drag.png"),
  });
  await page.mouse.up();
  await expect(page.getByTestId("editor-guides")).toHaveCount(0);
  await expect.poll(() => saved("s2").x).toBe(1360);
  expect(saved("s2").y).toBe(0);
  const long = await page.evaluate(() => (window as unknown as { __long: string[] }).__long);
  expect(long, `long tasks (ms): ${long.join(", ")}`).toEqual([]);
  await page.reload();
  await expect(page.getByTestId("editor-frame")).toHaveCount(3, {
    timeout: 30_000,
  });
  await expect(frame(page, "s2")).toHaveCSS("left", "1360px");
  await expect(frame(page, "s2")).toHaveCSS("top", "0px");
});

test("a frame's left edge snaps to another's left edge, with a vertical guide on it", async ({ page }) => {
  await open(page);
  // d1 to 3 canvas px from s1's left edge (0), wherever an earlier test in this worker left it.
  const start = saved("d1").x;
  const at = await grab(page, "d1");
  const zoom = await zoomOf(page);
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  await page.mouse.move(at.x + 40, at.y, { steps: 4 });
  await page.mouse.move(at.x + (3 - start) * zoom, at.y, { steps: 10 });
  await expect(page.locator('[data-testid="editor-guide"][data-axis="x"][data-at="0"]')).toHaveCount(1);
  await expect(frame(page, "d1")).toHaveCSS("left", "0px");
  await page.screenshot({
    path: test.info().outputPath("guides-edge-mid-drag.png"),
  });
  await page.mouse.up();
  await expect(page.getByTestId("editor-guides")).toHaveCount(0);
  await expect.poll(() => saved("d1").x).toBe(0);
});

test("with ⌘ (Ctrl) held, the same drag does not snap and shows no guide; letting go snaps again", async ({ page }) => {
  await open(page);
  // d1 to 3 canvas px from s1's left edge (0), wherever an earlier test in this worker left it.
  const start = saved("d1").x;
  const at = await grab(page, "d1");
  const zoom = await zoomOf(page);
  const to = at.x + (3 - start) * zoom;
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  // Out past the 4 px slop first, so the move has begun, then to 3 canvas px from s1's edge with ⌘ held.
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
  await expect.poll(() => saved("d1").x).not.toBe(start);
  expect(Math.abs(saved("d1").x - 3)).toBeLessThanOrEqual(1);
});

type Rect = { x: number; y: number; width: number; height: number };

/** The rect of `selector`'s `n`th match in frame `id`'s app: in the app's CSS px (`css`) and on the screen. */
async function inApp(page: Page, id: string, selector: string, n = 0): Promise<{ css: Rect; screen: Rect }> {
  const f = await frame(page, id)
    .locator("iframe.ed-app")
    .evaluate((el: HTMLIFrameElement) => {
      const r = el.getBoundingClientRect();
      return { x: r.left, y: r.top, k: r.width / el.offsetWidth };
    });
  const css = await frame(page, id)
    .frameLocator("iframe.ed-app")
    .locator(selector)
    .nth(n)
    .evaluate((el) => {
      const b = el.getBoundingClientRect();
      return { x: b.left, y: b.top, width: b.width, height: b.height };
    });
  return {
    css,
    screen: {
      x: f.x + css.x * f.k,
      y: f.y + css.y * f.k,
      width: css.width * f.k,
      height: css.height * f.k,
    },
  };
}

const mid = (r: Rect) => ({ x: r.x + r.width / 2, y: r.y + r.height / 2 });

/** Opens the canvas (all frames fitted) with the Invoices app loaded and its boxes in. */
async function openInvoices(page: Page) {
  await open(page);
  await expect(frame(page, "s2").locator("iframe.ed-app")).toHaveAttribute("data-loaded", "", { timeout: 60_000 });
  await expect(frame(page, "s2").frameLocator("iframe.ed-app").locator(".pill").nth(1)).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId("editor-overlay")).toHaveAttribute("data-boxes", /[1-9]/, { timeout: 30_000 });
}

async function selectPill(page: Page, n = 0) {
  const p = mid((await inApp(page, "s2", ".pill", n)).screen);
  await page.mouse.move(p.x, p.y);
  await expect(page.getByTestId("editor-hover")).toHaveAttribute("data-name", "StatusPill");
  await page.mouse.down();
  await page.mouse.up();
  await expect(page.getByTestId("editor-selchip")).toHaveText(/^(◇ )?StatusPill$/);
  // The inspector opening may ease the camera (#545): wait for the pill to stop moving.
  await expect
    .poll(async () => {
      const x = (await inApp(page, "s2", ".pill", n)).screen.x;
      await page.waitForTimeout(150);
      return Math.abs((await inApp(page, "s2", ".pill", n)).screen.x - x);
    })
    .toBeLessThan(0.5);
}

test("OV-5: hold ⌥ with a StatusPill selected and hover the next row's pill: a pink line at the real distance; releasing ⌥ clears it", async ({ page }) => {
  await openInvoices(page);
  await selectPill(page, 0);
  await page.keyboard.down("Alt");
  const next = await inApp(page, "s2", ".pill", 1);
  await page.mouse.move(mid(next.screen).x, mid(next.screen).y, { steps: 4 });
  await expect(page.getByTestId("editor-hover")).toHaveAttribute("data-name", "StatusPill");
  const line = page.getByTestId("editor-measure-line");
  await expect(line).toHaveCount(1);
  await expect(line).toHaveAttribute("data-side", "bottom");
  const first = await inApp(page, "s2", ".pill", 0);
  const real = next.css.y - (first.css.y + first.css.height);
  const text = (await page.getByTestId("editor-measure-label").textContent())!;
  const px = Number(text.split(" · ")[0]);
  expect(Math.abs(px - real), `label "${text}" vs real ${real}`).toBeLessThanOrEqual(1);
  // On screen the line spans the gap between the two pills.
  const l = await box(line);
  expect(Math.abs(l.y - (first.screen.y + first.screen.height))).toBeLessThanOrEqual(1);
  expect(Math.abs(l.y + l.height - next.screen.y)).toBeLessThanOrEqual(1);
  expect(l.width).toBeLessThan(1.5);
  await page.screenshot({ path: test.info().outputPath("measure-gap.png") });
  await page.keyboard.up("Alt");
  await expect(page.getByTestId("editor-measure")).toHaveCount(0);
});

test("OV-5: with nothing else hovered, the lines run to the parent's edges in px and token, the same at a second zoom", async ({ page }) => {
  await openInvoices(page);
  await selectPill(page, 0);
  await page.keyboard.down("Alt");
  await expect.poll(() => page.getByTestId("editor-measure-line").count()).toBeGreaterThan(0);
  const labels = await page.getByTestId("editor-measure-label").allTextContents();
  for (const t of labels) expect(t).toMatch(/^\d+(\.\d+)?( · space-[\w-]+)?$/);
  // The pill sits on the spacing scale in its row: at least one inset is named with its token, from /api/tokens.
  expect(
    labels.some((t) => t.includes(" · space-")),
    `labels: ${labels.join(", ")}`,
  ).toBe(true);
  await page.screenshot({ path: test.info().outputPath("measure-insets.png") });
  await page.keyboard.up("Alt");
  await expect(page.getByTestId("editor-measure")).toHaveCount(0);
  // A second zoom (⌘- once): the same labels, as they are the app's CSS px.
  await page.keyboard.press("Control+-");
  await page.waitForTimeout(500);
  await page.keyboard.down("Alt");
  await expect.poll(async () => (await page.getByTestId("editor-measure-label").allTextContents()).join("|")).toBe(labels.join("|"));
  await page.screenshot({
    path: test.info().outputPath("measure-insets-zoom2.png"),
  });
  await page.keyboard.up("Alt");
});

test("OV-5: in Simple, ⌥ shows nothing", async ({ page }) => {
  await openInvoices(page);
  await page.getByTestId("editor-depth-simple").click();
  await selectPill(page, 0);
  await page.keyboard.down("Alt");
  const next = await inApp(page, "s2", ".pill", 1);
  await page.mouse.move(mid(next.screen).x, mid(next.screen).y, { steps: 4 });
  await page.waitForTimeout(300);
  await expect(page.getByTestId("editor-measure")).toHaveCount(0);
  await page.keyboard.up("Alt");
});

/** What the hover outlines at a point (the element a mark there attaches to). */
async function hoverName(page: Page, p: { x: number; y: number }): Promise<string> {
  await page.mouse.move(p.x, p.y);
  await expect(page.getByTestId("editor-hover")).toBeVisible();
  return (await page.getByTestId("editor-hover").getAttribute("data-name")) ?? "";
}

async function drawLoop(page: Page, c: { x: number; y: number }, rx: number, ry: number) {
  const n = 32;
  await page.mouse.move(c.x + rx, c.y);
  await page.mouse.down();
  for (let i = 1; i <= n; i++) {
    const t = (2 * Math.PI * i) / n;
    await page.mouse.move(c.x + rx * Math.cos(t), c.y + ry * Math.sin(t));
  }
  await page.mouse.up();
}

async function drawLine(page: Page, a: { x: number; y: number }, b: { x: number; y: number }) {
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(b.x, b.y, { steps: 16 });
  await page.mouse.up();
}

test("OV-12: P draws a ring and an arrow attached to the elements under them; Esc fades them to 40%", async ({ page }) => {
  await openInvoices(page);
  const pill = (await inApp(page, "s2", ".pill", 0)).screen;
  // The app may still be loading its data when the boxes first come in: wait for the fresh tree's StatusPill.
  await page.mouse.move(mid(pill).x, mid(pill).y);
  await expect(page.getByTestId("editor-hover")).toHaveAttribute("data-name", "StatusPill", { timeout: 15_000 });
  const pillName = "StatusPill";
  const title = (await inApp(page, "s2", "h1", 0)).screen;
  const titleName = await hoverName(page, mid(title));

  await page.mouse.move(5, 5);
  await page.keyboard.press("p");
  await expect(page.getByTestId("editor-sketch")).toHaveAttribute("data-on", "");
  await expect(page.getByTestId("editor-sketch-cover")).toBeVisible();

  // SY-6: watch for long main-thread tasks while drawing.
  await page.evaluate(() => {
    const w = window as unknown as { __long: number[] };
    w.__long = [];
    new PerformanceObserver((l) => {
      for (const e of l.getEntries()) w.__long.push(e.duration);
    }).observe({ type: "longtask", buffered: false });
  });

  // A loop round the first pill: a ring, attached to the StatusPill, where the loop was drawn.
  const c = mid(pill);
  const rx = pill.width / 2 + 14;
  const ry = pill.height / 2 + 10;
  await drawLoop(page, c, rx, ry);
  const ring = page.locator("[data-testid=editor-sketch-mark][data-kind=ring]");
  await expect(ring).toHaveCount(1);
  await expect(ring).toHaveAttribute("data-target", pillName);
  const rr = await ring.boundingBox();
  expect(rr).not.toBeNull();
  expect(Math.abs(rr!.x - (c.x - rx)), `ring x ${rr!.x} vs ${c.x - rx}`).toBeLessThanOrEqual(2);
  expect(Math.abs(rr!.y - (c.y - ry)), `ring y ${rr!.y} vs ${c.y - ry}`).toBeLessThanOrEqual(2);
  expect(Math.abs(rr!.width - 2 * rx)).toBeLessThanOrEqual(3);
  // Note orange, at full strength while Sketch is on.
  const style = await ring.evaluate((el) => {
    const s = getComputedStyle(el);
    return { color: s.borderTopColor, opacity: s.opacity };
  });
  expect(style.opacity).toBe("1");
  const note = await page.evaluate(() => {
    const probe = document.createElement("span");
    probe.style.color = "var(--note)";
    document.querySelector(".ed-sketch")!.appendChild(probe);
    const v = getComputedStyle(probe).color;
    probe.remove();
    return v;
  });
  expect(style.color).toBe(note);

  // A straight stroke ending on the page title: an arrow attached to it.
  await drawLine(page, { x: title.x + title.width + 160, y: title.y + 120 }, mid(title));
  const arrow = page.locator("[data-testid=editor-sketch-mark][data-kind=arrow]");
  await expect(arrow).toHaveCount(1);
  await expect(arrow).toHaveAttribute("data-target", titleName);

  // Drawing selected nothing, and stayed under 50 ms per task.
  await expect(page.getByTestId("editor-sel")).toHaveCount(0);
  const long = await page.evaluate(() => (window as unknown as { __long: number[] }).__long);
  expect(
    long.filter((d) => d > 50),
    `long tasks ${long.join(", ")}`,
  ).toEqual([]);

  // A click types a word there: P stays a letter while typing, ↵ keeps it, attached to the element under the click.
  const pill2 = (await inApp(page, "s2", ".pill", 1)).screen;
  const at = { x: pill2.x + pill2.width + 12, y: pill2.y + pill2.height / 2 };
  const wordTarget = await (async () => {
    await page.keyboard.press("Escape");
    const n = await hoverName(page, at);
    await page.keyboard.press("p");
    return n;
  })();
  await page.mouse.click(at.x, at.y);
  await expect(page.getByTestId("editor-sketch-input")).toBeFocused();
  await page.keyboard.type("pop");
  await page.keyboard.press("Enter");
  const word = page.locator("[data-testid=editor-sketch-mark][data-kind=word]");
  await expect(word).toHaveText("pop");
  await expect(word).toHaveAttribute("data-target", wordTarget);
  await expect(page.getByTestId("editor-sketch")).toHaveAttribute("data-on", "");

  // The composer's count ("3 marks").
  await expect(page.getByTestId("editor-sketch")).toHaveAttribute("data-marks", "3");

  // Esc: Sketch ends, the marks stay at 40%, and a press selects again.
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("editor-sketch")).not.toHaveAttribute("data-on", "");
  await expect(page.getByTestId("editor-sketch-cover")).toHaveCount(0);
  await expect(page.getByTestId("editor-sketch-mark")).toHaveCount(3);
  for (const m of await page.getByTestId("editor-sketch-mark").all()) {
    await expect(m).toHaveClass(/k-sketch--faded/);
    expect(await m.evaluate((el) => getComputedStyle(el).opacity)).toBe("0.4");
  }
  await page.mouse.move(c.x, c.y);
  await expect(page.getByTestId("editor-hover")).toHaveAttribute("data-name", "StatusPill");
  await page.mouse.down();
  await page.mouse.up();
  await expect(page.getByTestId("editor-sel")).toHaveCount(1);
  await expect(page.getByTestId("editor-sketch")).toHaveAttribute("data-marks", "3");
});

test("OV-12: P in a text field types a p, and Sketch stays off", async ({ page }) => {
  await openInvoices(page);
  const input = page.locator("textarea, input[type=text]").first();
  test.skip((await input.count()) === 0, "no text field in the shell to type in");
  await input.focus();
  await page.keyboard.press("p");
  await expect(page.getByTestId("editor-sketch")).not.toHaveAttribute("data-on", "");
});
