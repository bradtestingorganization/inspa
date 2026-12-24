// Playwright project `editor-draw-inspector` (derived from this file, see e2e/projects.mjs): the inspector's Draw section
// for drawn layers (master doc › E16 › DR-6, PM-Specs-WF › WF-5; #1696) in the editor over the real daemon on
// examples/ledgerly, with the fake agent.
//   1. More, Change how it looks on a drawn frame opens the Draw section; its fill picked from the colour token list is stored as a
//      token reference, not a hex;
//   2. a typed raw #3b82f6 carries the off-token mark; Snap to <token> replaces it with the nearest token, and one ⌘Z
//      takes the snap back;
//   3. after the snap the stored drawing has 0 raw values on the edited properties.
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { type APIRequestContext, expect, type Page, type Request, test } from "@playwright/test";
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
  app = makeDemoCopy(".e2e-editor-draw-inspector-");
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

type Saved = { scene?: { layers?: Array<{ id: string; kind: string; style?: { fill?: { token?: string; value?: string } } }> } | null };
const saved = async (request: APIRequestContext) => (await (await request.get(new URL("/api/draft-scene", baseUrl).toString())).json()) as Saved;
const savedFill = async (request: APIRequestContext) => (await saved(request)).scene?.layers?.find((l) => l.kind === "frame")?.style?.fill;

// A drawing is saved a moment after it is made: wait for no save in flight before the page goes (as editor-draw does).
const isSave = (r: Request) => r.method() === "PUT" && new URL(r.url()).pathname === "/api/draft-scene";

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

/** Draws a frame in the gap between the two app frames; it is left selected. */
async function drawFrame(page: Page) {
  const [a, b] = [await page.locator('[data-frame="s1"]').boundingBox(), await page.locator('[data-frame="s2"]').boundingBox()];
  if (!a || !b) throw new Error("no frames");
  const x = (a.x + a.width + b.x) / 2;
  await page.mouse.click(x, 575);
  await page.keyboard.press("f");
  await drag(page, [x - 40, 540], [x + 40, 610]);
  await expect(page.locator("[data-layer][data-selected]")).toHaveCount(1);
}

/** The right panel opens for a drawing only when it is asked for. */
async function changeLook(page: Page) {
  await page.getByTestId("editor-selbar-more").click();
  await page.getByRole("menuitem", { name: "Change how it looks" }).click();
}

test.beforeEach(async ({ request, page }) => {
  const cleared = await request.put(new URL("/api/draft-scene", baseUrl).toString(), {
    data: { scene: { version: 1, layers: [] } },
    headers: { origin: new URL(baseUrl).origin },
  });
  expect(cleared.ok(), await cleared.text()).toBe(true);
  await page.addInitScript(() => localStorage.removeItem("inspa:canvas-scene"));
});

test("Draw section: a token fill is stored as a token reference; a raw hex gets the off-token mark and Snap to token in one undo step", async ({
  page,
  request,
}) => {
  const inFlight = new Set<Request>();
  page.on("request", (r) => isSave(r) && inFlight.add(r));
  page.on("requestfinished", (r) => inFlight.delete(r));
  page.on("requestfailed", (r) => inFlight.delete(r));
  const settled = () => expect.poll(() => inFlight.size, { timeout: 15_000 }).toBe(0);

  await open(page);
  await drawFrame(page);
  await changeLook(page);
  const draw = page.getByTestId("editor-inspector-draw");
  await expect(draw).toBeVisible();
  await expect(page.getByTestId("editor-inspector-src")).toHaveText("Frame");
  const fill = page.getByTestId("editor-draw-style-fill");
  await expect(fill).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("1-draw-section.png") });

  // 1. The colour picker lists the project's colour tokens first; picking one stores { token }.
  await fill.click({ modifiers: ["Alt"] });
  const picker = page.getByTestId("editor-tokpick");
  await expect(picker).toBeVisible();
  const first = picker.getByTestId("editor-tokpick-token").first();
  const token = await first.getAttribute("data-token");
  expect(token).toBeTruthy();
  await page.screenshot({ path: test.info().outputPath("2-token-picker.png") });
  await first.click();
  await expect(picker).toBeHidden();
  await expect(fill).toHaveAttribute("data-state", "token");
  await expect.poll(() => savedFill(request), { timeout: 15_000 }).toEqual({ token });

  // 2. A raw #3b82f6: the off-token mark with Snap to the nearest token.
  const input = fill.locator("input");
  await input.click();
  await input.fill("#3b82f6");
  await input.press("Enter");
  const off = page.getByTestId("editor-draw-style-fill-off");
  await expect(off).toBeVisible();
  await expect.poll(() => savedFill(request), { timeout: 15_000 }).toEqual({ value: "#3b82f6" });
  const snap = page.getByTestId("editor-draw-style-fill-snap");
  await expect(snap).toHaveText(/^Use /);
  const to = (await snap.textContent())!.replace(/^Use /, "");
  await page.screenshot({ path: test.info().outputPath("3-off-token.png") });
  await snap.click();
  await expect(off).toBeHidden();
  await expect.poll(async () => (await savedFill(request))?.token?.replace(/^--(color-)?/, ""), { timeout: 15_000 }).toBe(to);
  await page.screenshot({ path: test.info().outputPath("4-snapped.png") });

  // 3. 0 raw values on the edited properties.
  const layers = (await saved(request)).scene?.layers ?? [];
  expect(layers.filter((l) => l.style?.fill && "value" in l.style.fill)).toHaveLength(0);

  // One ⌘Z takes the snap back (one scene step), and the mark comes back.
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(() => savedFill(request), { timeout: 15_000 }).toEqual({ value: "#3b82f6" });
  await settled();

  // 4. A change shows on the drawing at once. (A top-level frame is a sketch and keeps the sketch look by design, Decisions ›
  // Canvas look, so this is a rectangle inside it.)
  const box = await page.locator('[data-layer][data-kind="frame"]').first().boundingBox();
  await page.keyboard.press("r");
  await drag(page, [box!.x + 10, box!.y + 10], [box!.x + box!.width - 10, box!.y + box!.height - 10]);
  const rect = page.locator('[data-layer][data-kind="rect"]');
  await expect(rect).toHaveCount(1);
  await changeLook(page);
  await expect(page.getByTestId("editor-inspector-src")).toHaveText("Rectangle");
  const rectFill = page.getByTestId("editor-draw-style-fill").locator("input");
  // Focus, not a click: a click on a token value opens the picker (IN-14).
  await rectFill.focus();
  await rectFill.fill("#3b82f6");
  await rectFill.press("Enter");
  await expect.poll(() => rect.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe("rgb(59, 130, 246)");
  await page.getByTestId("editor-draw-style-fill-snap").click();
  await expect.poll(() => rect.evaluate((el) => getComputedStyle(el).backgroundColor)).not.toBe("rgb(59, 130, 246)");
  await page.screenshot({ path: test.info().outputPath("5-live-rect.png") });
  await settled();
});
