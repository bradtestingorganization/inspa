// Playwright project `editor-composer` (derived from this file, see e2e/projects.mjs): the editor's composer (#609;
// master doc › E10 Composer) on examples/ledgerly's Invoices, with the fake agent:
//   1. CM-2 Sketch: the Sketch button (P's tooltip) turns OV-12's Sketch tool on, in ink; Select turns it off; P on the
//      canvas stays the overlay's key and the button follows it.
//   2. CM-6 sketch marks: a ring drawn on the frame reads "1 mark" in the composer; a prompt on the screen sends it as
//      a context line ("Sketch: a ring ...") with the edit, and the mark leaves the canvas.
// Screenshots (the tools at rest and sketching, the marks chip, both themes) go to the test's output folder (the
// polish pass); INSPA_E2E_VIDEO=1 also records a video.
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

test.use({ video: process.env.INSPA_E2E_VIDEO ? { mode: "on", size: { width: 1440, height: 900 } } : "off" });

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
      json: { router: "react-router", routes: [{ path: "/invoices", label: "Invoices", dynamic: false, source: "router", file: "src/App.tsx", line }] },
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

test("CM-2 Sketch: the button turns OV-12's Sketch on in ink, Select turns it off, and P stays the overlay's key", async ({ page }, info) => {
  for (const theme of ["light", "dark"] as const) {
    await open(page, theme);
    const composer = page.getByTestId("composer");
    const select = page.getByTestId("composer-tool-select");
    const sketch = page.getByTestId("composer-tool-sketch");
    await expect(sketch).toHaveAttribute("title", "Sketch (P)");
    await expect(sketch).toHaveAttribute("aria-checked", "false");
    // E10's order: Select, Interact, Draft frame (when the host can make one), Sketch.
    const ids = await page
      .getByTestId("composer-tools")
      .locator("button")
      .evaluateAll((bs) => bs.map((b) => b.getAttribute("data-testid")));
    expect(ids[0]).toBe("composer-tool-select");
    expect(ids[1]).toBe("composer-tool-interact");
    expect(ids.at(-1)).toBe("composer-tool-sketch");
    await page.screenshot({ path: info.outputPath(`composer-sketch-rest-${theme}.png`) });

    await sketch.click();
    await expect(page.getByTestId("editor-sketch")).toHaveAttribute("data-on", "");
    await expect(sketch).toHaveAttribute("aria-checked", "true");
    await expect(select).toHaveAttribute("aria-checked", "false");
    await expect(composer).not.toHaveAttribute("data-open", "");
    const ink = await page.evaluate(() => {
      const probe = document.createElement("div");
      probe.style.background = "var(--ink)";
      document.querySelector(".ed-compwrap")!.appendChild(probe);
      const c = getComputedStyle(probe).backgroundColor;
      probe.remove();
      return c;
    });
    expect(await sketch.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(ink);
    await page.screenshot({ path: info.outputPath(`composer-sketch-on-${theme}.png`) });

    await select.click();
    await expect(page.getByTestId("editor-sketch")).not.toHaveAttribute("data-on", "");
    await expect(select).toHaveAttribute("aria-checked", "true");

    // The key stays useSketchKeys': P on the canvas turns Sketch on and the button follows; Esc ends it.
    await page.keyboard.press("p");
    await expect(sketch).toHaveAttribute("aria-checked", "true");
    await page.keyboard.press("Escape");
    await expect(sketch).toHaveAttribute("aria-checked", "false");
  }
});

test("CM-6: a sketch mark reads '1 mark', goes with the prompt as a context line and leaves the canvas", async ({ page }, info) => {
  test.setTimeout(120_000);
  await withRouter(page);
  await open(page);
  // The screen is the target.
  await page.keyboard.press("ControlOrMeta+p");
  await page.keyboard.type("Invoices");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("composer-target")).toHaveText("Invoices");

  await page.getByTestId("composer-tool-sketch").click();
  await drawRing(page);
  await expect(page.getByTestId("editor-sketch-mark")).toHaveCount(1);
  await expect(page.getByTestId("editor-sketch-mark")).toHaveAttribute("data-kind", "ring");
  await expect(page.getByTestId("composer-marks")).toHaveText("1 mark");
  await page.getByTestId("composer-tool-select").click();

  await page.keyboard.press("ControlOrMeta+k");
  await expect(page.getByTestId("composer-input")).toBeFocused();
  await expect(page.getByTestId("composer-marks")).toHaveText("1 mark");
  await page.keyboard.type("Make this louder");
  await page.screenshot({ path: info.outputPath("composer-marks-chip.png") });
  await page.getByTestId("composer").screenshot({ path: info.outputPath("composer-marks-chip-close.png") });
  await page.emulateMedia({ colorScheme: "dark" });
  await page.getByTestId("composer").screenshot({ path: info.outputPath("composer-marks-chip-close-dark.png") });
  await page.emulateMedia({ colorScheme: "light" });
  const edit = page.waitForRequest((r) => r.url().endsWith("/api/edit") && r.method() === "POST");
  await page.keyboard.press("Enter");
  const body = (await edit).postDataJSON() as { prompt: string };
  expect(body.prompt).toMatch(/^Make this louder\n\nScreen: Invoices \(\/invoices\)\nSketch: a ring( on .+ \(.+\))?$/);
  // The run took the mark: the chip and the mark are gone.
  await expect(page.getByTestId("composer-marks")).toHaveCount(0);
  await expect(page.getByTestId("editor-sketch-mark")).toHaveCount(0);
  await expect(page.getByTestId("runs-pill")).toHaveText(/1 landed/, { timeout: 60_000 });
});
