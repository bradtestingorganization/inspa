// Playwright project `editor-draw` (derived from this file, see e2e/projects.mjs): draw anywhere on the canvas (master doc ›
// E16, DR-1, DR-7) in the editor over the real daemon on examples/ledgerly, with the fake agent. There is no Move tool: select
// mode owns the layers.
//   1. the strip is Frame, Note, then the shapes, with Pencil, and has no Move;
//   2. a Pencil stroke is a layer with no box, not picked; the tool stays (Pencil is sticky); V leaves;
//   3. a one-shot tool (Rectangle) ends with its gesture, back in select mode with the new layer selected; a locked tool stays;
//   4. entering draw with a frame selected and composer text keeps both, and one Esc goes back to Select with both;
//   5. a drawn shape is clickable, movable and deletable in select mode, also over an app frame;
//   6. a note drawn over a frame stays top level;
//   7. ⌘Z undoes one stroke;
//   8. the drawing is kept in the canvas document across a reload, in a fresh browser (no localStorage): on the explore
//      ref, with git status clean (#1150, DR-7 "Stored").
import { execFileSync, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { type APIRequestContext, expect, type Request, test, type Page } from "@playwright/test";
import { designDir, killTree, makeDemoCopy, openAssets, removeDir, seedWorkspace, startInspa } from "./helpers";

const WORKSPACE = {
  schemaVersion: 2,
  screens: [
    { id: "s1", route: "/dashboard", label: "Dashboard", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 },
    { id: "s2", route: "/invoices", label: "Invoices", viewport: "desktop", x: 1440, y: 0, w: 1280, h: 800 },
  ],
};

// One server and one canvas document for all of them: they run one after another.
test.describe.configure({ mode: "serial" });

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-editor-draw-");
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

const layers = (page: Page) => page.locator("[data-layer]");
/** A click on the empty canvas between the two frames, at y 575 (where the fit puts the gap depends on the safe area, V3-02). */
async function clickGap(page: Page) {
  const [a, b] = [await page.locator('[data-frame="s1"]').boundingBox(), await page.locator('[data-frame="s2"]').boundingBox()];
  if (!a || !b) throw new Error("no frames");
  await page.mouse.click((a.x + a.width + b.x) / 2, 575);
}
const mode = (page: Page) => page.getByTestId("editor-canvas").getAttribute("data-draw");

async function open(page: Page) {
  await page.goto(new URL("/", baseUrl).toString());
  await expect(page.getByTestId("editor-frame")).toHaveCount(2, { timeout: 30_000 });
  // Wait for the late pages bar to mount and trigger refit before measuring frame screen coordinates.
  await expect(page.getByTestId("editor-pages-bar")).toBeVisible({ timeout: 15_000 });
}

/** A drag on the canvas, in a few steps so the draw handler sees it as one gesture. */
async function drag(page: Page, a: [number, number], b: [number, number]) {
  await page.mouse.move(a[0], a[1]);
  await page.mouse.down();
  await page.mouse.move((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, { steps: 4 });
  await page.mouse.move(b[0], b[1], { steps: 4 });
  await page.mouse.up();
}

// A drawing is saved a moment after it is made (`PUT /api/draft-scene`). A save still on its way when the next test
// clears the scene lands after the clear and puts the last test's shapes back; a fixed wait before the clear lost that
// race on a loaded runner (#1700). So each page is let go only once the daemon holds what it draws, with no save in
// flight, and is closed so no later save can follow.
const saves = new WeakMap<Page, Set<Request>>();
const isSave = (r: Request) => r.method() === "PUT" && new URL(r.url()).pathname === "/api/draft-scene";
function trackSaves(page: Page) {
  const inFlight = new Set<Request>();
  saves.set(page, inFlight);
  page.on("request", (r) => isSave(r) && inFlight.add(r));
  page.on("requestfinished", (r) => inFlight.delete(r));
  page.on("requestfailed", (r) => inFlight.delete(r));
}
const savedLayers = async (request: APIRequestContext): Promise<number> =>
  ((await (await request.get(new URL("/api/draft-scene", baseUrl).toString())).json()) as { scene?: { layers?: unknown[] } | null }).scene?.layers?.length ?? 0;
test.afterEach(async ({ page, request }) => {
  if (page.isClosed()) return;
  const drawn = await layers(page).count();
  await expect
    .poll(async () => (saves.get(page)?.size ? "saving" : await savedLayers(request)), {
      message: "the daemon holds the page's drawing, with no save in flight",
      timeout: 15_000,
    })
    .toBe(drawn);
  await page.close();
});

// Each test starts on an empty scene.
test.beforeEach(async ({ page, request }) => {
  trackSaves(page);
  const r = await request.get(new URL("/api/workspace", baseUrl).toString());
  const ws = ((await r.json()) as { workspace: Record<string, unknown> }).workspace;
  delete ws.scene;
  const put = await request.put(new URL("/api/workspace", baseUrl).toString(), { data: ws, headers: { origin: new URL(baseUrl).origin } });
  expect(put.ok(), await put.text()).toBe(true);
  const cleared = await request.put(new URL("/api/draft-scene", baseUrl).toString(), {
    data: { scene: { version: 1, layers: [] } },
    headers: { origin: new URL(baseUrl).origin },
  });
  expect(cleared.ok(), await cleared.text()).toBe(true);
  await page.addInitScript(() => {
    localStorage.removeItem("inspa:canvas-scene");
    localStorage.setItem("inspa.editor.welcomed", "1"); // its toast lies over where these draw
  });
});

test("the strip: frame, shapes, lines, pens, eraser and text, then a component, a note, the colour and Done", async ({ page }) => {
  await open(page);
  await page.getByRole("button", { name: "Draw", exact: true }).click();
  const strip = page.getByTestId("composer-draw-strip");
  await expect(strip).toBeVisible();
  const ids = await strip.locator("button[data-testid^=composer-draw-]").evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.testid));
  expect(ids.slice(0, 9)).toEqual(["frame", "rect", "ellipse", "arrow", "line", "pencil", "highlighter", "eraser", "text"].map((t) => `composer-draw-${t}`));
  await strip.getByRole("button", { name: "Done" }).click();
  await expect(strip).toBeHidden();
});

