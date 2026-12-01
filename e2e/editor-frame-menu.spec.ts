// Playwright project `editor-frame-menu` (derived from this file, see e2e/projects.mjs): the frame menu (#560 FR-11;
// master doc › E04 Frames) on examples/ledgerly, behind ?editor=2, INSPA_AGENT=fake:
//   1. hovering a header shows ⋯; right-clicking the header opens the same menu; Esc closes it and focus returns to ⋯;
//      zoomed out until the header drops its menu chip (under 260 px of frame on screen), a right-click still opens it;
//   2. Copy URL puts the frame's URL on the clipboard;
//   3. Reload reloads only that frame; Interact (I) selects that frame and turns Interact mode on (OV-14), V turns it off;
//   4. ⇧F on a selected frame cycles it Real → Lo-fi → Mid → Real (@inspa/kit/fidelity's order), grey in pixels at
//      Lo-fi and Mid and in colour at Real, its neighbour untouched, and `git status` unchanged;
//   5. the frame menu's Fidelity row is the frame-size .v-dial (FR-18): a level sets that frame only and the menu stays
//      open; ← → and ↵ pick. With nothing selected, ⇧F and the navigator's canvas dial set every frame. `git status`
//      is unchanged throughout.
//   6. an explore draft (FR-19) shows the Explore badge and is listed by Screens › Explore; `git status` doesn't hold it.
//      Its frame menu offers Make it real in Drafts and on a page; in Drafts writes inspa/drafts/<name>/, and the
//      explore frame and its Explore row are gone, and a Draft frame of inspa/drafts/plans/A.tsx is where it was (it
//      survives a reload), and another explore draft's frame is not reloaded by it. Undo brings the explore draft back
//      and takes the Draft frame off the canvas.
import type { ChildProcess } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { git, killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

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
};

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-editor-frame-menu-");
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

const frame = (page: Page, id: string) => page.locator(`[data-frame="${id}"]`);
const header = (page: Page, id: string) => frame(page, id).getByTestId("editor-frame-header");
const more = (page: Page, id: string) => frame(page, id).getByTestId("editor-frame-menu-chip");
const menu = (page: Page) => page.getByTestId("editor-frame-menu");
const items = (page: Page) =>
  menu(page)
    .locator('[role="menuitem"]')
    .evaluateAll((els) => els.map((el) => el.getAttribute("data-item")));

async function open(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL("/?editor=2", baseUrl).toString());
  await expect(page.getByTestId("editor-frame")).toHaveCount(2, {
    timeout: 30_000,
  });
  await page.keyboard.press("Shift+!");
  await expect(page.getByTestId("editor-canvas")).not.toHaveAttribute("data-flying", "");
}

/** Marks the app's window inside frame `id`, so a reload (a fresh window) shows as the mark being gone. */
async function mark(page: Page, id: string) {
  const f = await frame(page, id).locator("iframe").elementHandle();
  const win = await f!.contentFrame();
  await expect.poll(() => win!.evaluate(() => document.readyState), { timeout: 30_000 }).toBe("complete");
  await win!.evaluate(() => ((window as unknown as { __mark: number }).__mark = 1));
}
async function marked(page: Page, id: string) {
  const f = await frame(page, id).locator("iframe").elementHandle();
  const win = await f!.contentFrame();
  try {
    return await win!.evaluate(() => (window as unknown as { __mark?: number }).__mark === 1);
  } catch {
    return false; // mid-navigation
  }
}

