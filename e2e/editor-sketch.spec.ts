// Playwright project `editor-sketch` (derived from this file, see e2e/projects.mjs): the new editor's Sketch tool
// (#561 OV-12, master doc › E06 Overlay) on examples/ledgerly's Invoices, behind `?editor=2`:
//   1. P turns Sketch on; a loop drawn round a StatusPill is a ring mark in note orange, attached to that StatusPill,
//      drawn where the loop was; a straight drag ending on another element is an arrow attached to it. Drawing
//      selects nothing, and no main-thread task runs over 50 ms while drawing (SY-6).
//   2. Esc ends Sketch: the marks stay, faded to 40%, and the press reaches the app's elements again (select works).
//   3. A click types a word there (↵ keeps it), attached to the element under it.
//   4. The marks are counted for the composer (`data-marks`, what `useSketchMarks()` returns).
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

const WORKSPACE = {
  schemaVersion: 2,
  screens: [{ id: "s2", route: "/invoices", label: "Invoices", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 }],
  sections: [],
  flows: [],
};

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-editor-sketch-");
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

type Rect = { x: number; y: number; width: number; height: number };

async function open(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL("/?editor=2", baseUrl).toString());
  await expect(page.getByTestId("editor")).toBeVisible({ timeout: 30_000 });
  const iframe = page.locator("iframe.ed-app");
  await expect(iframe).toHaveAttribute("data-loaded", "", { timeout: 60_000 });
  await expect(page.frameLocator("iframe.ed-app").locator(".pill").first()).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId("editor-overlay")).toHaveAttribute("data-boxes", /[1-9]/, { timeout: 30_000 });
}

/** The on-screen rect of `selector`'s `n`th match inside the frame. */
async function rectIn(page: Page, selector: string, n = 0): Promise<Rect> {
  const f = await page.locator("iframe.ed-app").evaluate((el: HTMLIFrameElement) => {
    const r = el.getBoundingClientRect();
    return { x: r.left, y: r.top, k: r.width / el.offsetWidth };
  });
  const r = await page
    .frameLocator("iframe.ed-app")
    .locator(selector)
    .nth(n)
    .evaluate((el) => {
      const b = el.getBoundingClientRect();
      return { x: b.left, y: b.top, width: b.width, height: b.height };
    });
  return { x: f.x + r.x * f.k, y: f.y + r.y * f.k, width: r.width * f.k, height: r.height * f.k };
}

const center = (r: Rect) => ({ x: r.x + r.width / 2, y: r.y + r.height / 2 });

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
  await open(page);
  const pill = await rectIn(page, ".pill", 0);
  const pillName = await hoverName(page, center(pill));
  expect(pillName).toBe("StatusPill");
  const title = await rectIn(page, "h1");
  const titleName = await hoverName(page, center(title));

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
  const c = center(pill);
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
  await drawLine(page, { x: title.x + title.width + 160, y: title.y + 120 }, center(title));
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
  const pill2 = await rectIn(page, ".pill", 1);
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
  await open(page);
  const input = page.locator("textarea, input[type=text]").first();
  test.skip((await input.count()) === 0, "no text field in the shell to type in");
  await input.focus();
  await page.keyboard.press("p");
  await expect(page.getByTestId("editor-sketch")).not.toHaveAttribute("data-on", "");
});