test("a Pencil stroke has no box and is not picked; the tool stays; V leaves draw mode", async ({ page }) => {
  await open(page);
  await clickGap(page);
  await page.keyboard.press("p");
  await drag(page, [460, 550], [680, 590]);
  await expect(layers(page)).toHaveCount(1);
  await expect(page.locator("[data-layer][data-selected]")).toHaveCount(0); // it would lie over the next stroke
  const bg = await layers(page)
    .first()
    .evaluate((el) => getComputedStyle(el).backgroundColor);
  expect(bg).toBe("rgba(0, 0, 0, 0)");
  // Pencil is sticky: the next stroke is another layer
  expect(await mode(page)).toBe("pencil");
  await drag(page, [460, 590], [680, 555]);
  await expect(layers(page)).toHaveCount(2);
  await page.keyboard.press("v");
  expect(await mode(page)).toBeNull();
});

test("a one-shot tool ends with its gesture, back in select mode, with the layer selected; a locked tool stays", async ({ page }) => {
  await open(page);
  await clickGap(page);
  await page.keyboard.press("r");
  await drag(page, [460, 550], [540, 595]);
  expect(await mode(page)).toBeNull();
  await expect(page.locator("[data-layer][data-selected]")).toHaveCount(1);
  await page.keyboard.press("Escape"); // its bar lies where the next one goes
  await page.keyboard.press("r");
  await page.getByTestId("composer-draw-ellipse").dblclick();
  await drag(page, [600, 550], [660, 595]);
  expect(await mode(page)).toBe("ellipse");
  await drag(page, [500, 350], [560, 395]); // clear of the bar beside the last one
  await expect(layers(page)).toHaveCount(3);
  // V3-04 › Esc rung 3 (#1192): one Esc leaves the tool, locked or not.
  await page.keyboard.press("Escape");
  await expect.poll(() => mode(page)).toBeNull();
});