test("hovering a header shows ⋯; right-click opens the same menu; Esc closes it and focus goes back to ⋯", async ({ page }) => {
  await open(page);
  // ⋯ is there but invisible until the header is hovered.
  await page.mouse.move(5, 895);
  await expect(more(page, "s2")).toHaveCSS("opacity", "0");
  await header(page, "s2").hover();
  await expect(more(page, "s2")).toHaveCSS("opacity", "1");

  await more(page, "s2").click();
  await expect(menu(page)).toBeVisible();
  await expect(menu(page)).toHaveAttribute("aria-label", "Invoices menu");
  const fromChip = await items(page);
  expect(fromChip).toEqual(expect.arrayContaining(["copyUrl", "reload", "remove"]));
  await page.keyboard.press("Escape");
  await expect(menu(page)).toHaveCount(0);
  await expect(more(page, "s2")).toBeFocused();

  // Right-click on the header opens the same menu, at the pointer.
  const h = await header(page, "s2").boundingBox();
  await header(page, "s2").click({
    button: "right",
    position: { x: 8, y: h!.height / 2 },
  });
  await expect(menu(page)).toBeVisible();
  expect(await items(page)).toEqual(fromChip);
  const m = await menu(page).boundingBox();
  expect(Math.abs(m!.x - (h!.x + 8))).toBeLessThan(24);
  await page.keyboard.press("Escape");
  await expect(menu(page)).toHaveCount(0);
  await expect(more(page, "s2")).toBeFocused();
});

test("right-click on a header opens the frame menu where the header hides ⋯ (under 260 px on screen)", async ({ page }) => {
  await open(page);
  // Zoom out (a pinch, in small steps) until the frame is under 260 px on screen: its header keeps the state chip only
  // and drops ⋯ (FR-2). (Under 15% zoom the headers go altogether: SH-3's blocks carry the name.)
  const vp = page.viewportSize()!;
  await page.mouse.move(vp.width / 2, vp.height / 2);
  for (let i = 0; i < 200 && !(await header(page, "s2").getAttribute("data-mode"))?.endsWith("state"); i++) {
    await page.keyboard.down("Control");
    await page.mouse.wheel(0, 8);
    await page.keyboard.up("Control");
  }
  await expect(header(page, "s2")).toHaveAttribute("data-mode", /state$/);
  await expect(more(page, "s2")).toHaveCount(0);

  const h = await header(page, "s2").boundingBox();
  await header(page, "s2").click({ button: "right", position: { x: 4, y: h!.height / 2 } });
  await expect(menu(page)).toBeVisible();
  await expect(menu(page)).toHaveAttribute("aria-label", "Invoices menu");
  expect(await items(page)).toEqual(expect.arrayContaining(["copyUrl", "reload", "remove"]));
  const m = await menu(page).boundingBox();
  expect(Math.abs(m!.x - (h!.x + 4))).toBeLessThan(24);
  // It is the only menu: the canvas's own right-click menu stays shut.
  await expect(page.locator('[role="menu"]')).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(menu(page)).toHaveCount(0);
});

test("Copy URL puts the frame's URL on the clipboard", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await open(page);
  const src = await frame(page, "s2").locator("iframe").getAttribute("src");
  expect(src).toContain("/invoices");
  await header(page, "s2").hover();
  await more(page, "s2").click();
  await menu(page).locator('[data-item="copyUrl"]').click();
  await expect(menu(page)).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(src);
});

test("Reload reloads only that frame", async ({ page }) => {
  await open(page);
  await mark(page, "s1");
  await mark(page, "s2");
  expect(await marked(page, "s1")).toBe(true);
  expect(await marked(page, "s2")).toBe(true);
  await header(page, "s2").hover();
  await more(page, "s2").click();
  await menu(page).locator('[data-item="reload"]').click();
  await expect(menu(page)).toHaveCount(0);
  // Invoices is a fresh window (the mark is gone, and the app is back); Dashboard kept its window.
  await expect.poll(() => marked(page, "s2"), { timeout: 30_000 }).toBe(false);
  await expect(frame(page, "s2").frameLocator("iframe").getByRole("heading", { name: "Invoices" }).first()).toBeVisible({ timeout: 30_000 });
  expect(await marked(page, "s1")).toBe(true);
  await expect(page.getByTestId("editor-frame")).toHaveCount(2);
});

