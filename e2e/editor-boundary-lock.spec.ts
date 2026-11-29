// Playwright project `editor-boundary-lock` (derived from this file, see e2e/projects.mjs): the new editor's component
// boundary (#561 OV-10, master doc › E06 Overlay) on examples/ledgerly's Invoices, behind `?editor=2`:
//   1. ↵ on a selected StatusPill instance enters it: a purple edge at the instance's box, the rest of the frame
//      dimmed to about 35% (a pixel check), the chip "◇ StatusPill · inside"; hover stays inside; Esc leaves.
//   2. ↵ on an element that isn't an instance doesn't enter; double-click on a selected instance does.
//   3. OV-11: L on the selected PageHeader locks it from agents: the grey lock chip "PageHeader · locked" on the
//      selection and on hover, `GET /api/controls` lists it, an agent edit on it is refused, a hand edit still works,
//      the live region says it; L again unlocks. In Simple the lock still shows and there is no boundary.
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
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
  app = makeDemoCopy(".e2e-editor-boundary-");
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

async function rectOf(page: Page, testId: string): Promise<Rect> {
  return page.getByTestId(testId).evaluate((el) => {
    const r = el.getBoundingClientRect();
    return { x: r.left, y: r.top, width: r.width, height: r.height };
  });
}

function near(a: Rect, b: Rect) {
  expect(Math.abs(a.x - b.x), `x ${a.x} vs ${b.x}`).toBeLessThanOrEqual(1);
  expect(Math.abs(a.y - b.y), `y ${a.y} vs ${b.y}`).toBeLessThanOrEqual(1);
  expect(Math.abs(a.width - b.width), `width ${a.width} vs ${b.width}`).toBeLessThanOrEqual(1);
  expect(Math.abs(a.height - b.height), `height ${a.height} vs ${b.height}`).toBeLessThanOrEqual(1);
}

const center = (r: Rect) => ({ x: r.x + r.width / 2, y: r.y + r.height / 2 });

/** Waits until the camera stops moving (the inspector opening eases the selection clear of it, #545). */
async function settle(page: Page) {
  await expect
    .poll(async () => {
      const x = (await rectIn(page, ".pill")).x;
      await page.waitForTimeout(120);
      return Math.abs((await rectIn(page, ".pill")).x - x);
    })
    .toBeLessThan(0.5);
}

async function selectPill(page: Page, n = 0) {
  const p = center(await rectIn(page, ".pill", n));
  await page.mouse.move(p.x, p.y);
  await expect(page.getByTestId("editor-hover")).toHaveAttribute("data-name", "StatusPill");
  await page.mouse.down();
  await page.mouse.up();
  await expect(page.getByTestId("editor-selchip")).toHaveText("◇ StatusPill");
  await settle(page);
}

/** The spread (max − min) of the grey levels of the window's pixels in `r`: a 35% dim leaves about 35% of it. */
async function spread(page: Page, r: Rect): Promise<number> {
  const png = await page.screenshot({ clip: { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) } });
  return page.evaluate(async (b64) => {
    const img = new Image();
    img.src = `data:image/png;base64,${b64}`;
    await img.decode();
    const c = document.createElement("canvas");
    c.width = img.width;
    c.height = img.height;
    const g = c.getContext("2d")!;
    g.drawImage(img, 0, 0);
    const d = g.getImageData(0, 0, c.width, c.height).data;
    let lo = 255;
    let hi = 0;
    for (let i = 0; i < d.length; i += 4) {
      const v = 0.299 * d[i]! + 0.587 * d[i + 1]! + 0.114 * d[i + 2]!;
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
    return hi - lo;
  }, png.toString("base64"));
}

