// Playwright project `visual-compare` (derived from this file, see e2e/projects.mjs): Before and after on every change (#1369): an edit → two thumbnails of the element on its row in Changes → hold \ peeks at the before shot over the frame → Visual compare opens on the element → on the canvas home the changed screen has a Changed chip and hold \ shows its before shot → after a reload the shots are still there → Drop deletes them; starts `inspa` itself with the screenshot browser
//
// E2E for #1369, with the fake agent and the real screenshot browser. The fake agent waits a few
// seconds before it edits (INSPA_FAKE_DELAY_MS), as a real agent does, so the before shot is on
// disk before the file changes.
// - Select the Export button, prompt, Apply → the change's row shows a Before and an After
//   thumbnail with no click: the element with 16px of the page around it. The before one shows the
//   button as it was, the after one with the fake agent's background.
// - Hold \: the before screen shot lies exactly over the app frame (same box, same width, a pixel
//   of the shot on the same pixel of the app), tagged "Before", cropped to the selected button with
//   the rest dimmed. Nothing else changes. Release: the live app again.
// - A click on a thumbnail opens Visual compare on the element, with one switch to the screen, and
//   says what both were shot in. The command palette has "Peek before".
// - Reload: the thumbnails are read from `.inspa/` again. Drop the change: its shots are deleted.
import { type ChildProcess } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { APP_FRAME, expectInApp, killTree, makeDemoCopy, menuClick, openChangeDetails, openPanel, removeDir, selectInApp, startInspa } from "./helpers";

let app = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";
/** The canvas home (#1369, step 5): the same server, without `?view=editor`. */
let homeUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-visual-compare-");
  const started = await startInspa(app, { INSPA_FAKE_DELAY_MS: "5000" }, { screenshots: true });
  inspa = started.child;
  inspaUrl = new URL("/?view=editor", started.url).toString();
  homeUrl = started.url;
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

/** The colour of one pixel of an image the page shows (the shots come from the Inspa server, the page's own origin). */
function pixel(img: Locator, x: number, y: number): Promise<[number, number, number]> {
  return img.evaluate(
    async (el, at) => {
      const i = el as HTMLImageElement;
      await i.decode();
      const c = document.createElement("canvas");
      c.width = i.naturalWidth;
      c.height = i.naturalHeight;
      const g = c.getContext("2d")!;
      g.drawImage(i, 0, 0);
      const d = g.getImageData(at.x, at.y, 1, 1).data;
      return [d[0]!, d[1]!, d[2]!] as [number, number, number];
    },
    { x: Math.round(x), y: Math.round(y) },
  );
}

const size = (img: Locator) =>
  img.evaluate(async (el) => {
    const i = el as HTMLImageElement;
    await i.decode();
    return { width: i.naturalWidth, height: i.naturalHeight };
  });

/** What `GET /api/setup` says about the screenshot browser. */
const browserState = (page: Page) =>
  page.evaluate(async () => ((await (await fetch("/api/setup")).json()) as { browser?: { state?: string } }).browser?.state);

const shotFiles = () => {
  const sessions = join(app, ".inspa", "sessions");
  if (!existsSync(sessions)) return [];
  return readdirSync(sessions, { withFileTypes: true })
    .filter((d) => d.isDirectory() && existsSync(join(sessions, d.name, "shots")))
    .flatMap((d) => readdirSync(join(sessions, d.name, "shots")))
    .sort();
};