test("⌘R reloads only the selected frame, not its neighbour or the editor", async ({ page }) => {
  await open(page);
  await mark(page, "s1");
  await mark(page, "s2");
  await page.evaluate(() => ((window as unknown as { __editor: number }).__editor = 1));
  await header(page, "s2").hover();
  await more(page, "s2").click();
  await expect(menu(page).locator('[data-item="reload"]')).toContainText("⌘R");
  await page.keyboard.press("Escape");
  // Select the frame on its name (the header's middle can be a chip, which opens its own menu instead).
  const h = await header(page, "s2").boundingBox();
  await header(page, "s2").click({ position: { x: 8, y: h!.height / 2 } });
  await expect(frame(page, "s2")).toHaveAttribute("data-selected", "");
  await page.locator("body").focus();
  // The editor takes the key (so the browser never reloads the editor): a later listener sees it prevented.
  await page.evaluate(() =>
    window.addEventListener("keydown", (e) => {
      if (e.code === "KeyR") (window as unknown as { __prevented?: boolean }).__prevented = e.defaultPrevented;
    }),
  );
  await page.keyboard.press("ControlOrMeta+r");
  expect(await page.evaluate(() => (window as unknown as { __prevented?: boolean }).__prevented)).toBe(true);
  await expect.poll(() => marked(page, "s2"), { timeout: 30_000 }).toBe(false);
  await expect(frame(page, "s2").frameLocator("iframe").getByRole("heading", { name: "Invoices" }).first()).toBeVisible({ timeout: 30_000 });
  expect(await marked(page, "s1")).toBe(true);
  expect(await page.evaluate(() => (window as unknown as { __editor?: number }).__editor)).toBe(1);
});

test("Interact in the frame menu selects that frame and turns Interact on; V turns it off", async ({ page }) => {
  await open(page);
  await expect(page.getByTestId("editor-interact-banner")).toHaveCount(0);
  await header(page, "s2").hover();
  await more(page, "s2").click();
  const row = menu(page).locator('[data-item="interact"]');
  await expect(row).not.toHaveAttribute("aria-disabled", "true");
  await expect(row).toContainText("I");
  await row.click();
  await expect(menu(page)).toHaveCount(0);
  await expect(frame(page, "s2")).toHaveAttribute("data-selected", "");
  await expect(frame(page, "s1")).not.toHaveAttribute("data-selected", "");
  const banner = page.getByTestId("editor-interact-banner");
  await expect(banner).toBeVisible();
  await expect(banner).toContainText("Interact · clicks go to the app · ⌘-click selects");
  await expect(page.getByTestId("editor-canvas")).toHaveAttribute("data-interact", "");
  // V (SY-1) goes back to Select.
  await page.keyboard.press("v");
  await expect(banner).toHaveCount(0);
  await expect(page.getByTestId("editor-canvas")).not.toHaveAttribute("data-interact", "");
});

/** The most colourful pixel of a PNG (max - min channel; 0 for a pure grey), decoded in a blank page. */
async function chroma(scratch: Page, png: Buffer): Promise<number> {
  return scratch.evaluate(async (b64) => {
    const img = new Image();
    img.src = `data:image/png;base64,${b64}`;
    await img.decode();
    const c = document.createElement("canvas");
    c.width = img.naturalWidth;
    c.height = img.naturalHeight;
    const ctx = c.getContext("2d")!;
    ctx.drawImage(img, 0, 0);
    const d = ctx.getImageData(0, 0, c.width, c.height).data;
    let max = 0;
    for (let i = 0; i < d.length; i += 4) max = Math.max(max, Math.max(d[i]!, d[i + 1]!, d[i + 2]!) - Math.min(d[i]!, d[i + 1]!, d[i + 2]!));
    return max;
  }, png.toString("base64"));
}
/** Pure greys, give or take rounding in the compositor. */
const GREY = 3;
const appRoot = (page: Page, id: string) => frame(page, id).frameLocator("iframe").locator("html");
const pill = (page: Page) => frame(page, "s2").frameLocator("iframe").locator(".pill--overdue").first();
const status = (dir: string) => git(dir, "status", "--porcelain", "--untracked-files=all");