test("OV-10: ↵ enters a StatusPill: purple edge, the frame outside dims to ~35%, chip 'inside', hover stays in; Esc leaves", async ({ page }) => {
  await open(page);
  await selectPill(page, 0);
  // Another pill, outside the one we enter, to read the dim and the hover on.
  const other = await rectIn(page, ".pill", 1);
  const before = await spread(page, other);
  expect(before, "the other pill has some contrast to dim").toBeGreaterThan(40);

  await page.keyboard.press("Enter");
  await expect(page.getByTestId("editor-boundary")).toBeVisible();
  await expect(page.getByTestId("editor-selchip")).toHaveText("◇ StatusPill · inside");
  await expect(page.getByTestId("editor-overlay-live")).toHaveText(/Inside StatusPill/);
  near(await rectOf(page, "editor-boundary"), await rectIn(page, ".pill", 0));
  // The clip is the frame's rect, so the dim never leaves the frame.
  const frame = await page.locator("iframe.ed-app").boundingBox();
  if (!frame) throw new Error("no frame");
  near(await rectOf(page, "editor-boundary-clip"), frame);
  // Purple, one CSS px.
  const edge = await page.getByTestId("editor-boundary").evaluate((el) => getComputedStyle(el).borderTopWidth);
  expect(edge).toBe("1px");
  // Outside the instance the frame reads at about 35%: its contrast shrinks to about a third.
  const after = await spread(page, other);
  const ratio = after / before;
  expect(ratio, `contrast ${after} / ${before}`).toBeGreaterThan(0.25);
  expect(ratio, `contrast ${after} / ${before}`).toBeLessThan(0.45);

  // Hover is confined inside: the other pill doesn't outline.
  await page.mouse.move(center(other).x, center(other).y);
  await page.waitForTimeout(150);
  await expect(page.getByTestId("editor-hover")).toBeHidden();
  // A press there keeps the selection inside.
  await page.mouse.down();
  await page.mouse.up();
  await expect(page.getByTestId("editor-selchip")).toHaveText("◇ StatusPill · inside");

  // Esc leaves the boundary only: the selection stays.
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("editor-boundary")).toHaveCount(0);
  await expect(page.getByTestId("editor-selchip")).toHaveText("◇ StatusPill");
  await expect(page.getByTestId("editor-overlay-live")).toHaveText("Left StatusPill");
  // And the frame is the whole frame again: the other pill outlines on hover.
  await page.mouse.move(center(other).x, center(other).y + 1);
  await expect(page.getByTestId("editor-hover")).toHaveAttribute("data-name", "StatusPill");
});

test("OV-10: double-click on a selected instance enters; ↵ on an element that isn't an instance doesn't", async ({ page }) => {
  await open(page);
  await selectPill(page, 0);
  const p = center(await rectIn(page, ".pill", 0));
  await page.mouse.dblclick(p.x, p.y);
  await expect(page.getByTestId("editor-boundary")).toBeVisible();
  await expect(page.getByTestId("editor-selchip")).toHaveText("◇ StatusPill · inside");
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("editor-boundary")).toHaveCount(0);

  // ⌘-click (Ctrl) reaches the deepest element: a table header cell, not a component instance.
  const th = center(await rectIn(page, "th"));
  await page.mouse.move(th.x, th.y);
  await page.keyboard.down("Control");
  await page.mouse.move(th.x + 1, th.y);
  await page.mouse.down();
  await page.mouse.up();
  await page.keyboard.up("Control");
  await expect(page.getByTestId("editor-selchip")).toHaveText("th");
  await page.keyboard.press("Enter");
  await page.waitForTimeout(150);
  await expect(page.getByTestId("editor-boundary")).toHaveCount(0);
  await expect(page.getByTestId("editor-selchip")).not.toHaveText(/inside/);
});

async function controls(page: Page): Promise<string[]> {
  const res = await page.request.get(new URL("/api/controls", baseUrl).toString());
  expect(res.ok()).toBeTruthy();
  return ((await res.json()) as { locks: string[] }).locks;
}

async function selectHeader(page: Page) {
  const r = await rectIn(page, ".page-header");
  // The header's own padding, left of its title: the PageHeader instance, not a child.
  const p = { x: r.x + 4, y: r.y + r.height / 2 };
  await page.mouse.move(p.x, p.y);
  await expect(page.getByTestId("editor-hover")).toHaveAttribute("data-name", "PageHeader");
  await page.mouse.down();
  await page.mouse.up();
  await expect(page.getByTestId("editor-selchip")).toContainText("PageHeader");
  return p;
}