test("a tool picked with a frame selected and composer text keeps both; Esc goes back to Select with both", async ({ page }) => {
  await open(page);
  const f = await page.locator('[data-frame="s1"]').boundingBox();
  await page.mouse.click(f!.x + f!.width / 2, f!.y + f!.height / 2);
  await expect(page.locator("[data-frame][data-selected]")).toHaveCount(1);
  const input = page.getByTestId("composer-input");
  await input.click();
  await input.fill("tighten the header");
  await page.keyboard.press("Escape");
  await page.keyboard.press("r");
  // V3-04 (#1192): picking a tool keeps the selection on screen; it is never dropped and put back later.
  await expect(page.locator("[data-frame][data-selected]")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect.poll(() => mode(page)).toBeNull();
  await expect(page.locator("[data-frame][data-selected]")).toHaveCount(1);
  await expect(input).toHaveValue("tighten the header");
});

test("a drawn shape is clickable, movable and deletable in select mode, also over an app frame", async ({ page }) => {
  await open(page);
  const f = await page.locator('[data-frame="s1"]').boundingBox();
  const cx = f!.x + f!.width / 2;
  const cy = f!.y + f!.height / 2;
  await clickGap(page);
  await page.keyboard.press("r");
  await drag(page, [cx - 40, cy - 30], [cx + 40, cy + 30]);
  await page.keyboard.press("Escape"); // clear the selection
  await expect(page.locator("[data-layer][data-selected]")).toHaveCount(0);
  // An empty shape is picked by its line; a click inside it is for the page under it.
  await page.mouse.click(cx, cy);
  await expect(page.locator("[data-layer][data-selected]")).toHaveCount(0);
  await page.mouse.click(cx - 40, cy);
  await expect(page.locator("[data-layer][data-selected]")).toHaveCount(1);
  const before = await layers(page).first().boundingBox();
  await drag(page, [cx - 40, cy + 15], [cx + 80, cy + 95]);
  const after = await layers(page).first().boundingBox();
  expect(Math.round(after!.x - before!.x)).toBeGreaterThan(40);
  await page.keyboard.press("Backspace");
  await expect(layers(page)).toHaveCount(0);
  await expect(page.getByTestId("editor-frame")).toHaveCount(2);
});

test("a note drawn over a frame stays top level", async ({ page }) => {
  await open(page);
  await clickGap(page);
  await page.keyboard.press("f");
  await drag(page, [450, 545], [900, 600]);
  await page.keyboard.press("n");
  await drag(page, [500, 548], [600, 596]);
  await page.keyboard.type("hello");
  await page.keyboard.press("Control+Enter");
  const nested = await layers(page).evaluateAll((els) =>
    els.map((e) => ({ kind: (e as HTMLElement).dataset.kind, nested: !!e.parentElement?.closest("[data-layer]") })),
  );
  expect(nested.find((p) => p.kind === "note")?.nested).toBe(false);
});

test("⌘Z undoes one stroke", async ({ page }) => {
  await open(page);
  await clickGap(page);
  await page.keyboard.press("p");
  await drag(page, [460, 550], [680, 590]);
  await drag(page, [460, 590], [680, 555]);
  await expect(layers(page)).toHaveCount(2);
  await page.keyboard.press("Control+z");
  await expect(layers(page)).toHaveCount(1);
});

test("the drawing is kept in the canvas document across a reload, in a fresh browser, with git status clean", async ({ page, browser }) => {
  await open(page);
  await clickGap(page);
  await page.keyboard.press("r");
  await drag(page, [460, 550], [540, 595]);
  await expect
    .poll(
      async () =>
        ((await (await page.request.get(new URL("/api/draft-scene", baseUrl).toString())).json()) as { scene?: { layers?: unknown[] } }).scene?.layers
          ?.length ?? 0,
      { timeout: 10_000 },
    )
    .toBeGreaterThan(0);
  await page.reload();
  await expect(layers(page)).toHaveCount(1, { timeout: 15_000 });
  // A fresh browser has no localStorage: the drawing comes from the canvas document.
  const fresh = await browser.newContext();
  try {
    const other = await fresh.newPage();
    await open(other);
    await expect(layers(other)).toHaveCount(1, { timeout: 15_000 });
  } finally {
    await fresh.close();
  }
  // Never in the working tree: not the app's, not its design's.
  for (const cwd of [app, designDir(app)]) expect(execFileSync("git", ["status", "--porcelain"], { cwd, encoding: "utf8" }).trim()).toBe("");
});

test("a marquee picks drawn layers with the frames it touches; ⇧ adds", async ({ page }) => {
  await open(page);
  await clickGap(page);
  // Under the frames, whatever the fit's zoom (V3-02 fits them in the safe area): the shapes start 20 px below them.
  const fb = await page.locator('[data-frame="s1"]').boundingBox();
  if (!fb) throw new Error("no frame");
  const y = Math.round(fb.y + fb.height) + 20;
  await page.keyboard.press("r");
  await drag(page, [460, y], [540, y + 45]);
  // Clear it first: its selection bar can sit where the second drag starts.
  await page.keyboard.press("Escape");
  await page.keyboard.press("r");
  await drag(page, [800, y], [880, y + 45]);
  await page.keyboard.press("Escape"); // clear
  await expect(page.locator("[data-layer][data-selected]")).toHaveCount(0);
  await expect(layers(page)).toHaveCount(2);
  // a marquee over both shapes picks both
  await drag(page, [440, y - 10], [900, y + 55]);
  await expect(page.locator("[data-layer][data-selected]")).toHaveCount(2);
  // a marquee over one, then ⇧ and a marquee over the other, picks both
  await page.keyboard.press("Escape");
  await drag(page, [440, y - 10], [560, y + 55]);
  await expect(page.locator("[data-layer][data-selected]")).toHaveCount(1);
  await page.keyboard.down("Shift");
  await drag(page, [780, y - 10], [900, y + 55]);
  await page.keyboard.up("Shift");
  await expect(page.locator("[data-layer][data-selected]")).toHaveCount(2);
});

test("a component from Assets dropped on the empty canvas becomes a component layer", async ({ page }) => {
  await open(page);
  const card = await openAssets(page);
  // Drop on empty canvas below s1 (s1/s2 positions depend on the V3-02 safe-area fit once Assets is open).
  const fb = await page.locator('[data-frame="s1"]').boundingBox();
  if (!fb) throw new Error("no frame");
  await card.dragTo(page.getByTestId("editor-canvas"), { targetPosition: { x: Math.round(fb.x + fb.width / 2), y: Math.round(fb.y + fb.height) + 32 } });
  await expect(page.locator('[data-layer][data-kind="component"]')).toHaveCount(1);
  await expect(page.locator("[data-layer][data-selected]")).toHaveCount(1);
});

test("arrange (WF-3): distribute, align top, ⌘G groups, one ⌘Z undoes the group only", async ({ page }) => {
  await open(page);
  await clickGap(page);
  // Below the frames, whatever the fit's zoom, right of the welcome toast: three rectangles at uneven gaps and heights.
  const fb = await page.locator('[data-frame="s1"]').boundingBox();
  if (!fb) throw new Error("no frame");
  const y = Math.round(fb.y + fb.height) + 40;
  for (const [n, [x, dy, w]] of (
    [
      [800, 0, 40],
      [880, 10, 50],
      [1040, -15, 40],
    ] as const
  ).entries()) {
    await page.keyboard.press("r");
    await expect.poll(() => mode(page)).toBe("rect");
    await drag(page, [x, y + dy], [x + w, y + dy + 30]);
    await expect(layers(page)).toHaveCount(n + 1);
    await page.keyboard.press("Escape"); // its selection bar can sit where the next drag starts
    await expect(page.locator("[data-layer][data-selected]")).toHaveCount(0);
  }
  await expect(layers(page)).toHaveCount(3);
  const ids = await layers(page).evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.layer!));
  const boxes = async () => Promise.all(ids.map(async (id) => (await page.locator(`[data-layer="${id}"]`).boundingBox())!));
  await drag(page, [780, y - 35], [1100, y + 70]); // a marquee over all three
  await expect(page.locator("[data-layer][data-selected]")).toHaveCount(3);

  await page.keyboard.press("Control+Alt+h");
  await expect
    .poll(async () => {
      const [a, b, c] = await boxes();
      return Math.abs(b!.x - (a!.x + a!.width) - (c!.x - (b!.x + b!.width)));
    })
    .toBeLessThan(1);
  await page.keyboard.press("Alt+w");
  await expect.poll(async () => new Set((await boxes()).map((b) => Math.round(b.y))).size).toBe(1);
  const arranged = await boxes();

  await page.keyboard.press("Control+g");
  const group = page.locator('[data-layer][data-kind="frame"]');
  await expect(group).toHaveCount(1);
  for (const id of ids) await expect(group.locator(`[data-layer="${id}"]`)).toHaveCount(1);
  await expect(page.locator("[data-layer][data-selected]")).toHaveCount(1); // the group is picked

  await page.keyboard.press("Control+z");
  await expect(group).toHaveCount(0);
  await expect(layers(page)).toHaveCount(3);
  // Only the group went: the distribute and the align stay.
  const after = await boxes();
  for (const [i, b] of after.entries()) {
    expect(Math.abs(b.x - arranged[i]!.x)).toBeLessThan(1);
    expect(Math.abs(b.y - arranged[i]!.y)).toBeLessThan(1);
  }
});