test("⇧F on a selected frame: Real → Lo-fi → Mid → Real in pixels, the neighbour untouched, git status unchanged", async ({ page, context }) => {
  const scratch = await context.newPage();
  const before = status(app);
  await open(page);
  await expect(pill(page)).toBeVisible({ timeout: 30_000 });
  expect(await chroma(scratch, await pill(page).screenshot()), "Real: the Overdue pill is in colour").toBeGreaterThan(30);

  await frame(page, "s2").locator(".ed-frame").click();
  await expect(frame(page, "s2")).toHaveAttribute("data-selected", "");
  const dial = (level: string) => frame(page, "s2").getByTestId(`editor-frame-fidelity-${level}`);

  await page.keyboard.press("Shift+F");
  await expect(appRoot(page, "s2")).toHaveAttribute("data-inspa-fidelity", "lo-fi");
  await expect(dial("lo-fi")).toHaveAttribute("aria-checked", "true");
  await expect.poll(async () => chroma(scratch, await pill(page).screenshot()), { message: "Lo-fi: the pill is grey" }).toBeLessThanOrEqual(GREY);
  await expect(appRoot(page, "s1")).not.toHaveAttribute("data-inspa-fidelity", /.*/);
  // The selection inspa draws over the grey frame keeps its blue: the layer greys the app, never inspa's own marks.
  expect(await chroma(scratch, await frame(page, "s2").screenshot()), "the selection over the frame is still blue").toBeGreaterThan(30);
  expect(status(app)).toBe(before);

  await page.keyboard.press("Shift+F");
  await expect(appRoot(page, "s2")).toHaveAttribute("data-inspa-fidelity", "mid");
  await expect(dial("mid")).toHaveAttribute("aria-checked", "true");
  await expect.poll(async () => chroma(scratch, await pill(page).screenshot()), { message: "Mid: the pill is grey" }).toBeLessThanOrEqual(GREY);
  expect(status(app)).toBe(before);

  await page.keyboard.press("Shift+F");
  await expect(appRoot(page, "s2")).not.toHaveAttribute("data-inspa-fidelity", /.*/);
  await expect.poll(async () => chroma(scratch, await pill(page).screenshot()), { message: "Real: colour again" }).toBeGreaterThan(30);
  await expect(appRoot(page, "s1")).not.toHaveAttribute("data-inspa-fidelity", /.*/);
  expect(status(app)).toBe(before);
});

