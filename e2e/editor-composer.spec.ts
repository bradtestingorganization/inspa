// Playwright project `editor-composer` (derived from this file, see e2e/projects.mjs): the editor's composer (#609;
// master doc › E10 Composer) on examples/ledgerly's Invoices, with the fake agent:
//   1. CM-2 Sketch: the Sketch button (P's tooltip) turns OV-12's Sketch tool on, in ink; Select turns it off; P on the
//      canvas stays the overlay's key and the button follows it.
//   2. CM-2 Comment C: the Comment button (C's tooltip) is a show/hide switch (role=switch, aria-checked, on by default; #1192) that shows or hides the
//      comments on the canvas, like C; Space held over the canvas shows the hand in the active tool's slot until it is let go.
//   3. CM-6 sketch marks: a ring drawn on the frame reads "1 mark" in the composer; a prompt on the screen sends it as
//      a context line ("Sketch: a ring ...") with the edit, and the mark leaves the canvas.
//   4. CM-7 ×3: off by default (↵ sends one edit, as CM-6 shows); ⌘↵ asks `/api/variants` for three options, the path
//      RN-8's option frames are drawn from (editor-runs.spec.ts).
// Screenshots (the tools at rest and sketching, the marks chip, both themes) go to the test's output folder (the
// polish pass); INSPA_E2E_VIDEO=1 also records a video.
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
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

/** The composer capsule, on screen. */
async function capsule(page: Page) {
  const comp = await page.getByTestId("composer").boundingBox();
  if (!comp) throw new Error("no composer");
  return comp;
}

// V3-08 (1 Dec) replaces #883's two islands (tools folding beside the composer, opening on hover) with one capsule: the
// tools are its first segment and step aside inside the card. These are #883's checks, on the V3-08 shape.
test("V3-08 one island: the tools are the capsule's first segment, at rest and with a selection, 52 px, centred", async ({ page }, info) => {
  for (const theme of ["light", "dark"] as const) {
    await open(page, theme);
    const island = page.getByTestId("composer-tools-island");
    await expect(island).not.toHaveAttribute("data-hidden", "");
    expect(await page.getByTestId("composer-tools").locator("button").count()).toBeGreaterThanOrEqual(3);
    // The tools are inside the composer capsule.
    await expect(page.getByTestId("composer").getByTestId("composer-tools")).toHaveCount(1);
    const comp = await capsule(page);
    expect(Math.round(comp.height)).toBe(52);
    const tools = (await island.boundingBox())!;
    expect(tools.x).toBeGreaterThanOrEqual(comp.x);
    expect(tools.x + tools.width).toBeLessThan(comp.x + comp.width);
    const wrap = (await page.getByTestId("composer-wrap").boundingBox())!;
    expect(Math.abs(comp.x + comp.width / 2 - (wrap.x + wrap.width / 2))).toBeLessThanOrEqual(1);
    await page.screenshot({ path: info.outputPath(`islands-idle-${theme}.png`) });

    // With a selection: a click on the frame selects; the capsule stays 52 px with its tools.
    const b = (await page.locator("iframe.ed-app").boundingBox())!;
    await page.mouse.click(b.x + b.width / 2, b.y + 120);
    await expect(page.getByTestId("composer-target")).toBeVisible();
    await expect(island).not.toHaveAttribute("data-hidden", "");
    expect(Math.round((await capsule(page)).height)).toBe(52);
    await page.screenshot({ path: info.outputPath(`islands-selected-${theme}.png`) });
  }
});

test("V3-08 focus: the capsule rises into the card and the tools step aside; leaving brings them back, the draft kept", async ({ page }, info) => {
  await open(page);
  const island = page.getByTestId("composer-tools-island");
  const rest = await capsule(page);
  await page.keyboard.press("ControlOrMeta+k");
  await expect(page.getByTestId("composer-input")).toBeFocused();
  await expect(island).toHaveAttribute("data-hidden", "");
  await page.keyboard.type("Make the overdue rows louder");
  const card = await capsule(page);
  // Bottom-anchored: the card grows up and out from the capsule's bottom edge.
  expect(Math.round(card.y + card.height)).toBe(Math.round(rest.y + rest.height));
  await page.screenshot({ path: info.outputPath("islands-folded.png") });
  await page.keyboard.press("Escape");
  await expect(island).not.toHaveAttribute("data-hidden", "");
  await expect(page.getByTestId("composer")).toHaveAttribute("data-state", "rest");
  await page.keyboard.press("ControlOrMeta+k");
  await expect(page.getByTestId("composer-input")).toHaveValue("Make the overdue rows louder");
});