// WF-2 (DR-3): a moved drawing snaps to its siblings with pink guides and a distance label; ⌘ (Ctrl) held does not snap;
// a drop into a drawn frame reparents, and ⌘Z undoes the whole move in one step.
async function centreX(page: Page, kind: string, i: number) {
  const b = await page.locator(`[data-layer][data-kind="${kind}"]`).nth(i).boundingBox();
  return b!.x + b!.width / 2;
}

test("a dragged rectangle snaps to a sibling's centre with a guide and distance label; Ctrl held does not snap", async ({ page }) => {
  await open(page);
  const f = await page.locator('[data-frame="s1"]').boundingBox();
  const cx = f!.x + f!.width / 2;
  const cy = f!.y + f!.height / 2;
  await clickGap(page);
  await page.keyboard.press("r");
  await drag(page, [cx - 100, cy - 60], [cx - 40, cy - 20]); // A, centre x cx - 70
  await page.keyboard.press("Escape"); // A's bar lies where B goes
  await page.keyboard.press("r");
  await drag(page, [cx + 20, cy + 20], [cx + 80, cy + 60]); // B, centre x cx + 50
  await page.keyboard.press("Escape");
  await expect(layers(page)).toHaveCount(2);
  const a = await centreX(page, "rect", 0);

  // Drag B to 3 px right of A's centre: it snaps, with a vertical guide and the distance between them labelled.
  await page.mouse.move(cx + 20, cy + 40); // by its left line
  await page.mouse.down();
  await page.mouse.move(cx - 30, cy + 40, { steps: 4 });
  await page.mouse.move(cx - 97, cy + 40, { steps: 4 });
  await expect(page.getByTestId("editor-guide").first()).toBeVisible();
  expect(await page.locator('[data-testid="editor-guide"][data-axis="x"]').count()).toBeGreaterThan(0);
  await expect(page.getByTestId("editor-guide-gap").first()).toHaveText(/^\d+$/);
  await page.mouse.up();
  await expect(page.getByTestId("editor-guides")).toHaveCount(0);
  expect(Math.abs((await centreX(page, "rect", 1)) - a)).toBeLessThan(1);

  // Ctrl held (⌘ on a Mac): the same drag lands where the pointer put it, with no guides.
  const b0 = (await centreX(page, "rect", 1)) - 30;
  await page.keyboard.press("Escape"); // its side handle lies on that line
  await page.mouse.move(b0, cy + 45);
  await page.mouse.down();
  await page.keyboard.down("Control");
  await page.mouse.move(b0 + 40, cy + 40, { steps: 4 });
  await page.mouse.move(b0 + 4, cy + 40, { steps: 4 });
  await expect(page.getByTestId("editor-guides")).toHaveCount(0);
  await page.mouse.up();
  await page.keyboard.up("Control");
  expect(Math.round((await centreX(page, "rect", 1)) - a)).toBeGreaterThanOrEqual(3);
});