test("an edit shows before and after thumbnails on its change; hold \\ peeks at the before shot; Drop deletes the shots", async ({ page }) => {
  test.setTimeout(300_000);
  const frame = page.frameLocator(APP_FRAME);
  const exportBtn = frame.getByRole("button", { name: "Export" }).first();
  const newBtn = frame.getByRole("button", { name: "New invoice" }).first();
  const chip = page.getByTestId("selection-chip");
  const WHITE: [number, number, number] = [255, 255, 255];
  const near = (a: [number, number, number], b: [number, number, number], by = 12) => a.every((v, i) => Math.abs(v - b[i]!) <= by);

  await page.goto(inspaUrl);
  await expectInApp(page, () => expect(exportBtn).toBeVisible({ timeout: 30_000 }));
  // Nothing was launched or downloaded at startup (#1451): the first edit's before shot resolves the browser.
  expect(await browserState(page)).toBe("unknown");
  const box = (await exportBtn.boundingBox())!;
  const frameBox = (await page.locator(APP_FRAME).boundingBox())!;
  // The button's box inside the frame's own viewport.
  const inFrame = { x: box.x - frameBox.x, y: box.y - frameBox.y, width: box.width, height: box.height };
  const frameSize = await page.locator(APP_FRAME).evaluate((el) => ({ width: el.clientWidth, height: el.clientHeight }));

  await test.step("an edit lands: its row shows the element before and after, with no click", async () => {
    await selectInApp(page, exportBtn, "InvoicesPage.tsx");
    await page.getByLabel("Describe the change").fill("make it stand out");
    await page.getByRole("button", { name: "Apply", exact: true }).click();
    await expect(page.getByRole("status").first()).toHaveAttribute("data-state", "done", { timeout: 60_000 });
    await expect(exportBtn).toHaveAttribute("data-inspa-edit", "a", { timeout: 30_000 });
    await openPanel(page, "history");
    await openChangeDetails(page, 1); // Ink v8: before and after are behind the change's Details
    const row = page.getByTestId("history-step-1");
    const before = row.getByTestId("change-shot-before-1").locator("img");
    const after = row.getByTestId("change-shot-after-1").locator("img");
    await expect(before).toBeVisible({ timeout: 30_000 });
    // The after slot is a skeleton until its shot is on disk, then the picture.
    await expect(after).toBeVisible({ timeout: 60_000 });
    await expect(row.getByTestId("change-shot-pending-1")).toHaveCount(0);
    expect(await browserState(page)).toBe("ready");

    // Both are the button with 16px of the page around its box.
    for (const img of [before, after]) {
      const s = await size(img);
      expect(Math.abs(s.width - (Math.round(box.width) + 32)), `width ${s.width} for a ${box.width}px button`).toBeLessThanOrEqual(1);
      expect(Math.abs(s.height - (Math.round(box.height) + 32)), `height ${s.height} for a ${box.height}px button`).toBeLessThanOrEqual(1);
    }
    // Just inside the button's left padding, at mid-height: white before, the fake agent's yellow after.
    const at = { x: 16 + 6, y: 16 + box.height / 2 };
    expect(near(await pixel(before, at.x, at.y), WHITE), "the before shot shows the button as it was").toBe(true);
    const yellow = await pixel(after, at.x, at.y);
    expect(near(yellow, WHITE), `the after shot shows the change (got ${yellow.join(",")})`).toBe(false);
    expect(yellow[2]).toBeLessThan(200);
    // The context around the box is the page, not the button.
    expect(near(await pixel(after, 4, 4), yellow)).toBe(false);
  });

  await test.step("hold \\: the before shot lies exactly over the app, cropped to the selection; release returns", async () => {
    await expect(chip).toContainText("InvoicesPage.tsx");
    const stepsBefore = await page.getByTestId("history-panel").locator(".ip-history-step").count();
    await page.getByTestId("canvas-scroll").focus();
    await page.keyboard.down("\\");
    const layer = page.getByTestId("peek-layer");
    await expect(layer).toBeVisible();
    await expect(page.getByTestId("peek-tag")).toHaveText("Before");
    const img = page.getByTestId("peek-img");

    // Same box as the frame, and the shot is as wide as the frame's viewport: one pixel of it per pixel of the app.
    const layerBox = (await layer.boundingBox())!;
    for (const k of ["x", "y", "width", "height"] as const) expect(Math.abs(layerBox[k] - frameBox[k]), `layer ${k}`).toBeLessThanOrEqual(1);
    expect((await size(img)).width).toBe(frameSize.width);
    const imgBox = (await img.boundingBox())!;
    expect(Math.abs(imgBox.x - frameBox.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(imgBox.y - frameBox.y)).toBeLessThanOrEqual(1);

    // A pixel of the shot sits on the same pixel of the live app: the primary button (not edited) is blue from its
    // left edge on, in the shot exactly where the app has it, and the page beside it is not.
    const live = (await newBtn.boundingBox())!;
    const lx = live.x - frameBox.x;
    const ly = live.y - frameBox.y + live.height / 2;
    const blue = await newBtn.evaluate((el) => (getComputedStyle(el).backgroundColor.match(/\d+/g) ?? []).slice(0, 3).map(Number) as [number, number, number]);
    expect(near(await pixel(img, Math.ceil(lx) + 1, ly), blue), "1px inside the button's left edge").toBe(true);
    expect(near(await pixel(img, Math.floor(lx) - 2, ly), blue), "beside the button").toBe(false);
    // And it is the before: the Export button is still white in it.
    expect(near(await pixel(img, inFrame.x + 6, inFrame.y + inFrame.height / 2), WHITE)).toBe(true);

    // With the button selected the peek is cropped to its box, and the rest of the screen is dimmed.
    await expect(layer).toHaveAttribute("data-cropped", "");
    const clip = await page.getByTestId("peek-clip").evaluate((el) => (el as HTMLElement).style.clipPath);
    const [top, right, bottom, left] = (clip.match(/-?\d+(\.\d+)?px/g) ?? []).map(parseFloat);
    expect(Math.abs(top! - inFrame.y), clip).toBeLessThanOrEqual(1);
    expect(Math.abs(left! - inFrame.x), clip).toBeLessThanOrEqual(1);
    expect(Math.abs(right! - (inFrame.x + inFrame.width)), clip).toBeLessThanOrEqual(1);
    expect(Math.abs(bottom! - (inFrame.y + inFrame.height)), clip).toBeLessThanOrEqual(1);

    await page.keyboard.up("\\");
    await expect(layer).toHaveCount(0);
    // Nothing else changed: the selection, the steps, the live app.
    await expect(chip).toContainText("InvoicesPage.tsx");
    expect(await page.getByTestId("history-panel").locator(".ip-history-step").count()).toBe(stepsBefore);
    await expect(exportBtn).toHaveAttribute("data-inspa-edit", "a");
  });

  await test.step("B held with focus inside the app peeks too", async () => {
    await exportBtn.focus();
    await page.keyboard.down("\\");
    await expect(page.getByTestId("peek-layer")).toBeVisible();
    await page.keyboard.up("\\");
    await expect(page.getByTestId("peek-layer")).toHaveCount(0);
  });

  await test.step("the palette has Peek before; a thumbnail opens Visual compare on the element", async () => {
    await page.getByTestId("canvas-scroll").focus();
    await page.keyboard.press("ControlOrMeta+k");
    const palette = page.getByTestId("command-palette");
    await expect(palette).toBeVisible();
    await page.keyboard.type("Peek before");
    await expect(palette.getByRole("option").first()).toContainText("Peek before");
    await page.keyboard.press("Escape");
    await expect(palette).toBeHidden();

    await page.getByTestId("change-shot-after-1").click();
    const compare = page.getByTestId("visual-compare");
    await expect(compare).toBeVisible();
    await expect(compare.getByRole("button", { name: "Element" })).toHaveAttribute("aria-pressed", "true");
    await expect(compare.getByAltText("Element after")).toBeVisible();
    await expect(page.getByTestId("compare-conditions")).toContainText(`${frameSize.width} × ${frameSize.height}`);
    await expect(page.getByTestId("compare-conditions")).toContainText("/invoices");
    await compare.getByRole("button", { name: "Screen" }).click();
    await expect(compare.getByAltText("Screen after")).toBeVisible();
    expect((await size(compare.getByAltText("Screen after"))).width).toBe(frameSize.width);
    await page.keyboard.press("Escape");
    await expect(compare).toHaveCount(0);
  });

  await test.step("on the canvas home the changed screen has a Changed chip, and hold \\ over it shows its before shot", async () => {
    await page.goto(homeUrl);
    await expect(page.getByTestId("canvas-home")).toBeVisible({ timeout: 30_000 });
    const changed = page.locator('[data-testid="canvas-screen"][data-route="/invoices"]');
    await expect(changed.getByTestId("canvas-changed-chip")).toHaveText("Changed", { timeout: 30_000 });
    // Only the page the change was made on.
    await expect(page.getByTestId("canvas-changed-chip")).toHaveCount(1);
    await expect(changed.getByTestId("canvas-changed-chip")).toHaveAttribute("title", /Hold \\/, { timeout: 30_000 });
    await changed.locator(".ip-screen-body").hover();
    await page.keyboard.down("\\");
    const peek = page.getByTestId("canvas-peek");
    await expect(peek).toBeVisible();
    await expect(peek).toContainText("Before");
    // The picture is the change's before screen shot, laid over the screen's body.
    await expect(peek.locator("img")).toHaveAttribute("src", /\/api\/session\/shots?\/|1-before-page|before/);
    await expect.poll(() => peek.locator("img").evaluate((el) => (el as HTMLImageElement).naturalWidth), { timeout: 15_000 }).toBeGreaterThan(0);
    const body = (await changed.locator(".ip-screen-body").boundingBox())!;
    const over = (await peek.boundingBox())!;
    expect(Math.abs(over.x - body.x)).toBeLessThan(2);
    expect(Math.abs(over.y - body.y)).toBeLessThan(2);
    expect(Math.abs(over.width - body.width)).toBeLessThan(2);
    await page.keyboard.up("\\");
    await expect(peek).toHaveCount(0);
    // B over a screen the session didn't change shows nothing.
    await page.locator('[data-testid="canvas-screen"]:not([data-route="/invoices"]) .ip-screen-body').first().hover();
    await page.keyboard.down("\\");
    await expect(peek).toHaveCount(0);
    await page.keyboard.up("\\");
    await page.goto(inspaUrl);
  });

  await test.step("after a reload the shots are read from .inspa/ again; Drop deletes them", async () => {
    expect(shotFiles()).toEqual(["1-after-element.png", "1-after-page.png", "1-before-element.png", "1-before-page.png", "1.json"]);
    await page.reload();
    await expectInApp(page, () => expect(exportBtn).toBeVisible({ timeout: 30_000 }));
    await openPanel(page, "history");
    await openChangeDetails(page, 1); // Ink v8: before and after are behind the change's Details
    await expect(page.getByTestId("change-shot-before-1").locator("img")).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId("change-shot-after-1").locator("img")).toBeVisible();

    await menuClick(page.getByRole("button", { name: "Drop step 1" }), "history-menu-1");
    await expect(page.getByTestId("history-note")).toContainText("Dropped step 1", { timeout: 30_000 });
    await expect(page.getByTestId("change-shots-1")).toHaveCount(0);
    await expect.poll(shotFiles, { timeout: 15_000 }).toEqual([]);
    // With no change left there is nothing to peek at.
    await page.getByTestId("canvas-scroll").focus();
    await page.keyboard.down("\\");
    await expect(page.getByTestId("peek-layer")).toHaveCount(0);
    await page.keyboard.up("\\");
  });
});
