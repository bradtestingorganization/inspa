// Playwright project `editor-composer` (derived from this file, see e2e/projects.mjs): the editor's composer (#609;
// master doc › E10 Composer) on examples/ledgerly's Invoices, with the fake agent:
//   1. CM-2 Sketch: the Sketch button (P's tooltip) turns OV-12's Sketch tool on, in ink; Select turns it off; P on the
//      canvas stays the overlay's key and the button follows it.
//   2. CM-2 Comment C: the Comment button (C's tooltip) opens Comments with its field focused, like C; Space held over
//      the canvas shows the hand in the active tool's slot until it is let go.
//   3. CM-6 sketch marks: a ring drawn on the frame reads "1 mark" in the composer; a prompt on the screen sends it as
//      a context line ("Sketch: a ring ...") with the edit, and the mark leaves the canvas.
//   4. CM-7 ×3: off by default (↵ sends one edit, as CM-6 shows); ⌘↵ asks `/api/variants` for three options, the path
//      RN-8's option frames are drawn from (editor-runs.spec.ts).
// Screenshots (the tools at rest and sketching, the marks chip, both themes) go to the test's output folder (the
// polish pass); INSPA_E2E_VIDEO=1 also records a video.
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

const WORKSPACE = {
  schemaVersion: 2,
  screens: [
    {
      id: "s2",
      route: "/invoices",
      label: "Invoices",
      viewport: "desktop",
      x: 0,
      y: 0,
      w: 1280,
      h: 800,
    },
  ],
  sections: [],
  flows: [],
};

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.use({
  video: process.env.INSPA_E2E_VIDEO ? { mode: "on", size: { width: 1440, height: 900 } } : "off",
});

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-editor-composer-");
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

async function open(page: Page, theme: "light" | "dark" = "light") {
  await page.emulateMedia({ colorScheme: theme });
  await page.setViewportSize({ width: 1440, height: 900 });
  // Past the first run: its welcome toast (C01) would sit over the composer's chips in the screenshots.
  await page.addInitScript(() => localStorage.setItem("inspa.editor.welcomed", "1"));
  await page.goto(new URL("/", baseUrl).toString());
  await expect(page.getByTestId("editor")).toBeVisible({ timeout: 30_000 });
  await expect(page.locator("iframe.ed-app")).toHaveAttribute("data-loaded", "", { timeout: 60_000 });
  await expect(page.getByTestId("editor-overlay")).toHaveAttribute("data-boxes", /[1-9]/, { timeout: 30_000 });
  await expect(page.getByTestId("composer")).toBeVisible();
}

/** The demo's routes are known only from its sidebar links; give it a router that declares /invoices on App.tsx's <main>. */
async function withRouter(page: Page) {
  const lines = readFileSync(join(app, "src/App.tsx"), "utf8").split(/\r?\n/);
  const line = lines.findIndex((l) => l.includes("<main")) + 1;
  expect(line).toBeGreaterThan(0);
  await page.route("**/api/routes", (r) =>
    r.fulfill({
      json: {
        router: "react-router",
        routes: [
          {
            path: "/invoices",
            label: "Invoices",
            dynamic: false,
            source: "router",
            file: "src/App.tsx",
            line,
          },
        ],
      },
    }),
  );
}

/** A closed loop (a ring, OV-12's classify) of radius `r` around the frame's on-screen centre. */
async function drawRing(page: Page, r = 60) {
  const b = await page.locator("iframe.ed-app").boundingBox();
  if (!b) throw new Error("no frame box");
  const cx = b.x + b.width / 2;
  const cy = b.y + b.height / 2;
  await page.mouse.move(cx + r, cy);
  await page.mouse.down();
  for (let i = 1; i <= 24; i++) {
    const a = (i / 24) * Math.PI * 2;
    await page.mouse.move(cx + r * Math.cos(a), cy + r * Math.sin(a));
  }
  await page.mouse.up();
}

/** The tools island and the composer capsule, on screen. */
async function islands(page: Page) {
  const tools = await page.getByTestId("composer-tools-island").boundingBox();
  const comp = await page.getByTestId("composer").boundingBox();
  if (!tools || !comp) throw new Error("no islands");
  return { tools, comp };
}