test("OV-11: L locks the PageHeader from agents: grey chip on selection and hover, the agent is refused; L unlocks", async ({ page }) => {
  await open(page);
  expect(await controls(page)).toEqual([]);
  const at = await selectHeader(page);
  await expect(page.getByTestId("editor-selchip")).toHaveText("◇ PageHeader");

  await page.keyboard.press("l");
  await expect(page.getByTestId("editor-selchip")).toHaveText("PageHeader · locked");
  await expect(page.getByTestId("editor-selchip")).toHaveClass(/k-selchip--lock/);
  await expect(page.getByTestId("editor-overlay-live")).toHaveText("PageHeader locked from agents");
  await expect.poll(() => controls(page)).toHaveLength(1);
  const [key] = await controls(page);
  expect(key).toMatch(/\.tsx:\d+$/);
  // The selection box stays blue: a locked element is still yours to edit.
  await expect(page.getByTestId("editor-sel")).not.toHaveClass(/lock/);
  // The editor draws the mark itself; the in-frame overlay draws no second one.
  await expect(page.frameLocator("iframe.ed-app").locator('[data-inspa-overlay="lock-marker"]')).toHaveCount(0);

  // An agent edit on it is refused before the agent runs (core's check, not re-implemented).
  // Posted from the editor's page: the server takes edits only from the Inspa UI's origin.
  const refused = await page.evaluate(async (src) => {
    const res = await fetch("/api/edit", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ selection: { src }, prompt: "make it bold" }),
    });
    return res.text();
  }, `${key}:1`);
  expect(refused).toContain("locked from the agent");

  // Hover on it with something else selected: the grey outline and the lock chip.
  await selectPill(page, 0);
  await page.mouse.move(at.x, at.y);
  await expect(page.getByTestId("editor-hover")).toHaveClass(/k-hover--lock/);
  await expect(page.getByTestId("editor-lockchip-hover")).toBeVisible();
  await expect(page.getByTestId("editor-lockchip-hover")).toHaveText("PageHeader · locked");
  // An unlocked element's hover stays blue, with no lock chip.
  const pill = center(await rectIn(page, ".pill", 1));
  await page.mouse.move(pill.x, pill.y);
  await expect(page.getByTestId("editor-hover")).toHaveAttribute("data-name", "StatusPill");
  await expect(page.getByTestId("editor-hover")).not.toHaveClass(/k-hover--lock/);
  await expect(page.getByTestId("editor-lockchip-hover")).toBeHidden();

  // L again unlocks.
  await selectHeader(page);
  await expect(page.getByTestId("editor-selchip")).toHaveText("PageHeader · locked");
  await page.keyboard.press("l");
  await expect(page.getByTestId("editor-selchip")).toHaveText("◇ PageHeader");
  await expect(page.getByTestId("editor-overlay-live")).toHaveText("PageHeader unlocked for agents");
  await expect.poll(() => controls(page)).toEqual([]);
});

test("OV-11: in Simple the lock still shows; there is no component boundary", async ({ page }) => {
  await open(page);
  await page.getByTestId("editor-depth-simple").click();
  await selectHeader(page);
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("editor-boundary")).toHaveCount(0);
  await selectHeader(page);
  await page.keyboard.press("l");
  await expect(page.getByTestId("editor-selchip")).toHaveText("PageHeader · locked");
  await expect.poll(() => controls(page)).toHaveLength(1);
  await page.keyboard.press("l");
  await expect.poll(() => controls(page)).toEqual([]);
});

test("OV-11: a locked element is still yours: its text is edited by hand", async ({ page }) => {
  await open(page);
  // ⌘-click (Ctrl) the "Customer" header cell: literal text in InvoiceTable.tsx.
  const th = center(await rectIn(page, "th"));
  await page.mouse.move(th.x, th.y);
  await page.keyboard.down("Control");
  await page.mouse.move(th.x + 1, th.y);
  await page.mouse.down();
  await page.mouse.up();
  await page.keyboard.up("Control");
  await expect(page.getByTestId("editor-selchip")).toHaveText("th");
  await page.keyboard.press("l");
  await expect(page.getByTestId("editor-selchip")).toHaveText("th · locked");
  await expect.poll(() => controls(page)).toHaveLength(1);

  const src = await page.frameLocator("iframe.ed-app").locator("th").first().getAttribute("data-inspa-src");
  expect(src).toBeTruthy();
  const file = join(app, "src", "billing", "InvoiceTable.tsx");
  const res = await page.evaluate(async (s) => {
    const r = await fetch("/api/text-edit", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ src: s, text: "Client", expect: "Customer" }),
    });
    return { status: r.status, body: await r.text() };
  }, src!);
  expect(res.body, "a hand edit is never refused for the lock").not.toMatch(/lock/i);
  expect(res.status).toBe(200);
  await expect.poll(() => readFileSync(file, "utf8")).toContain(">Client</th>");

  await page.keyboard.press("l");
  await expect.poll(() => controls(page)).toEqual([]);
});
