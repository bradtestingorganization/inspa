// Playwright project `editor-frame-sizes` (derived from this file, see e2e/projects.mjs): the frame chips in the new
// editor (#560, master doc › E04 Frames, anatomy callouts 2, 3 and 4) on examples/ledgerly, behind ?editor=2. One spec
// file for the three chips, so they stay one project (a kit change's e2e plan, e2e/affected.test.mjs, must fit in 3 shards).
// FR-5 the size chip and FR-6 the theme chip:
//   1. the size chip reads the breakpoint and width; its menu lists Ledgerly's breakpoints (GET /api/app/viewports)
//      then Phone, Tablet, Desktop and Custom; picking one resizes only that frame, and it survives a reload;
//   2. Custom takes a typed width; ⌥-pick adds a sibling frame at that size beside it, saved;
//   3. Escape closes a chip's menu and focus goes back to the chip;
//   4. the theme chip is there for Ledgerly (it has a dark mode); Dark turns the app in that frame dark, in pixels,
//      while inspa's own chrome and the neighbour frame stay as they were; it survives a reload;
//   5. an app without a dark mode (the viewports answer says so) has no theme chip.
// FR-3 the state chip and menu:
//   1. the chip reads the state showing and how many states there are ("Data 5": live data, Ledgerly's declared Empty
//      and Error, then the held Loading and Request error);
//   2. the menu lists them From fixtures, the current one marked, then Pin / Spread (disabled until FR-10 / FR-7);
//   3. picking Empty changes only that frame (it renders "No invoices yet"; the neighbour is unchanged), is saved, and
//      survives a reload;
//   4. → then ← cycle the selected frame's states;
//   5. Escape closes the menu and focus goes back to the chip.
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Frame, type Page } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