test("V3-08 tool keys belong to the canvas: with the input left the draft is kept and V and I switch tools", async ({ page }) => {
  await open(page);
  await page.keyboard.press("ControlOrMeta+k");
  await page.keyboard.type("Tighten the table");
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("composer-input")).not.toBeFocused();
  await page.keyboard.press("i");
  await expect(page.getByTestId("composer-tool-interact")).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("v");
  await expect(page.getByTestId("composer-tool-select")).toHaveAttribute("aria-pressed", "true");
  // A click on a tool at rest picks it and leaves the composer at rest.
  await page.getByTestId("composer-tool-interact").click();
  await expect(page.getByTestId("composer-tool-interact")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("composer")).not.toHaveAttribute("data-open", "");
  // The draft is kept: ⌘K brings it back.
  await page.keyboard.press("ControlOrMeta+k");
  await expect(page.getByTestId("composer-input")).toHaveValue("Tighten the table");
});

test("V3-08 reduced motion: the tool pill jumps to the tool, no glide", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await open(page);
  await page.getByTestId("composer-tool-interact").click();
  const pill = page.locator('[data-glide="tool-pill"]');
  await expect(pill).toHaveAttribute("data-motion", "fade");
  const [p, t] = await Promise.all([pill.boundingBox(), page.getByTestId("composer-tool-interact").boundingBox()]);
  expect(Math.abs(p!.x - t!.x)).toBeLessThanOrEqual(1);
  await page.getByTestId("composer-tool-select").click();
});
// V3-08 CM-2 (#1310): there is no Comment tool; C shows or hides comments, and the + menu's "Show comments" row does too.
const commentsRow = async (page: Page) => {
  // The + chip is on the open composer's controls row.
  if (!(await page.getByTestId("composer-plus").isVisible())) await page.getByTestId("composer-input").click();
  await page.getByTestId("composer-plus").click();
  const row = page.getByTestId("composer-plus-menu").getByTestId("composer-plus-comments");
  await expect(row).toBeVisible();
  return row;
};
const closeMenu = async (page: Page) => {
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("composer-plus-menu")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("composer-input")).not.toBeFocused();
};

test("CM-2 no Comment tool: the + menu's Show comments (C) row toggles the comments (on by default), like C; Space held shows the hand", async ({
  page,
}, info) => {
  for (const theme of ["light", "dark"] as const) {
    await open(page, theme);
    await expect(page.getByTestId("composer-tool-comment")).toHaveCount(0);
    let row = await commentsRow(page);
    await expect(row).toHaveAttribute("role", "menuitemcheckbox");
    await expect(row).toContainText("Show comments");
    await expect(row.locator(".k2")).toHaveText("C");
    await expect(row).toHaveAttribute("aria-checked", "true");
    await page.screenshot({
      path: info.outputPath(`composer-comment-on-${theme}.png`),
    });
    await row.click();
    await expect(page.getByTestId("composer-plus-menu")).toHaveCount(0);
    row = await commentsRow(page);
    await expect(row).toHaveAttribute("aria-checked", "false");
    await page.screenshot({
      path: info.outputPath(`composer-comment-off-${theme}.png`),
    });
    await closeMenu(page);
    // C does the same from the canvas.
    await page.keyboard.press("c");
    row = await commentsRow(page);
    await expect(row).toHaveAttribute("aria-checked", "true");
    await closeMenu(page);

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

test("CM-2 the tools step aside while the card is open and come back with them; Show comments stays in the + menu", async ({ page }) => {
  await open(page);
  await page.keyboard.press("ControlOrMeta+k");
  await expect(page.getByTestId("composer-tools-island")).toHaveAttribute("data-hidden", "");
  const row = await commentsRow(page);
  await row.click();
  await expect(page.getByTestId("composer-plus-menu")).toHaveCount(0);
  await expect(await commentsRow(page)).toHaveAttribute("aria-checked", "false");
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("composer-plus-menu")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("composer-tools-island")).not.toHaveAttribute("data-hidden", "");
  await expect(page.getByTestId("composer-tool-select")).toBeVisible();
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
    // #1310: no row repeats the prompt; the place isn't highlighted, so ↵ still sends the words.
    await expect(page.getByTestId("composer-row-prompt")).toHaveCount(0);
    await expect(row).toHaveAttribute("aria-selected", "false");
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
  // ⌘↵ is this prompt only: the toggle stays off. (V3-08: after a send the composer rests with focus in the input; ⌘K opens
  // the card again to show its controls.)
  await page.keyboard.press("ControlOrMeta+k");
  await expect(page.getByTestId("composer-x3")).toHaveAttribute("aria-pressed", "false");
});