test("the frame menu's Fidelity row is the dial: it sets this frame only and stays open; ← → and ↵ pick; git status unchanged", async ({ page, context }) => {
  const scratch = await context.newPage();
  const before = status(app);
  await open(page);
  await expect(pill(page)).toBeVisible({ timeout: 30_000 });
  await header(page, "s2").hover();
  await more(page, "s2").click();
  await expect(menu(page)).toBeVisible();
  const row = menu(page).locator('[data-item="fidelity"]');
  await expect(row).toHaveAttribute("role", "group");
  await expect(row.getByTestId("editor-fmenu-dial")).toHaveClass(/\bv-dial\b/);
  const level = (l: string) => menu(page).getByTestId(`editor-fmenu-fidelity-${l}`);
  await expect(level("real")).toHaveAttribute("aria-checked", "true");
  await expect(row.locator(".k2")).toHaveText("⇧F");

  await level("mid").click();
  await expect(appRoot(page, "s2")).toHaveAttribute("data-inspa-fidelity", "mid");
  await expect(menu(page), "picking a level keeps the menu open").toBeVisible();
  await expect(level("mid")).toHaveAttribute("aria-checked", "true");
  await expect(level("real")).toHaveAttribute("aria-checked", "false");
  // The header's dial (shown on a frame set off Real) agrees.
  await expect(frame(page, "s2").getByTestId("editor-frame-fidelity-mid")).toHaveAttribute("aria-checked", "true");
  await expect.poll(async () => chroma(scratch, await pill(page).screenshot()), { message: "Mid: the pill is grey" }).toBeLessThanOrEqual(GREY);
  await expect(appRoot(page, "s1")).not.toHaveAttribute("data-inspa-fidelity", /.*/);
  expect(status(app)).toBe(before);

  // Keyboard: ← moves to Lo-fi, ↵ picks it; ← wraps to Real, ↵ picks it.
  await level("mid").focus();
  await page.keyboard.press("ArrowLeft");
  await expect(level("lo-fi")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(appRoot(page, "s2")).toHaveAttribute("data-inspa-fidelity", "lo-fi");
  await expect(level("lo-fi")).toHaveAttribute("aria-checked", "true");
  await page.keyboard.press("ArrowLeft");
  await expect(level("real")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(appRoot(page, "s2")).not.toHaveAttribute("data-inspa-fidelity", /.*/);
  await expect.poll(async () => chroma(scratch, await pill(page).screenshot()), { message: "Real: colour again" }).toBeGreaterThan(30);

  await page.keyboard.press("Escape");
  await expect(menu(page)).toHaveCount(0);
  await expect(more(page, "s2")).toBeFocused();
  expect(status(app)).toBe(before);
});

test("with nothing selected, ⇧F and the canvas dial set every frame; git status unchanged", async ({ page, context }) => {
  const scratch = await context.newPage();
  const before = status(app);
  await open(page);
  await expect(pill(page)).toBeVisible({ timeout: 30_000 });
  await expect(page.locator("[data-frame][data-selected]")).toHaveCount(0);
  const canvasDial = (level: string) => page.getByTestId(`editor-canvas-fidelity-${level}`);
  await expect(canvasDial("real")).toHaveAttribute("aria-checked", "true");

  await page.keyboard.press("Shift+F");
  await expect(canvasDial("lo-fi")).toHaveAttribute("aria-checked", "true");
  for (const id of ["s1", "s2"]) await expect(appRoot(page, id)).toHaveAttribute("data-inspa-fidelity", "lo-fi");
  await expect.poll(async () => chroma(scratch, await pill(page).screenshot())).toBeLessThanOrEqual(GREY);
  // Each frame's own dial shows the level it is drawn at.
  await expect(frame(page, "s2").getByTestId("editor-frame-fidelity-lo-fi")).toHaveAttribute("aria-checked", "true");

  await canvasDial("mid").click();
  for (const id of ["s1", "s2"]) await expect(appRoot(page, id)).toHaveAttribute("data-inspa-fidelity", "mid");
  expect(status(app)).toBe(before);

  await canvasDial("real").click();
  for (const id of ["s1", "s2"]) await expect(appRoot(page, id)).not.toHaveAttribute("data-inspa-fidelity", /.*/);
  await expect.poll(async () => chroma(scratch, await pill(page).screenshot())).toBeGreaterThan(30);
  expect(status(app)).toBe(before);
});

test("an explore draft: Explore badge, Screens › Explore lists it, Make it real in Drafts moves it out of Explore", async ({ page, request }, info) => {
  test.setTimeout(120_000);
  const before = status(app);
  const made = await request.post(new URL("/api/explore-drafts", baseUrl).toString(), {
    headers: { origin: new URL(baseUrl).origin },
    data: {
      name: "plans",
      intent: { asked: "Plans page" },
      files: { "A.tsx": "export default function PlansDraft() { return <main>Plans</main>; }\n" },
    },
  });
  expect(made.status(), await made.text()).toBe(200);
  // A second one stays an explore draft throughout: Make it real on plans must not reload it.
  const other = await request.post(new URL("/api/explore-drafts", baseUrl).toString(), {
    headers: { origin: new URL(baseUrl).origin },
    data: {
      name: "pricing",
      intent: { asked: "Pricing page" },
      files: { "A.tsx": "export default function PricingDraft() { return <main>Pricing</main>; }\n" },
    },
  });
  expect(other.status(), await other.text()).toBe(200);
  // An explore draft lives outside the files until Make it real (E15).
  expect(status(app)).toBe(before);

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL("/?editor=2", baseUrl).toString());
  const draft = frame(page, "explore:plans");
  await expect(draft).toHaveCount(1, { timeout: 30_000 });
  await expect(draft.getByTestId("editor-frame-explore")).toHaveText("Explore");

  // Screens › Explore lists the explore drafts, and only them.
  await page.mouse.click(720, 880);
  await page.keyboard.press("ControlOrMeta+1");
  const panel = page.getByTestId("editor-panel");
  await expect(panel).toHaveAttribute("data-panel", "screens");
  await panel.getByTestId("screens-filter-explore").click();
  await expect(panel.getByTestId("screens-filter-explore")).toHaveAttribute("aria-pressed", "true");
  await expect(panel.getByTestId("screens-row")).toHaveCount(2);
  await expect(panel.getByTestId("screens-row").filter({ hasText: "plans" })).toHaveCount(1);
  await info.attach("explore-filter.png", { body: await page.screenshot(), contentType: "image/png" });

  // The frame menu offers both places, with no git words. (The panel closes first: it covers the explore row.)
  await page.keyboard.press("ControlOrMeta+1");
  await expect(panel).toHaveCount(0);
  await draft.scrollIntoViewIfNeeded();
  await draft.getByTestId("editor-frame-header").click({ button: "right", position: { x: 8, y: 10 } });
  await expect(menu(page)).toBeVisible();
  const real = menu(page).locator('[data-item="makeReal"]');
  await expect(real).toHaveText("Make it real in Drafts");
  await expect(menu(page).locator('[data-item="makeRealPage"]')).toHaveText("Make it real on a page");
  await info.attach("explore-menu.png", { body: await page.screenshot(), contentType: "image/png" });
  await expect(frame(page, "explore:pricing").locator("iframe")).toHaveCount(1, { timeout: 30_000 });
  await mark(page, "explore:pricing");
  await real.click();

  // It lands in inspa/drafts/plans/, leaves the explore row and the Explore filter.
  await expect.poll(() => existsSync(join(app, "inspa", "drafts", "plans")), { timeout: 30_000 }).toBe(true);
  expect(readdirSync(join(app, "inspa", "drafts", "plans"))).toContain("A.tsx");
  await expect(draft).toHaveCount(0, { timeout: 30_000 });
  // It is a Draft frame now, where the explore frame was: the Draft chip and its file in the header (FR-9).
  const drafted = page.getByTestId("editor-frame").filter({ has: page.getByTestId("editor-frame-file").filter({ hasText: "inspa/drafts/plans/A.tsx" }) });
  await expect(drafted).toHaveCount(1, { timeout: 30_000 });
  await expect(drafted.getByTestId("editor-frame-draft")).toHaveText("Draft");
  await expect(drafted.getByTestId("editor-frame-explore")).toHaveCount(0);
  await expect(drafted.locator("iframe")).toHaveAttribute("src", /\/__inspa\/proto\/plans/);
  await info.attach("explore-draft-frame.png", { body: await page.screenshot(), contentType: "image/png" });
  // The other explore draft's frame stayed mounted: its app was not reloaded.
  await page.waitForTimeout(1000);
  expect(await marked(page, "explore:pricing")).toBe(true);
  // It stays on the canvas: the layout holds it.
  await page.reload();
  await expect(drafted).toHaveCount(1, { timeout: 30_000 });
  await expect(drafted.getByTestId("editor-frame-draft")).toHaveText("Draft");
  await page.keyboard.press("ControlOrMeta+1");
  await expect(panel).toHaveAttribute("data-panel", "screens");
  await panel.getByTestId("screens-filter-explore").click();
  await expect(panel.getByTestId("screens-filter-explore")).toHaveAttribute("aria-pressed", "true");
  await expect(panel.getByTestId("screens-row")).toHaveCount(1);
  await expect(panel.getByTestId("screens-row").filter({ hasText: "plans" })).toHaveCount(0);
  await info.attach("explore-made-real.png", { body: await page.screenshot(), contentType: "image/png" });
  // Undo takes the step back: the explore draft returns and the Draft frame leaves the canvas (nothing points at a
  // folder that is gone). History's Undo is this same call.
  const undo = await request.post(new URL("/api/session/undo", baseUrl).toString(), { headers: { origin: new URL(baseUrl).origin }, data: {} });
  expect(undo.status(), await undo.text()).toBe(200);
  expect(existsSync(join(app, "inspa", "drafts", "plans"))).toBe(false);
  await page.reload();
  await expect(draft).toHaveCount(1, { timeout: 30_000 });
  await expect(page.locator('[data-testid="editor-frame"][aria-label$="/__inspa/proto/plans"]')).toHaveCount(0);
  await expect(drafted).toHaveCount(0);
});