test.describe("FR-5, FR-6: the size and theme chips", () => {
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
    app = makeDemoCopy(".e2e-editor-frame-sizes-");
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
  const sizeChip = (page: Page, id: string) => frame(page, id).getByTestId("editor-frame-size");
  const themeChip = (page: Page, id: string) => frame(page, id).getByTestId("editor-frame-theme");
  const sizeMenu = (page: Page) => page.getByTestId("editor-frame-size-menu");
  const themeMenu = (page: Page) => page.getByTestId("editor-frame-theme-menu");
  const saved = () =>
    JSON.parse(readFileSync(join(app, ".inspa", "workspace.json"), "utf8")) as {
      screens: Array<{ id: string; w: number; theme?: string; route: string }>;
    };

  async function open(page: Page, frames = 2) {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(new URL("/?editor=2", baseUrl).toString());
    await expect(page.getByTestId("editor-frame")).toHaveCount(frames, {
      timeout: 30_000,
    });
  }

  async function appFrame(page: Page, id: string): Promise<Frame> {
    const el = frame(page, id).locator("iframe.ed-app");
    await expect(el).toHaveAttribute("data-loaded", "", { timeout: 30_000 });
    const f = await (await el.elementHandle())!.contentFrame();
    expect(f).toBeTruthy();
    return f!;
  }

  /** The mean luminance (0–255) of a PNG, decoded in a blank page. */
  async function luma(page: Page, png: Buffer): Promise<number> {
    const p = await page.context().newPage();
    try {
      return await p.evaluate(async (b64) => {
        const img = new Image();
        img.src = `data:image/png;base64,${b64}`;
        await img.decode();
        const c = document.createElement("canvas");
        c.width = img.width;
        c.height = img.height;
        const ctx = c.getContext("2d")!;
        ctx.drawImage(img, 0, 0);
        const d = ctx.getImageData(0, 0, c.width, c.height).data;
        let sum = 0;
        for (let i = 0; i < d.length; i += 4) sum += 0.2126 * d[i]! + 0.7152 * d[i + 1]! + 0.0722 * d[i + 2]!;
        return sum / (d.length / 4);
      }, png.toString("base64"));
    } finally {
      await p.close();
    }
  }

  /** Tailwind's default breakpoints, as `app.viewports` reports them for a Tailwind app (#453). */
  const TAILWIND = [
    { name: "sm", width: 640, source: "tailwind-theme", file: "src/index.css" },
    { name: "md", width: 768, source: "tailwind-theme", file: "src/index.css" },
    {
      name: "lg",
      width: 1024,
      source: "tailwind-theme",
      file: "src/index.css",
    },
    {
      name: "xl",
      width: 1280,
      source: "tailwind-theme",
      file: "src/index.css",
    },
  ];

  test("FR-5: the size menu lists the app's breakpoints then the devices; a pick resizes that frame and is saved", async ({ page, request }) => {
    // Ledgerly itself has no breakpoints (plain CSS, no @media widths): its menu is the devices and Custom.
    const real = (await (await request.get(new URL("/api/app/viewports", baseUrl).toString())).json()) as { breakpoints: unknown[] };
    expect(real.breakpoints).toEqual([]);
    await open(page);
    await expect(sizeChip(page, "s1")).toContainText("1280");
    await sizeChip(page, "s1").click();
    const rows = async () => (await sizeMenu(page).locator('[role="menuitemradio"] > span:first-of-type').allTextContents()).map((x) => x.trim());
    expect(await rows()).toEqual(["Phone", "Tablet", "Desktop", "Custom"]);
    await page.keyboard.press("Escape");

    // A Tailwind app's breakpoints (that answer, on Ledgerly's own viewports reply) come first.
    await page.route("**/api/app/viewports", async (route) => {
      const res = await route.fetch();
      const body = (await res.json()) as Record<string, unknown>;
      await route.fulfill({
        response: res,
        json: { ...body, breakpoints: TAILWIND },
      });
    });
    const v = { breakpoints: TAILWIND };
    await open(page);
    await expect(sizeChip(page, "s1")).toContainText("xl · 1280");
    await sizeChip(page, "s1").click();
    await expect(sizeMenu(page)).toBeVisible();
    expect(await rows()).toEqual(["sm", "md", "lg", "xl", "Phone", "Tablet", "Desktop", "Custom"]);
    await expect(sizeMenu(page).locator('[aria-checked="true"]')).toHaveAttribute("data-item", "bp:xl");

    const first = [...v.breakpoints].sort((a, b) => a.width - b.width)[0]!;
    await sizeMenu(page).locator('[role="menuitemradio"]').first().click();
    await expect(sizeMenu(page)).toHaveCount(0);
    await expect(sizeChip(page, "s1")).toBeFocused();
    const label = first.name ? `${first.name} · ${first.width}` : String(first.width);
    await expect(sizeChip(page, "s1")).toContainText(label);
    await expect.poll(() => saved().screens.find((s) => s.id === "s1")?.w).toBe(first.width);
    expect(saved().screens.find((s) => s.id === "s2")?.w, "the neighbour keeps its size").toBe(1280);

    await open(page);
    await expect(sizeChip(page, "s1")).toContainText(label);
    const box = await frame(page, "s1")
      .locator("iframe.ed-app")
      .evaluate((el) => (el as HTMLIFrameElement).offsetWidth);
    expect(box).toBe(first.width);

    // Presets read as their device name.
    await sizeChip(page, "s1").click();
    await sizeMenu(page).locator('[data-item="preset:Tablet"]').click();
    await expect(sizeChip(page, "s1")).toContainText("Tablet");
    await expect.poll(() => saved().screens.find((s) => s.id === "s1")?.w).toBe(834);
  });

  test("FR-5: Custom takes a typed width; ⌥-pick adds a sibling frame at that size; Esc closes back to the chip", async ({ page }) => {
    await open(page);
    await sizeChip(page, "s2").click();
    await page.keyboard.press("Escape");
    await expect(sizeMenu(page)).toHaveCount(0);
    await expect(sizeChip(page, "s2")).toBeFocused();

    await sizeChip(page, "s2").click();
    await sizeMenu(page).locator('[data-item="custom"]').click();
    const input = page.getByTestId("editor-frame-size-custom");
    await input.fill("1100");
    await input.press("Enter");
    await expect(sizeChip(page, "s2")).toContainText("1100");
    await expect.poll(() => saved().screens.find((s) => s.id === "s2")?.w).toBe(1100);

    const before = saved().screens.length;
    await sizeChip(page, "s2").click();
    await sizeMenu(page)
      .locator('[data-item="preset:Phone"]')
      .click({ modifiers: ["Alt"] });
    await expect(page.getByTestId("editor-frame")).toHaveCount(before + 1);
    await expect.poll(() => saved().screens.length).toBe(before + 1);
    const added = saved().screens.find((s) => s.w === 390)!;
    expect(added.route).toBe("/invoices");
    expect(saved().screens.find((s) => s.id === "s2")?.w, "⌥-pick leaves the frame itself as it was").toBe(1100);
    await expect(frame(page, added.id)).toHaveCount(1);
  });

  test("FR-6: Dark turns that frame's app dark while inspa's chrome and the neighbour stay; it survives a reload", async ({ page }) => {
    await open(page, saved().screens.length);
    await expect(themeChip(page, "s1")).toBeVisible();
    await expect(themeChip(page, "s1")).toHaveAttribute("aria-label", "Theme: System");
    const f1 = await appFrame(page, "s1");
    const f2 = await appFrame(page, "s2");
    const body = frame(page, "s1").locator("iframe.ed-app");
    const lightLuma = await luma(page, await body.screenshot());
    const chromeBg = await page
      .locator("[data-editor]")
      .first()
      .evaluate((el) => getComputedStyle(el).backgroundColor);
    const headerBg = await frame(page, "s1")
      .getByTestId("editor-frame-header")
      .evaluate((el) => getComputedStyle(el).color);

    await themeChip(page, "s1").click();
    await expect(themeMenu(page).locator('[role="menuitemradio"]')).toHaveText(["Light", "Dark", "System"]);
    await themeMenu(page).locator('[data-item="dark"]').click();
    await expect(themeChip(page, "s1")).toHaveAttribute("aria-label", "Theme: Dark");
    await expect.poll(() => f1.evaluate(() => document.documentElement.getAttribute("data-theme"))).toBe("dark");
    await expect.poll(async () => luma(page, await body.screenshot())).toBeLessThan(lightLuma - 60);
    expect(await f2.evaluate(() => document.documentElement.getAttribute("data-theme")), "the neighbour stays light").not.toBe("dark");
    expect(
      await page
        .locator("[data-editor]")
        .first()
        .evaluate((el) => getComputedStyle(el).backgroundColor),
      "inspa's chrome is unchanged",
    ).toBe(chromeBg);
    expect(
      await frame(page, "s1")
        .getByTestId("editor-frame-header")
        .evaluate((el) => getComputedStyle(el).color),
    ).toBe(headerBg);
    await expect.poll(() => saved().screens.find((s) => s.id === "s1")?.theme).toBe("dark");

    await open(page, saved().screens.length);
    await expect(themeChip(page, "s1")).toHaveAttribute("aria-label", "Theme: Dark");
    const again = await appFrame(page, "s1");
    await expect.poll(() => again.evaluate(() => document.documentElement.getAttribute("data-theme"))).toBe("dark");

    await themeChip(page, "s1").click();
    await themeMenu(page).locator('[data-item="system"]').click();
    await expect.poll(() => again.evaluate(() => document.documentElement.getAttribute("data-theme"))).not.toBe("dark");
    await expect.poll(() => "theme" in (saved().screens.find((s) => s.id === "s1") ?? {})).toBe(false);
  });

  test("FR-6: an app with no dark mode has no theme chip", async ({ page }) => {
    // Stands in for a second fixture app: the same viewports answer with no dark mode.
    await page.route("**/api/app/viewports", async (route) => {
      const res = await route.fetch();
      const body = (await res.json()) as Record<string, unknown>;
      await route.fulfill({
        response: res,
        json: { ...body, darkMode: { has: false } },
      });
    });
    await open(page, saved().screens.length);
    await expect(sizeChip(page, "s1")).toBeVisible();
    await expect(page.getByTestId("editor-frame-theme")).toHaveCount(0);
  });
});