test("#883 two islands: full at rest and with a selection, 8 px apart, bottom-aligned, centred on the canvas", async ({ page }, info) => {
  for (const theme of ["light", "dark"] as const) {
    await open(page, theme);
    const island = page.getByTestId("composer-tools-island");
    await expect(island).not.toHaveAttribute("data-folded", "");
    expect(await page.getByTestId("composer-tools").locator("button").count()).toBeGreaterThanOrEqual(3);
    // The tools are their own island, not inside the composer capsule.
    await expect(page.getByTestId("composer").getByTestId("composer-tools")).toHaveCount(0);
    const { tools, comp } = await islands(page);
    expect(tools.height).toBe(48);
    expect(comp.height).toBe(48);
    expect(Math.round(comp.x - (tools.x + tools.width))).toBe(8);
    expect(Math.round(tools.y + tools.height)).toBe(Math.round(comp.y + comp.height));
    const canvas = (await page.getByTestId("editor-canvas").boundingBox())!;
    const wrap = (await page.getByTestId("composer-wrap").boundingBox())!;
    const mid = (tools.x + comp.x + comp.width) / 2;
    expect(Math.abs(mid - (wrap.x + wrap.width / 2))).toBeLessThanOrEqual(1);
    expect(canvas.width).toBeGreaterThan(0);
    await page.screenshot({
      path: info.outputPath(`islands-idle-${theme}.png`),
    });

    // With a selection: a click on the frame selects; both islands stay full and 48 px.
    const b = (await page.locator("iframe.ed-app").boundingBox())!;
    await page.mouse.click(b.x + b.width / 2, b.y + 120);
    await expect(page.getByTestId("composer-target")).toBeVisible();
    await expect(island).not.toHaveAttribute("data-folded", "");
    expect((await islands(page)).comp.height).toBe(48);
    await page.screenshot({
      path: info.outputPath(`islands-selected-${theme}.png`),
    });
  }
});

test("#883 focus folds the tools to the active one; hover opens them leftward, leaving folds them; the composer never moves", async ({ page }, info) => {
  await open(page);
  const island = page.getByTestId("composer-tools-island");
  await page.keyboard.press("ControlOrMeta+k");
  await expect(page.getByTestId("composer-input")).toBeFocused();
  await expect(island).toHaveAttribute("data-folded", "");
  await expect(page.getByTestId("composer-tools").locator("button")).toHaveCount(1);
  await expect(page.getByTestId("composer-tool-select")).toHaveAttribute("aria-checked", "true");
  const folded = await islands(page);
  expect(Math.round(folded.tools.width)).toBe(46);
  expect(Math.round(folded.tools.y + folded.tools.height)).toBe(Math.round(folded.comp.y + folded.comp.height));
  await page.keyboard.type("Make the overdue rows louder");
  await page.screenshot({ path: info.outputPath("islands-folded.png") });

  // Hover: opens after 120 ms (not at once), all tools, leftward, right edge fixed; the composer stays put.
  await page.mouse.move(folded.tools.x + 23, folded.tools.y + 24);
  await expect(island).not.toHaveAttribute("data-open", "");
  await expect(island).toHaveAttribute("data-open", "", { timeout: 1000 });
  await expect(page.getByTestId("composer-tools").locator("button").first()).toBeVisible();
  expect(await page.getByTestId("composer-tools").locator("button").count()).toBeGreaterThanOrEqual(3);
  const bar = (await page.getByTestId("composer-tools").boundingBox())!;
  expect(Math.round(bar.x + bar.width)).toBe(Math.round(folded.tools.x + folded.tools.width));
  expect(bar.x).toBeLessThan(folded.tools.x);
  const opened = await islands(page);
  expect(opened.comp).toEqual(folded.comp);
  await expect(page.getByTestId("composer-input")).toBeFocused();
  await page.waitForTimeout(200);
  await page.screenshot({ path: info.outputPath("islands-open-on-hover.png") });
  await page.emulateMedia({ colorScheme: "dark" });
  await page.screenshot({
    path: info.outputPath("islands-open-on-hover-dark.png"),
  });
  await page.emulateMedia({ colorScheme: "light" });

  // Leaving: folds again (300 ms later), the text kept.
  await page.mouse.move(folded.comp.x + folded.comp.width / 2, folded.comp.y - 200);
  await expect(island).toHaveAttribute("data-open", "");
  await expect(island).not.toHaveAttribute("data-open", "", { timeout: 1000 });
  await expect(page.getByTestId("composer-tools").locator("button")).toHaveCount(1);
  await expect(page.getByTestId("composer-input")).toHaveValue("Make the overdue rows louder");
});