test("dragging a rectangle into a drawn frame reparents it, highlighted on the way; ⌘Z undoes it in one step", async ({ page }) => {
  await open(page);
  const f = await page.locator('[data-frame="s1"]').boundingBox();
  const cx = f!.x + f!.width / 2;
  const cy = f!.y + f!.height / 2;
  await clickGap(page);
  await page.keyboard.press("f");
  await drag(page, [cx - 200, cy - 100], [cx, cy + 100]);
  await page.keyboard.press("r");
  await drag(page, [cx + 100, cy - 20], [cx + 140, cy + 20]);
  await page.keyboard.press("Escape");
  const rect = page.locator('[data-layer][data-kind="rect"]');
  const nested = () => rect.evaluate((e) => !!e.parentElement?.closest('[data-layer][data-kind="frame"]'));
  expect(await nested()).toBe(false);
  const before = await rect.boundingBox();

  await page.mouse.move(cx + 100, cy);
  await page.mouse.down();
  await page.mouse.move(cx, cy + 7, { steps: 4 });
  await page.mouse.move(cx - 110, cy + 7, { steps: 4 });
  await expect(page.getByTestId("editor-draw-drop")).toBeVisible();
  await page.mouse.up();
  await expect(page.getByTestId("editor-draw-drop")).toHaveCount(0);
  await expect.poll(nested).toBe(true);
  const moved = await rect.boundingBox();
  expect(moved!.x).toBeLessThan(before!.x - 100);

  await page.keyboard.press("Control+z");
  await expect.poll(nested).toBe(false);
  const back = await rect.boundingBox();
  expect(Math.abs(back!.x - before!.x)).toBeLessThan(1);
  expect(Math.abs(back!.y - before!.y)).toBeLessThan(1);
  await expect(page.locator('[data-layer][data-kind="frame"]')).toHaveCount(1);
});

