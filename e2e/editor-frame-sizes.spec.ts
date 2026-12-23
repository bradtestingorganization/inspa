// Playwright project `editor-frame-sizes` (derived from this file, see e2e/projects.mjs): the size and theme chips
// (#560 FR-5, FR-6; master doc › E04 Frames, anatomy callouts 3 and 4) on examples/ledgerly, behind ?editor=2,
// INSPA_AGENT=fake:
//   1. the size chip lists the app's breakpoints (from /api/app/viewports), then Phone, Tablet, Desktop and Custom;
//      picking the smallest named breakpoint (sm) resizes the frame, is saved, and survives a reload;
//   2. ⌥-pick adds a sibling frame at that size; Custom takes a typed width;
//   3. the theme chip shows for Ledgerly; Dark turns the app dark in pixels inside that frame only, while inspa's own
//      chrome stays the same (SY-4), and it survives a reload; System takes it away again;
//   4. in a copy of Ledgerly with its dark theme removed from its CSS, there is no theme chip.
//   5. FR-7: Spread sizes (size menu) shows one frame per breakpoint and Spread themes (theme menu) Light and Dark, 80 px
//      apart under one bracket; the neighbour moves aside, Collapse brings it back, and the layout file never changes.
// ⇧S spreading states is covered in editor-frames.spec.ts.
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { designDir, git, killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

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

type Stop = { name?: string; width: number };
type Viewports = {
  breakpoints: Stop[];
  presets: Stop[];
  darkMode: { has: boolean };
};

const frame = (page: Page, id: string) => page.locator(`[data-frame="${id}"]`);
const sizeChip = (page: Page, id: string) => frame(page, id).getByTestId("editor-frame-size");
/** V3-02 T-CV-07: a frame's header chips are hidden at rest and show on hover; hover its header lane. */
const showChips = (page: Page, id: string) =>
  frame(page, id)
    .getByTestId("editor-frame-header")
    .hover({ position: { x: 4, y: 12 } });
const menuRows = (page: Page, testId: string) =>
  page
    .getByTestId(testId)
    .locator('[role="menuitemradio"]')
    .evaluateAll((els) =>
      els.map((el) => ({
        id: el.getAttribute("data-item"),
        on: el.getAttribute("aria-checked") === "true",
      })),
    );

async function open(page: Page, baseUrl: string) {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto(new URL("/?editor=2", baseUrl).toString());
  await expect(frame(page, "s1")).toBeVisible({ timeout: 30_000 });
  await expect(frame(page, "s2")).toBeVisible({ timeout: 30_000 });
  await page.keyboard.press("Shift+!");
  // With Move, a picked page has a checkbox in the place of its chips.
  await page.keyboard.press("e");
  await expect(page.getByTestId("editor-canvas")).not.toHaveAttribute("data-flying", "");
  // The chips read the frame facts (hostFrames.ts): wait until the app's viewports are in. Dashboard's chip: an earlier
  // test may have left Invoices at 640 px and added a frame, so at the fit's zoom Dashboard's header may be compact
  // (AU-4: the state chip and ⋯ only); its state chip shows in every mode.
  await showChips(page, "s1");
  await expect(frame(page, "s1").getByTestId("editor-frame-state")).toBeVisible({ timeout: 30_000 });
}

const viewports = (page: Page) => page.evaluate(async () => (await (await fetch("/api/app/viewports")).json()) as Viewports);

test.describe("Ledgerly (has breakpoints and a dark theme)", () => {
  let app = "";
  let inspa: ChildProcess | undefined;
  let baseUrl = "";

  test.beforeAll(async () => {
    test.setTimeout(120_000);
    app = makeDemoCopy(".e2e-editor-frame-sizes-");
    // Ledgerly declares no breakpoints (no Tailwind, no width media queries). Give this copy Tailwind's sm, md and lg
    // as `--breakpoint-*` tokens, which /api/app/viewports reads as named breakpoints (`css-token`).
    const tokens = join(app, "src", "tokens.css");
    writeFileSync(tokens, `${readFileSync(tokens, "utf8")}\n:root {\n  --breakpoint-sm: 640px;\n  --breakpoint-md: 768px;\n  --breakpoint-lg: 1024px;\n}\n`);
    git(app, "commit", "-q", "-am", "breakpoints", "--no-gpg-sign");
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

  const saved = () =>
    JSON.parse(readFileSync(join(designDir(app), ".inspa", "workspace.json"), "utf8")) as {
      screens: Array<{ id: string; x: number; w: number; h: number; theme?: string }>;
    };
  const savedScreen = (id: string) => saved().screens.find((s) => s.id === id)!;
  /** Zooms to frame `id`, so a narrow frame's header is wide enough for every chip (AU-4: under 440 px they collapse). */
  const zoomOn = async (page: Page, id: string) => {
    await frame(page, id).getByTestId("editor-frame-header").locator("b").click();
    await page.keyboard.press("Shift+@");
    await expect(page.getByTestId("editor-canvas")).not.toHaveAttribute("data-flying", "");
  };

  test("the size chip lists the breakpoints then the devices; picking sm resizes the frame and survives a reload", async ({ page }) => {
    test.setTimeout(90_000);
    await open(page, baseUrl);
    const v = await viewports(page);
    const bps = [...v.breakpoints].sort((a, b) => a.width - b.width);
    expect(bps.map((b) => `${b.name}:${b.width}`)).toEqual(["sm:640", "md:768", "lg:1024"]);
    // AU-4 (#1193): the chip reads the device and the width, "Desktop · 1280"; the menu keeps the breakpoint names.
    await expect(sizeChip(page, "s2")).toHaveAttribute("aria-label", "Size: Desktop · 1280");
    await expect(sizeChip(page, "s2").locator(".ed-sz")).toHaveText("· 1280");

    await zoomOn(page, "s2");
    await showChips(page, "s2");
    await sizeChip(page, "s2").click();
    const rows = await menuRows(page, "editor-frame-size-menu");
    expect(rows.map((r) => r.id)).toEqual([...bps.map((b) => `bp:${b.name ?? b.width}`), "preset:Phone", "preset:Tablet", "preset:Desktop", "custom"]);
    // A desktop frame keeps its own size, so 1280 is Desktop.
    expect(rows.filter((r) => r.on).map((r) => r.id)).toEqual(["preset:Desktop"]);
    await expect(page.getByTestId("editor-frame-size-menu").locator(".v-gh")).toHaveText(["Breakpoints", "Devices"]);

    const sm = bps[0]!;
    await page
      .getByTestId("editor-frame-size-menu")
      .locator(`[data-item="bp:${sm.name ?? sm.width}"]`)
      .click();
    await expect(page.getByTestId("editor-frame-size-menu")).toHaveCount(0);
    await expect(sizeChip(page, "s2")).toBeFocused();
    // The chip names the device for the width (AU-4): 640 is a Tablet width.
    const label = `Tablet · ${sm.width}`;
    await expect(sizeChip(page, "s2")).toHaveAttribute("aria-label", `Size: ${label}`);
    await expect(sizeChip(page, "s2").locator(".ed-sz")).toHaveText(`· ${sm.width}`);
    await expect.poll(() => frame(page, "s2").evaluate((el) => el.style.width)).toBe(`${sm.width}px`);
    await expect.poll(() => savedScreen("s2").w).toBe(sm.width);
    // The app inside lays out at that width.
    await expect
      .poll(
        () =>
          frame(page, "s2")
            .frameLocator("iframe")
            .locator("html")
            .evaluate(() => window.innerWidth),
        { timeout: 30_000 },
      )
      .toBe(sm.width);
    // Only s2 changed.
    expect(savedScreen("s1").w).toBe(1280);

    await page.reload();
    await open(page, baseUrl);
    await zoomOn(page, "s2");
    await expect(sizeChip(page, "s2")).toHaveAttribute("aria-label", `Size: ${label}`);
    await expect(sizeChip(page, "s2").locator(".ed-sz")).toHaveText(`· ${sm.width}`);
    expect(await frame(page, "s2").evaluate((el) => el.style.width)).toBe(`${sm.width}px`);
    await showChips(page, "s2");
    await sizeChip(page, "s2").click();
    expect((await menuRows(page, "editor-frame-size-menu")).find((r) => r.on)?.id).toBe(`bp:${sm.name ?? sm.width}`);
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("editor-frame-size-menu")).toHaveCount(0);
    await expect(sizeChip(page, "s2")).toBeFocused();
  });

  test("⌥-pick adds a sibling frame at that size; Custom takes a typed width", async ({ page }) => {
    await open(page, baseUrl);
    const before = await page.getByTestId("editor-frame").count();
    const screens = saved().screens.length;

    await showChips(page, "s1");
    await sizeChip(page, "s1").click();
    await page
      .getByTestId("editor-frame-size-menu")
      .locator('[data-item="preset:Tablet"]')
      .click({ modifiers: ["Alt"] });
    await expect(page.getByTestId("editor-frame")).toHaveCount(before + 1, {
      timeout: 15_000,
    });
    await expect.poll(() => saved().screens.length).toBe(screens + 1);
    const added = saved().screens.find((s) => !["s1", "s2"].includes(s.id) && s.w === 834);
    expect(added, "a sibling at Tablet's 834 px").toBeTruthy();
    // At this zoom an 834 px frame's header is compact (AU-4), so its size is read from the frame (sizes.test.ts has
    // the chip's words, "Tablet · 834").
    await expect.poll(() => frame(page, added!.id).evaluate((el) => el.style.width)).toBe("834px");
    // s1 itself kept its size.
    expect(savedScreen("s1").w).toBe(1280);

    await showChips(page, "s1");
    await sizeChip(page, "s1").click();
    await page.getByTestId("editor-frame-size-menu").locator('[data-item="custom"]').click();
    const field = page.getByTestId("editor-frame-size-custom");
    await expect(field).toBeFocused();
    await field.fill("12");
    await expect(field).toHaveAttribute("aria-invalid", "true");
    await field.fill("1000");
    await field.press("Enter");
    await expect.poll(() => savedScreen("s1").w).toBe(1000);
    await expect.poll(() => frame(page, "s1").evaluate((el) => el.style.width)).toBe("1000px");
  });

  test("Spread sizes shows one frame per breakpoint beside the frame; Collapse folds them back; the layout never changes (FR-7)", async ({ page }) => {
    test.setTimeout(180_000);
    const layout = () => readFileSync(join(designDir(app), ".inspa", "workspace.json"), "utf8");
    const fileBefore = layout();
    const status = git(app, "status", "--porcelain", "--untracked-files=all");
    await open(page, baseUrl);
    const bps = (await viewports(page)).breakpoints.map((b) => b.width).sort((a, b) => a - b);
    const s2Before = savedScreen("s2");
    const s2Left = () => frame(page, "s2").evaluate((n) => Number.parseFloat(n.style.left));
    expect(await s2Left()).toBe(s2Before.x);

    // Near enough for the size chip: an earlier test widened the canvas.
    await frame(page, "s1").getByTestId("editor-frame-header").locator("b").click();
    await page.keyboard.press("Shift+@");
    await expect(page.getByTestId("editor-canvas")).not.toHaveAttribute("data-flying", "");
    await showChips(page, "s1");
    await sizeChip(page, "s1").click();
    const spreadSizes = page.getByTestId("editor-frame-size-menu").locator('[data-item="spread-sizes"]');
    await expect(spreadSizes).toHaveAttribute("role", "menuitem");
    await expect(spreadSizes).toContainText("Spread sizes");
    if (process.env.INSPA_SHOTS) await page.screenshot({ path: join(process.env.INSPA_SHOTS, "spread-sizes-menu.png") });
    await spreadSizes.click();
    const sizes = page.locator('[data-frame^="s1~size-"]');
    await expect(sizes).toHaveCount(bps.length, { timeout: 15_000 });
    // One frame per breakpoint, each at its own width.
    expect(await sizes.evaluateAll((els) => els.map((el) => [(el as HTMLElement).dataset.frame, (el as HTMLElement).style.width]))).toEqual(
      bps.map((w) => [`s1~size-${w}`, `${w}px`]),
    );
    const bracket = page.getByTestId("editor-spread");
    await expect(bracket).toHaveAttribute("data-spread", "s1");
    await expect(bracket.locator(".t")).toHaveText(`Spread · Dashboard · ${bps.length} sizes`);
    // 80 px apart, in canvas px, and the neighbour in the way moved aside.
    const lefts = await sizes.evaluateAll((els) =>
      els.map((el) => [Number.parseFloat((el as HTMLElement).style.left), Number.parseFloat((el as HTMLElement).style.width)]),
    );
    for (let i = 1; i < lefts.length; i++) expect(lefts[i]![0]! - (lefts[i - 1]![0]! + lefts[i - 1]![1]!)).toBe(80);
    await expect.poll(s2Left).toBeGreaterThan(s2Before.x);
    expect(layout()).toBe(fileBefore);

    // It is this person's view: it survives a reload; Collapse folds every spread frame back and the neighbour returns.
    await page.reload();
    // (Not `open`: at the whole row's fit the neighbour's header chips are too small to show.)
    await expect(frame(page, "s1")).toBeVisible({ timeout: 30_000 });
    await expect(sizes).toHaveCount(bps.length, { timeout: 30_000 });
    // The camera is back where it was too, close to the frame, and Collapse is at the far end of the row.
    await page.keyboard.press("Shift+!");
    await expect(page.getByTestId("editor-canvas")).not.toHaveAttribute("data-flying", "");
    await bracket.getByTestId("editor-spread-collapse").click();
    await expect(page.locator('[data-frame^="s1~"]')).toHaveCount(0);
    await expect.poll(s2Left).toBe(s2Before.x);
    expect(layout()).toBe(fileBefore);
    expect(git(app, "status", "--porcelain", "--untracked-files=all")).toBe(status);
  });
  test("Spread states × sizes asks first over 12 frames, then lays each state at each width in a grid; Collapse folds it; the layout never changes (FR-7)", async ({
    page,
  }) => {
    test.setTimeout(180_000);
    const layout = () => readFileSync(join(designDir(app), ".inspa", "workspace.json"), "utf8");
    const fileBefore = layout();
    const status = git(app, "status", "--porcelain", "--untracked-files=all");
    await open(page, baseUrl);
    const bps = (await viewports(page)).breakpoints.map((b) => b.width).sort((a, b) => a - b);

    // Invoices has four data states besides Data; at Ledgerly's three breakpoints that makes 4 + 3 + 12 = 19 frames
    // (the states row, the size row and the grid), over 12, so it asks first.
    await showChips(page, "s2");
    await sizeChip(page, "s2").click();
    const menu = page.getByTestId("editor-frame-size-menu");
    const grid = menu.locator('[data-item="spread-grid"]');
    await expect(grid).toContainText("Spread states × sizes");
    const n = Number(await grid.locator(".r").textContent());
    expect(n).toBe(4 + bps.length + 4 * bps.length);
    expect(n).toBeGreaterThan(12);
    await grid.click();
    await expect(grid).toContainText(`Make ${n} frames?`);
    await expect(menu).toBeVisible();
    await expect(page.locator('[data-frame^="s2~"]')).toHaveCount(0);
    if (process.env.INSPA_SHOTS) await page.screenshot({ path: join(process.env.INSPA_SHOTS, "spread-grid-confirm.png") });
    await grid.click();
    await expect(menu).toHaveCount(0);

    // One row per state under the size row: each cell in its width's column, rows the same distance apart.
    const cells = page.locator('[data-frame^="s2~state-"][data-frame*="~size-"]');
    await expect(cells).toHaveCount(4 * bps.length, { timeout: 15_000 });
    await expect(page.locator('[data-frame^="s2~size-"]')).toHaveCount(bps.length);
    const boxes = await page.locator('[data-frame^="s2~"][data-frame*="size-"]').evaluateAll((els) =>
      els.map((el) => {
        const h = el as HTMLElement;
        const w = h.dataset.frame!.split("~size-")[1]!;
        return { w, x: Number.parseFloat(h.style.left), y: Number.parseFloat(h.style.top), width: Number.parseFloat(h.style.width) };
      }),
    );
    for (const w of bps) {
      const col = boxes.filter((b) => b.w === String(w));
      expect(col).toHaveLength(5);
      expect(new Set(col.map((b) => b.x)).size).toBe(1);
      expect(col.every((b) => b.width === w)).toBe(true);
    }
    const ys = [...new Set(boxes.map((b) => b.y))].sort((a, b) => a - b);
    expect(ys).toHaveLength(5);
    for (let i = 2; i < ys.length; i++) expect(ys[i]! - ys[i - 1]!).toBe(ys[1]! - ys[0]!);
    // Fit everything (⇧1): the bracket spans the grid's top row.
    await page.keyboard.press("Escape");
    await page.keyboard.press("Shift+!");
    // With Move, a picked page has a checkbox in the place of its chips.
    await page.keyboard.press("e");
    await expect(page.getByTestId("editor-canvas")).not.toHaveAttribute("data-flying", "");
    await expect(page.getByTestId("editor-spread").locator(".t")).toContainText(`${bps.length} sizes`);
    if (process.env.INSPA_SHOTS) {
      await page.waitForTimeout(600);
      await page.screenshot({ path: join(process.env.INSPA_SHOTS, "spread-grid.png") });
    }
    expect(layout()).toBe(fileBefore);

    // Collapse folds the whole grid back; the file and the working tree never changed.
    await page.getByTestId("editor-spread").getByTestId("editor-spread-collapse").click();
    await expect(page.locator('[data-frame^="s2~"]')).toHaveCount(0);
    expect(layout()).toBe(fileBefore);
    expect(git(app, "status", "--porcelain", "--untracked-files=all")).toBe(status);
  });
});

test.describe("an app without a dark mode", () => {
  let app = "";
  let inspa: ChildProcess | undefined;
  let baseUrl = "";

  test.beforeAll(async () => {
    test.setTimeout(120_000);
    app = makeDemoCopy(".e2e-editor-frame-sizes-nodark-");
    // Ledgerly's only dark theme is the `:root[data-theme="dark"]` block in tokens.css: take it out.
    const tokens = join(app, "src", "tokens.css");
    const css = readFileSync(tokens, "utf8");
    const stripped = css.replace(/:root\[data-theme="dark"\]\s*\{[^}]*\}/g, "");
    expect(stripped).not.toBe(css);
    writeFileSync(tokens, stripped);
    git(app, "commit", "-q", "-am", "no dark theme", "--no-gpg-sign");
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

  test("there is no theme chip; the size chip is still there", async ({ page }) => {
    await open(page, baseUrl);
    expect((await viewports(page)).darkMode.has).toBe(false);
    await showChips(page, "s1");
    await expect(sizeChip(page, "s1")).toBeVisible();
    await showChips(page, "s2");
    await expect(sizeChip(page, "s2")).toBeVisible();
    await expect(page.getByTestId("editor-frame-theme")).toHaveCount(0);
  });
});