test("#883 picking a tool while expanded keeps the draft and gives the keys back to the canvas; tool keys work folded", async ({ page }) => {
  await open(page);
  const island = page.getByTestId("composer-tools-island");
  await page.keyboard.press("ControlOrMeta+k");
  await page.keyboard.type("Tighten the table");
  await expect(island).toHaveAttribute("data-folded", "");
  const { tools } = await islands(page);
  await page.mouse.move(tools.x + 23, tools.y + 24);
  await expect(island).toHaveAttribute("data-open", "");
  await page.getByTestId("composer-tool-interact").click();
  await expect(page.getByTestId("composer-tool-interact")).toHaveAttribute("aria-checked", "true");
  await expect(page.getByTestId("composer-input")).not.toBeFocused();
  await expect(page.getByTestId("composer")).not.toHaveAttribute("data-open", "");
  await expect(island).not.toHaveAttribute("data-folded", "");
  // The draft is kept: ⌘K brings it back.
  await page.keyboard.press("ControlOrMeta+k");
  await expect(page.getByTestId("composer-input")).toHaveValue("Tighten the table");
  await expect(island).toHaveAttribute("data-folded", "");
  await expect(page.getByTestId("composer-tool-interact")).toHaveAttribute("aria-checked", "true");

  // Tool keys belong to the canvas (E10 CM-2: whenever no text field has focus): with the input left, text kept, V and P switch tools.
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("composer-input")).not.toBeFocused();
  await page.keyboard.press("v");
  await expect(page.getByTestId("composer-tool-select")).toHaveAttribute("aria-checked", "true");
  await page.keyboard.press("Escape");

  // Keyboard focus on the folded tools opens them too (Shift+Tab from the input), and the composer stays open.
  await page.keyboard.press("ControlOrMeta+k");
  await expect(island).toHaveAttribute("data-folded", "");
  await page.getByTestId("composer-tool-select").focus();
  await expect(island).toHaveAttribute("data-open", "");
  await expect(page.getByTestId("composer")).toHaveAttribute("data-open", "");
});

test("#883 reduced motion: the tools open with no slide, an instant swap", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await open(page);
  await page.emulateMedia({ reducedMotion: "reduce" });
  const island = page.getByTestId("composer-tools-island");
  await page.keyboard.press("ControlOrMeta+k");
  const { tools } = await islands(page);
  await page.mouse.move(tools.x + 23, tools.y + 24);
  await expect(island).toHaveAttribute("data-open", "");
  const anim = await page.getByTestId("composer-tool-interact").evaluate((el) => getComputedStyle(el).animationName);
  expect(anim).toBe("none");
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.mouse.move(0, 0);
  await expect(island).not.toHaveAttribute("data-open", "");
  await page.mouse.move(tools.x + 23, tools.y + 24);
  await expect(island).toHaveAttribute("data-open", "");
  expect(await page.getByTestId("composer-tool-interact").evaluate((el) => getComputedStyle(el).animationName)).toBe("ed-tools-in");
});

/** The Comment tool's flow on a frame's title: the tool is on, a click on the element opens the box at its pin, Enter posts it and leaves the tool. */
async function commentOnTitle(page: Page, tool: Locator, text: string, shot?: string) {
  await expect(tool).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("editor-canvas")).toHaveAttribute("data-commenting", "");
  const title = page.frameLocator("iframe.ed-app").locator("h1").first();
  await expect(title).toBeVisible({ timeout: 30_000 });
  const f = await page.locator("iframe.ed-app").evaluate((el: HTMLIFrameElement) => {
    const r = el.getBoundingClientRect();
    return { x: r.left, y: r.top, k: r.width / el.offsetWidth };
  });
  const r = await title.evaluate((el) => el.getBoundingClientRect().toJSON() as { x: number; y: number; width: number; height: number });
  const at = { x: f.x + (r.x + r.width / 2) * f.k, y: f.y + (r.y + r.height / 2) * f.k };
  await page.mouse.move(at.x, at.y);
  await page.mouse.move(at.x + 1, at.y);
  await page.mouse.down();
  await page.mouse.up();
  const box = page.getByTestId("comment-inline");
  await expect(box).toBeVisible();
  await expect(box.locator("textarea")).toBeFocused();
  if (shot) await page.screenshot({ path: shot });
  await page.keyboard.type(text);
  await page.keyboard.press("Enter");
  await expect(box).toHaveCount(0);
  await expect(tool).toHaveAttribute("aria-pressed", "false");
}

test("CM-2 the Comment tool: click an element, type, Enter posts a pin and leaves the tool; Space held shows the hand", async ({ page }, info) => {
  for (const theme of ["light", "dark"] as const) {
    await open(page, theme);
    const comment = page.getByTestId("composer-tool-comment");
    await expect(comment).toHaveAttribute("data-tip", "Comment");
    await expect(comment).toHaveAttribute("data-tip-key", "C");
    await expect(comment).toHaveAttribute("aria-label", "Comment");
    await comment.click();
    await commentOnTitle(page, comment, "Tighter header", info.outputPath(`composer-comment-${theme}.png`));
    // Out of the field: the canvas has the keys again.
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());

    // Space held: the active tool's slot (Select) is the hand, in ink; let go, Select again. No slot moves.
    const select = page.getByTestId("composer-tool-select");
    const before = await select.boundingBox();
    await page.keyboard.down("Space");
    await expect(select).toHaveAttribute("data-hand", "");
    await expect(select).toHaveAttribute("aria-label", "Hand");
    await expect(select).toHaveAttribute("data-tip", "Hand");
    await expect(select).toHaveAttribute("data-tip-key", "Hold Space");
    expect(await select.boundingBox()).toEqual(before);
    await page.screenshot({
      path: info.outputPath(`composer-hand-${theme}.png`),
    });
    await page.keyboard.up("Space");
    await expect(select).not.toHaveAttribute("data-hand", "");
    await expect(select).toHaveAttribute("aria-label", "Select");
  }
});