test.describe("FR-3: the state chip", () => {
  const WORKSPACE = {
    schemaVersion: 2,
    screens: [
      {
        id: "s1",
        route: "/invoices",
        label: "Invoices",
        viewport: "desktop",
        x: 0,
        y: 0,
        w: 1280,
        h: 800,
      },
      {
        id: "s2",
        route: "/invoices",
        label: "Invoices copy",
        viewport: "desktop",
        x: 1440,
        y: 0,
        w: 1280,
        h: 800,
      },
    ],
  };

  // Polish evidence: INSPA_E2E_VIDEO=1 records each test.
  if (process.env.INSPA_E2E_VIDEO) test.use({ video: { mode: "on", size: { width: 1440, height: 900 } } });

  let app = "";
  let inspa: ChildProcess | undefined;
  let baseUrl = "";

  test.beforeAll(async () => {
    test.setTimeout(120_000);
    app = makeDemoCopy(".e2e-editor-frame-states-");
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
  const chip = (page: Page, id: string) => frame(page, id).getByTestId("editor-frame-state");
  const menu = (page: Page) => page.getByTestId("editor-frame-state-menu");
  const saved = () =>
    JSON.parse(readFileSync(join(app, ".inspa", "workspace.json"), "utf8")) as {
      screens: Array<{ id: string; dataState?: string }>;
    };

  async function open(page: Page) {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(new URL("/?editor=2", baseUrl).toString());
    await expect(page.getByTestId("editor-frame")).toHaveCount(2, {
      timeout: 30_000,
    });
  }

  async function appFrame(page: Page, id: string): Promise<Frame> {
    const el = frame(page, id).locator("iframe.ed-app");
    await expect(el).toHaveAttribute("data-loaded", "", { timeout: 30_000 });
    const f = await (await el.elementHandle())!.contentFrame();
    expect(f).toBeTruthy();
    return f!;
  }

  test("the state chip lists the app's fixture states and switches one frame only", async ({ page }) => {
    test.setTimeout(120_000);
    await open(page);
    // Ledgerly declares ?state=empty|error once a frame says inspa:ready: Data, Empty, Error, Loading, Request error.
    await expect(chip(page, "s1")).toHaveText(/^Data\s*5$/, {
      timeout: 30_000,
    });
    await expect(chip(page, "s1").locator(".c")).toHaveText("5");

    await chip(page, "s1").click();
    const m = menu(page);
    await expect(m).toBeVisible();
    await expect(m.locator('[data-group="fixtures"] .v-gh')).toHaveText("From fixtures");
    await expect(m.locator('[role="menuitemradio"]')).toHaveText([/Data/, /Empty/, /Error/, /Loading/, /Request error/]);
    await expect(m.locator('[role="menuitemradio"][aria-checked="true"]')).toHaveText(/Data/);
    // No thumbnails from the engine yet (#440): each row shows the loading fill, never a made-up picture.
    await expect(m.locator(".v-tn--loading")).toHaveCount(5);
    await expect(m.locator('[data-item="pin"]')).toHaveAttribute("aria-disabled", "true");
    await expect(m.locator('[data-item="spread"]')).toHaveAttribute("aria-disabled", "true");
    await page.screenshot({ path: test.info().outputPath("state-menu.png") });

    // Escape closes it and focus goes back to the chip.
    await page.keyboard.press("Escape");
    await expect(m).toHaveCount(0);
    await expect(chip(page, "s1")).toBeFocused();

    // Pick Empty: only s1 changes.
    await chip(page, "s1").click();
    await menu(page).locator('[data-item="empty"]').click();
    await expect(chip(page, "s1")).toHaveText(/^Empty\s*5$/);
    await expect(chip(page, "s2")).toHaveText(/^Data\s*5$/);
    await expect(frame(page, "s1").locator("iframe.ed-app")).toHaveAttribute("src", /[?&]state=empty/);
    await expect((await appFrame(page, "s1")).getByText("No invoices yet")).toBeVisible({ timeout: 30_000 });
    await expect((await appFrame(page, "s2")).getByText("No invoices yet")).toHaveCount(0);
    await expect.poll(() => saved().screens.find((s) => s.id === "s1")?.dataState).toBe("empty");
    expect(saved().screens.find((s) => s.id === "s2")?.dataState).toBeUndefined();

    // It survives a reload.
    await open(page);
    await expect(chip(page, "s1")).toHaveText(/^Empty\s*5$/, {
      timeout: 30_000,
    });
    await expect((await appFrame(page, "s1")).getByText("No invoices yet")).toBeVisible({ timeout: 30_000 });
  });

  test("→ and ← cycle the selected frame's states", async ({ page }) => {
    test.setTimeout(120_000);
    await open(page);
    await expect(chip(page, "s2")).toHaveText(/^Data\s*5$/, {
      timeout: 30_000,
    });
    const h = await frame(page, "s2").getByTestId("editor-frame-header").boundingBox();
    await page.mouse.click(h!.x + 20, h!.y + 11);
    await expect(frame(page, "s2")).toHaveAttribute("data-selected", "");
    await page.keyboard.press("ArrowRight");
    await expect(chip(page, "s2")).toHaveText(/^Empty\s*5$/);
    await page.keyboard.press("ArrowRight");
    await expect(chip(page, "s2")).toHaveText(/^Error\s*5$/);
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("ArrowLeft");
    await expect(chip(page, "s2")).toHaveText(/^Data\s*5$/);
    // ← from the first wraps round to the last.
    await page.keyboard.press("ArrowLeft");
    await expect(chip(page, "s2")).toHaveText(/^Request error\s*5$/);
    await page.keyboard.press("ArrowRight");
    await expect(chip(page, "s2")).toHaveText(/^Data\s*5$/);
    await expect.poll(() => saved().screens.find((s) => s.id === "s2")?.dataState).toBeUndefined();
  });

  test("FR-4: two sheets and +N sit behind the frame; clicking a sheet brings that state forward", async ({ page }) => {
    test.setTimeout(120_000);
    await open(page);
    // s2 shows Data (the cycle test leaves it there); s1 is whatever an earlier test in this worker left, and must not change.
    await expect(chip(page, "s2")).toHaveText(/^Data\s*5$/, { timeout: 30_000 });
    await expect(chip(page, "s1")).toHaveText(/\s*5$/, { timeout: 30_000 });
    const neighbour = (await chip(page, "s1").textContent())!;
    const sheets = (id: string) => frame(page, id).getByTestId("editor-frame-sheet");
    // Deepest first in the DOM, so the nearer sheet covers the farther one: Data's next two are Empty, then Error.
    await expect(sheets("s2")).toHaveCount(2);
    await expect
      .poll(() => sheets("s2").evaluateAll((els) => els.map((e) => [e.getAttribute("data-state"), e.getAttribute("data-depth")])))
      .toEqual([
        ["error", "2"],
        ["empty", "1"],
      ]);
    await expect(frame(page, "s2").getByTestId("editor-frame-stackn")).toHaveText("+2");
    await expect(sheets("s1")).toHaveCount(2);
    // The sheets come before the frame's body, which covers them; each sits 6 px further right and down.
    const geo = await frame(page, "s2").evaluate((fr) => {
      const body = fr.querySelector(":scope > .ed-frame")!;
      const b = body.getBoundingClientRect();
      return Array.from(fr.querySelectorAll(":scope > .ed-sheet"), (s) => {
        const r = s.getBoundingClientRect();
        return { before: !!(s.compareDocumentPosition(body) & Node.DOCUMENT_POSITION_FOLLOWING), dx: r.x - b.x, dy: r.y - b.y };
      });
    });
    expect(geo.map((g) => g.before)).toEqual([true, true]);
    expect(geo[0]!.dx).toBeCloseTo(12, 0);
    expect(geo[0]!.dy).toBeCloseTo(12, 0);
    expect(geo[1]!.dx).toBeCloseTo(6, 0);
    await page.screenshot({ path: test.info().outputPath("state-stack.png") });

    // Click the far sheet's visible edge: Error comes forward on s2 only, sliding in, and Data tucks in at the back.
    const far = await sheets("s2").first().boundingBox();
    await page.mouse.click(far!.x + far!.width - 3, far!.y + far!.height / 2);
    await expect(chip(page, "s2")).toHaveText(/^Error\s*5$/);
    await expect(chip(page, "s1")).toHaveText(neighbour);
    await expect(frame(page, "s2").locator("iframe.ed-app")).toHaveAttribute("src", /[?&]state=error/);
    await expect.poll(() => sheets("s2").evaluateAll((els) => els.map((e) => e.getAttribute("data-state")))).toEqual(["request-error", "loading"]);
    await expect(frame(page, "s2").getByTestId("editor-frame-stackn")).toHaveText("+2");
    await expect.poll(() => saved().screens.find((s) => s.id === "s2")?.dataState).toBe("error");

    // The slide: none with reduced motion (the e2e default), and a 140 ms animation on the frame's body without it.
    const slides = () =>
      frame(page, "s2").evaluate((fr) => {
        (fr.querySelector(":scope > .ed-sheet[data-depth='1']") as HTMLButtonElement).click();
        return (fr.querySelector(":scope > .ed-frame") as HTMLElement).getAnimations().map((a) => (a.effect as KeyframeEffect).getTiming().duration);
      });
    expect(await slides()).toEqual([]);
    await expect(chip(page, "s2")).toHaveText(/^Loading\s*5$/);
    await page.emulateMedia({ reducedMotion: "no-preference" });
    expect(await slides()).toEqual([140]);
    await expect(chip(page, "s2")).toHaveText(/^Request error\s*5$/);
  });
});