test("a picked rectangle has eight handles: ⇧ keeps its aspect, a side resizes one edge, arrows nudge 1 and 10 px", async ({ page }) => {
  await open(page);
  const f = await page.locator('[data-frame="s1"]').boundingBox();
  const cx = f!.x + f!.width / 2;
  const cy = f!.y + f!.height / 2;
  await clickGap(page);
  await page.keyboard.press("r");
  await drag(page, [cx - 60, cy - 30], [cx + 60, cy + 30]); // 120 × 60 on screen, left selected
  const rect = page.locator('[data-layer][data-kind="rect"]');
  await expect(page.locator("[data-draw-handle]:not([data-draw-handle=rotate])")).toHaveCount(8);
  await expect(page.getByTestId("editor-draw-handle-rotate")).toHaveCount(1);
  const b0 = (await rect.boundingBox())!;

  // ⇧ on the bottom-right corner: dragged mostly sideways, the height follows.
  const se = (await page.getByTestId("editor-draw-handle-se").boundingBox())!;
  await page.mouse.move(se.x + se.width / 2, se.y + se.height / 2);
  await page.mouse.down();
  await page.keyboard.down("Shift");
  await page.mouse.move(se.x + 30, se.y + 5, { steps: 4 });
  await page.mouse.move(se.x + 60, se.y + 10, { steps: 4 });
  await page.mouse.up();
  await page.keyboard.up("Shift");
  const b1 = (await rect.boundingBox())!;
  expect(b1.width).toBeGreaterThan(b0.width + 40);
  expect(Math.abs(b1.width / b1.height - b0.width / b0.height)).toBeLessThan(0.05);
  expect(Math.abs(b1.x - b0.x)).toBeLessThan(1);
  expect(Math.abs(b1.y - b0.y)).toBeLessThan(1);

  // The right side alone: the height stays.
  const e = (await page.getByTestId("editor-draw-handle-e").boundingBox())!;
  await drag(page, [e.x + e.width / 2, e.y + e.height / 2], [e.x + e.width / 2 - 30, e.y + 40]);
  const b2 = (await rect.boundingBox())!;
  expect(b2.width).toBeLessThan(b1.width - 20);
  expect(Math.abs(b2.height - b1.height)).toBeLessThan(1);

  // ⌘Z undoes the side resize in one step.
  await page.keyboard.press("Control+z");
  await expect.poll(async () => Math.round((await rect.boundingBox())!.width)).toBe(Math.round(b1.width));

  // Arrows: 1 canvas px, ⇧ 10.
  const zoom = await page.evaluate(() => {
    const w = document.querySelector('[data-layer][data-kind="rect"]') as HTMLElement;
    return w.getBoundingClientRect().width / w.offsetWidth;
  });
  const x0 = (await rect.boundingBox())!.x;
  await page.keyboard.press("ArrowRight");
  await expect.poll(async () => Math.round(((await rect.boundingBox())!.x - x0) / zoom)).toBe(1);
  await page.keyboard.press("Shift+ArrowRight");
  await expect.poll(async () => Math.round(((await rect.boundingBox())!.x - x0) / zoom)).toBe(11);

  // The rotate knob above the box: a quarter turn round its centre, ⇧ in 15° steps, one undo step.
  const knob = (await page.getByTestId("editor-draw-handle-rotate").boundingBox())!;
  const r = (await rect.boundingBox())!;
  const c = { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  await page.mouse.move(knob.x + knob.width / 2, knob.y + knob.height / 2);
  await page.mouse.down();
  await page.keyboard.down("Shift");
  await page.mouse.move(c.x + 60, c.y - 60, { steps: 4 });
  await page.mouse.move(c.x + 80, c.y + 2, { steps: 4 });
  await page.mouse.up();
  await page.keyboard.up("Shift");
  await expect(rect).toHaveCSS("transform", /matrix\(6\.12[0-9e-]+, 1, -1, 6\.12[0-9e-]+|matrix\(0, 1, -1, 0/);
  await page.keyboard.press("Control+z");
  await expect(rect).toHaveCSS("transform", "none");
});

// #1616: what a drag does shows while it goes on, and the handles are where the shape is.
test("a move and a resize show before the button is let go, and a handle is grabbed from 6 px outside it", async ({ page }) => {
  await open(page);
  const f = (await page.locator('[data-frame="s1"]').boundingBox())!;
  const [cx, cy] = [f.x + f.width / 2, f.y + f.height / 2];
  await clickGap(page);
  await page.keyboard.press("r");
  await page.mouse.move(cx - 60, cy - 40);
  await page.mouse.down();
  await page.mouse.move(cx + 40, cy + 20, { steps: 4 });
  await expect(layers(page)).toHaveCount(1); // the shape itself, not a box in its place
  await page.mouse.up();
  const rect = page.locator('[data-layer][data-kind="rect"]');
  const b0 = (await rect.boundingBox())!;

  await page.mouse.move(b0.x + 1, cy);
  await page.mouse.down();
  await page.mouse.move(b0.x + 41, cy + 30, { steps: 4 });
  await expect.poll(async () => Math.round((await rect.boundingBox())!.x - b0.x)).toBeGreaterThan(25);
  await page.mouse.up();

  const b1 = (await rect.boundingBox())!;
  const se = (await page.getByTestId("editor-draw-handle-se").boundingBox())!;
  const grab = { x: se.x + se.width / 2 + 9, y: se.y + se.height / 2 + 2 }; // the square reaches 4 px
  await page.mouse.move(grab.x, grab.y);
  await page.mouse.down();
  await page.mouse.move(grab.x + 40, grab.y + 30, { steps: 4 });
  await expect.poll(async () => Math.round((await rect.boundingBox())!.width - b1.width)).toBeGreaterThan(25);
  // Escape gives it back as it was.
  await page.keyboard.press("Escape");
  await expect.poll(async () => Math.round((await rect.boundingBox())!.width - b1.width)).toBe(0);
  await page.mouse.up();
});

test("a turned rectangle has its handles on its corners; an arrow stays on what it points at", async ({ page, request }) => {
  await open(page);
  const f = (await page.locator('[data-frame="s1"]').boundingBox())!;
  const [cx, cy] = [f.x + f.width / 2, f.y + f.height / 2];
  await clickGap(page);
  await page.keyboard.press("r");
  await drag(page, [cx - 60, cy - 30], [cx + 60, cy + 30]);
  const knob = (await page.getByTestId("editor-draw-handle-rotate").boundingBox())!;
  await page.keyboard.down("Shift");
  await drag(page, [knob.x + knob.width / 2, knob.y + knob.height / 2], [cx + 80, cy - 80]);
  await page.keyboard.up("Shift");
  const turned = (await page.locator('[data-layer][data-kind="rect"]').boundingBox())!;
  const se = (await page.getByTestId("editor-draw-handle-se").boundingBox())!;
  // At 45° the bottom-right corner is the lowest point.
  expect(Math.abs(se.y + se.height / 2 - (turned.y + turned.height))).toBeLessThan(4);

  await page.keyboard.press("Escape");
  await page.keyboard.press("l");
  await drag(page, [cx + 170, cy], [cx + 2, cy]);
  const arrow = async () => {
    const r = (await (await request.get(new URL("/api/draft-scene", baseUrl).toString())).json()) as { scene?: { layers?: { kind: string; to?: unknown }[] } };
    return !!r.scene?.layers?.find((l) => l.kind === "arrow")?.to;
  };
  await expect.poll(arrow).toBe(true);
});

test("the eraser takes away what it is drawn over, and one ⌘Z brings it back", async ({ page }) => {
  await open(page);
  await clickGap(page);
  await page.keyboard.press("p");
  await drag(page, [460, 550], [680, 590]);
  await drag(page, [460, 595], [680, 600]);
  await expect(layers(page)).toHaveCount(2);
  await page.keyboard.press("Shift+E");
  // Its ring, on the empty canvas too.
  await expect(page.getByTestId("editor-canvas")).toHaveCSS("cursor", /svg/);
  await drag(page, [570, 530], [570, 640]);
  await expect(layers(page)).toHaveCount(0);
  await page.keyboard.press("Control+z");
  await expect(layers(page)).toHaveCount(2);
});

test("asked to change a drawing, the chat puts a new one beside it; one ⌘Z takes it away", async ({ page }) => {
  await open(page);
  await clickGap(page);
  await page.keyboard.press("f");
  const from = await page.locator('[data-frame="s1"]').boundingBox();
  const y = from!.y + from!.height + 40;
  await page.mouse.move(from!.x, y);
  await page.mouse.down();
  await page.mouse.move(from!.x + 80, y + 60, { steps: 4 });
  await page.mouse.up();
  await expect(layers(page)).toHaveCount(1);
  await page.getByTestId("composer-input").click();
  await page.keyboard.type("Change this drawing");
  await page.keyboard.press("Enter");
  await expect(page.getByText("Made a new drawing next to yours")).toBeVisible({ timeout: 20_000 });
  await expect(layers(page)).toHaveCount(3);
  await expect(page.getByTestId("editor-frame")).toHaveCount(2);
  await page.getByTestId("editor-canvas").focus();
  await page.keyboard.press("ControlOrMeta+z");
  await expect(layers(page)).toHaveCount(1);
});

test("a click with the eraser takes an empty shape or a drawn screen by its middle; a swipe inside a screen only what is on it", async ({ page }) => {
  await open(page);
  const f = (await page.locator('[data-frame="s1"]').boundingBox())!;
  const [cx, cy] = [f.x + f.width / 2, f.y + f.height / 2];
  await clickGap(page);
  await page.keyboard.press("f");
  await drag(page, [cx - 150, cy - 60], [cx + 50, cy + 60]);
  await page.keyboard.press("p");
  await drag(page, [cx - 100, cy - 30], [cx - 100, cy + 30]);
  await page.keyboard.press("v");
  await page.keyboard.press("r");
  await drag(page, [cx + 80, cy - 40], [cx + 160, cy + 40]);
  await expect(layers(page)).toHaveCount(3);
  // The name over a drawn screen has its own background, so a page behind it can't hide it.
  expect(await page.getByTestId("scene-sketch-tag").evaluate((el) => getComputedStyle(el).backgroundColor)).not.toBe("rgba(0, 0, 0, 0)");
  await page.emulateMedia({ colorScheme: "dark" }); // nor does it glow in the dark
  await expect(page.locator("[data-layer][data-sketch]")).toHaveCSS("filter", "none");
  await page.emulateMedia({ colorScheme: "light" });

  await page.keyboard.press("Shift+E");
  await drag(page, [cx - 130, cy], [cx - 60, cy]);
  await expect(page.locator('[data-layer][data-kind="pencil"]')).toHaveCount(0);
  await expect(layers(page)).toHaveCount(2);
  await page.mouse.click(cx + 120, cy);
  await expect(page.locator('[data-layer][data-kind="rect"]')).toHaveCount(0);
  await page.mouse.click(cx - 50, cy);
  await expect(layers(page)).toHaveCount(0);
  await page.keyboard.press("Control+z");
  await expect(page.locator('[data-layer][data-kind="frame"]')).toHaveCount(1);
});

// WF-3 (DR-3): the Layers panel's drawn tree: drag a row into another frame, hide, lock, rename, walk it by keyboard.
// WF-3 part 2: the canvas walks the drawn tree by keyboard, ⌘C/⌘V carries layers between frames, ⌥-drag copies, and every
// arrange command is in ⌘K with its key.
test("canvas keys (WF-3): Enter/⇧Enter/Tab walk the tree, ⌘C/⌘V into another frame, ⌥-drag copies, arrange from ⌘K", async ({ page }, info) => {
  await open(page);
  const f = await page.locator('[data-frame="s1"]').boundingBox();
  const cx = f!.x + f!.width / 2;
  const cy = f!.y + f!.height / 2;
  await clickGap(page);
  await page.keyboard.press("f");
  await drag(page, [cx - 200, cy - 100], [cx, cy + 100]);
  await page.keyboard.press("r");
  await drag(page, [cx - 150, cy - 60], [cx - 110, cy - 20]);
  await page.keyboard.press("r");
  await drag(page, [cx - 90, cy - 30], [cx - 50, cy + 10]);
  await page.keyboard.press("f");
  await drag(page, [cx + 60, cy - 100], [cx + 200, cy + 100]);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  const frames = page.locator('[data-layer][data-kind="frame"]');
  await expect(frames).toHaveCount(2);
  const [a, b] = [await frames.nth(0).getAttribute("data-layer"), await frames.nth(1).getAttribute("data-layer")];
  const rects = page.locator('[data-layer][data-kind="rect"]');
  await expect(rects).toHaveCount(2);
  const [r1, r2] = await rects.evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.layer!));
  const el = (id: string | null | undefined) => page.locator(`[data-layer="${id}"]`);
  const picked = () => page.locator('[data-layer][data-selected="true"]').evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.layer));

  // AC4: Enter goes into the frame (its top layer), Tab and ⇧Tab walk the siblings, ⇧Enter goes back up; handles show where.
  const fa = await el(a).boundingBox();
  await page.mouse.click(fa!.x + 10, fa!.y + fa!.height - 10);
  await expect.poll(picked).toEqual([a]);
  await page.keyboard.press("Enter");
  await expect.poll(picked).toEqual([r2]);
  await expect(page.getByTestId("editor-draw-handles")).toBeVisible();
  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.screenshot({ path: info.outputPath(`wf3-enter-walks-in-${scheme}.png`) });
  }
  await page.emulateMedia({ colorScheme: "light" });
  await page.keyboard.press("Tab");
  await expect.poll(picked).toEqual([r1]);
  await page.keyboard.press("Shift+Tab");
  await expect.poll(picked).toEqual([r2]);
  await page.keyboard.press("Shift+Enter");
  await expect.poll(picked).toEqual([a]);
  await page.keyboard.press("Enter");
  await page.keyboard.press("Tab");
  await expect.poll(picked).toEqual([r1]);

  // ⌘C, pick the other frame, ⌘V: a copy in that frame, at the same place in it; one ⌘Z takes it away.
  await page.keyboard.press("ControlOrMeta+c");
  const fb = await el(b).boundingBox();
  await page.mouse.click(fb!.x + fb!.width - 10, fb!.y + fb!.height - 10);
  await expect.poll(picked).toEqual([b]);
  await page.keyboard.press("ControlOrMeta+v");
  await expect(rects).toHaveCount(3);
  const pasted = (await picked())[0];
  await page.screenshot({ path: info.outputPath("wf3-pasted-into-other-frame-light.png") });
  expect(pasted).not.toBe(r1);
  expect(await el(pasted).evaluate((e) => e.parentElement?.closest('[data-kind="frame"]')?.getAttribute("data-layer"))).toBe(b);
  const [o, c] = [(await el(r1).boundingBox())!, (await el(pasted).boundingBox())!];
  expect(Math.abs(c.x - fb!.x - (o.x - fa!.x))).toBeLessThan(1);
  expect(Math.abs(c.y - fb!.y - (o.y - fa!.y))).toBeLessThan(1);
  await page.keyboard.press("ControlOrMeta+z");
  await expect(rects).toHaveCount(2);

  // ⌥-drag: a copy goes where the pointer lets go, the original stays; one ⌘Z takes the copy away.
  const at = (await el(r1).boundingBox())!;
  await page.keyboard.down("Alt");
  await drag(page, [at.x + 1, at.y + at.height / 2], [at.x + 1, at.y + at.height / 2 + 80]);
  await page.keyboard.up("Alt");
  await expect(rects).toHaveCount(3);
  expect(Math.abs((await el(r1).boundingBox())!.y - at.y)).toBeLessThan(1);
  const copy = (await picked())[0];
  expect([r1, r2]).not.toContain(copy);
  expect(Math.abs((await el(copy).boundingBox())!.y - at.y - 80)).toBeLessThan(2);
  await page.keyboard.press("ControlOrMeta+z");
  await expect(rects).toHaveCount(2);

  // Every arrange command in ⌘K with its key on its row and in its tooltip; running one arranges the picked layers.
  await page.mouse.click(at.x + 1, at.y + 15);
  await expect.poll(picked).toEqual([r1]);
  const at2 = (await el(r2).boundingBox())!;
  await page.keyboard.down("Shift");
  await page.mouse.click(at2.x + 1, at2.y + at2.height / 2);
  await page.keyboard.up("Shift");
  await expect.poll(async () => (await picked()).sort()).toEqual([r1, r2].sort());
  await page.keyboard.press("ControlOrMeta+k");
  // The list shows a few rows at a time: each command is found by typing its name.
  for (const [name, keys] of [
    ["align-left", "Alt+A"],
    ["distribute-across", "Ctrl+Alt+H"],
    ["bring-to-front", "Alt+Ctrl+]"],
    ["group-layers", "Ctrl+G"],
    ["duplicate-layers", "Ctrl+D"],
    ["paste-layers", "Ctrl+V"],
  ]) {
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.type(`/${name}`);
    const row = page.getByTestId(`composer-row-command-${name}`);
    await expect(row).toContainText(keys!);
    await expect(row).toHaveAttribute("title", new RegExp(`\\(${keys!.replace(/[[\]+]/g, "\\$&")}\\)$`));
  }
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("/align");
  // Polish evidence: the arrange rows with their keys, light and dark.
  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.screenshot({ path: info.outputPath(`wf3-arrange-commands-${scheme}.png`) });
  }
  await page.emulateMedia({ colorScheme: "light" });
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("/align-left");
  await page.getByTestId("composer-row-command-align-left").click();
  await expect.poll(async () => Math.abs((await el(r1).boundingBox())!.x - (await el(r2).boundingBox())!.x)).toBeLessThan(1);
});