test("CM-2 Comment folds with the island while the composer is expanded and opens with it", async ({ page }) => {
  await open(page);
  await page.keyboard.press("ControlOrMeta+k");
  await expect(page.getByTestId("composer-tools-island")).toHaveAttribute("data-folded", "");
  await expect(page.getByTestId("composer-tool-comment")).toHaveCount(0);
  await page.getByTestId("composer-tools-island").hover();
  await expect(page.getByTestId("composer-tool-comment")).toBeVisible();
  await page.getByTestId("composer-tool-comment").click();
  await commentOnTitle(page, page.getByTestId("composer-tool-comment"), "Folded island, same tool");
});

test("CM-11 places with thumbnails: a Go to row shows its screen's snapshot tile, 44 x 30 in a 38 px row", async ({ page }, info) => {
  for (const theme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: theme });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.addInitScript(() => localStorage.setItem("inspa.editor.welcomed", "1"));
    // `?snapshots=fake` is the host's stand-in for the engine's tiles (EditorHost `snapshotsFor`).
    await page.goto(new URL("/?snapshots=fake", baseUrl).toString());
    await expect(page.getByTestId("editor")).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId("composer")).toBeVisible();
    await page.getByTestId("composer-input").click();
    await page.getByTestId("composer-input").fill("Invoices");
    const row = page.locator('[data-testid^="composer-row-place-"]').first();
    await expect(row).toBeVisible();
    await expect(row).toContainText("Go to Invoices");
    const thumb = row.getByTestId("composer-place-thumb");
    await expect(thumb).toHaveJSProperty("tagName", "IMG");
    await expect.poll(() => thumb.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)).toBe(true);
    const box = await thumb.boundingBox();
    expect(box && Math.round(box.width)).toBe(44);
    expect(box && Math.round(box.height)).toBe(30);
    expect(Math.round((await row.boundingBox())?.height ?? 0)).toBe(38);
    // The prompt is still the last row, so ↵ always sends.
    await expect(page.getByTestId("composer-sugg").locator('[role="option"]').last()).toHaveAttribute("data-testid", "composer-row-prompt");
    await page.screenshot({
      path: info.outputPath(`composer-places-${theme}.png`),
    });
    await page.getByTestId("composer-sugg").screenshot({
      path: info.outputPath(`composer-places-sugg-${theme}.png`),
    });
  }
});

// CM-7 (E10; Decisions 29 Nov, Defaults: one result by default, ×3 is a choice): the ×3 toggle is off, and ⌘↵ sends the
// prompt as ×3, to `/api/variants` (three options), not `/api/edit`. The options themselves, as frames beside the
// original, are RN-8's (editor-runs.spec.ts); here the request is answered with an error so no options are left over.
test("CM-7: ×3 is off by default; ⌘↵ asks for three options", async ({ page }) => {
  test.setTimeout(120_000);
  await withRouter(page);
  await open(page);
  await page.keyboard.press("ControlOrMeta+p");
  await page.keyboard.type("Invoices");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("composer-target")).toHaveText("Invoices");
  await page.keyboard.press("ControlOrMeta+k");
  await expect(page.getByTestId("composer-input")).toBeFocused();
  await expect(page.getByTestId("composer-x3")).toHaveAttribute("aria-pressed", "false");
  const edits: string[] = [];
  page.on("request", (r) => {
    if (r.method() === "POST" && r.url().endsWith("/api/edit")) edits.push(r.url());
  });
  await page.route("**/api/variants", (r) =>
    r.request().method() === "POST" ? r.fulfill({ status: 503, json: { error: "not in this test" } }) : r.continue(),
  );
  await page.keyboard.type("Three takes on the header");
  const variants = page.waitForRequest((r) => r.url().endsWith("/api/variants") && r.method() === "POST");
  await page.keyboard.press("ControlOrMeta+Enter");
  const body = (await variants).postDataJSON() as { prompt?: string };
  expect(JSON.stringify(body)).toContain("Three takes on the header");
  await expect(page.getByTestId("composer-input")).toHaveValue("");
  expect(edits).toEqual([]);
  // ⌘↵ is this prompt only: the toggle stays off.
  await expect(page.getByTestId("composer-x3")).toHaveAttribute("aria-pressed", "false");
});
