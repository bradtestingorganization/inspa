// Playwright project `editor-frame-sizes` (derived from this file, see e2e/projects.mjs): the size and theme chips
// (#560 FR-5, FR-6; master doc › E04 Frames, anatomy callouts 3 and 4) on examples/ledgerly, behind ?editor=2,
// INSPA_AGENT=fake:
//   1. the size chip lists the app's breakpoints (from /api/app/viewports), then Phone, Tablet, Desktop and Custom;
//      picking the smallest named breakpoint (sm) resizes the frame, is saved, and survives a reload;
//   2. ⌥-pick adds a sibling frame at that size; Custom takes a typed width;
//   3. the theme chip shows for Ledgerly; Dark turns the app dark in pixels inside that frame only, while inspa's own
//      chrome stays the same (SY-4), and it survives a reload; System takes it away again;
//   4. in a copy of Ledgerly with its dark theme removed from its CSS, there is no theme chip.
// Not here (FR-7 Spread is its own part of #560): ⇧S spreading states or sizes, covered in editor-frames.spec.ts.
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import {
  git,
  killTree,
  makeDemoCopy,
  removeDir,
  seedWorkspace,
  startInspa,
} from "./helpers";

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
const sizeChip = (page: Page, id: string) =>
  frame(page, id).getByTestId("editor-frame-size");
const themeChip = (page: Page, id: string) =>
  frame(page, id).getByTestId("editor-frame-theme");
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
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL("/?editor=2", baseUrl).toString());
  await expect(frame(page, "s1")).toBeVisible({ timeout: 30_000 });
  await expect(frame(page, "s2")).toBeVisible({ timeout: 30_000 });
  await page.keyboard.press("Shift+!");
  await expect(page.getByTestId("editor-canvas")).not.toHaveAttribute(
    "data-flying",
    "",
  );
  // The chips read the frame facts (hostFrames.ts): wait until the app's viewports are in.
  await expect(sizeChip(page, "s2")).toBeVisible({ timeout: 30_000 });
}

const viewports = (page: Page) =>
  page.evaluate(
    async () => (await (await fetch("/api/app/viewports")).json()) as Viewports,
  );

/** Mean luma (0–255) of a PNG, decoded in a blank page. */
async function luma(scratch: Page, png: Buffer): Promise<number> {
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
    let sum = 0;
    for (let i = 0; i < d.length; i += 4)
      sum += 0.2126 * d[i]! + 0.7152 * d[i + 1]! + 0.0722 * d[i + 2]!;
    return sum / (d.length / 4);
  }, png.toString("base64"));
}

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
    writeFileSync(
      tokens,
      `${readFileSync(tokens, "utf8")}\n:root {\n  --breakpoint-sm: 640px;\n  --breakpoint-md: 768px;\n  --breakpoint-lg: 1024px;\n}\n`,
    );
    git(app, "commit", "-q", "-am", "breakpoints", "--no-gpg-sign");
    seedWorkspace(app, WORKSPACE);
    const started = await startInspa(app);
    inspa = started.child;
    baseUrl = started.url;
  });

  test.afterAll(async () => {
    if (inspa) await killTree(inspa);
    if (app) await removeDir(app);
    expect(
      app && existsSync(app),
      `demo copy ${app} should be removed`,
    ).toBeFalsy();
  });

  const saved = () =>
    JSON.parse(readFileSync(join(app, ".inspa", "workspace.json"), "utf8")) as {
      screens: Array<{ id: string; w: number; h: number; theme?: string }>;
    };
  const savedScreen = (id: string) => saved().screens.find((s) => s.id === id)!;

  test("the size chip lists the breakpoints then the devices; picking sm resizes the frame and survives a reload", async ({
    page,
  }) => {
    await open(page, baseUrl);
    const v = await viewports(page);
    const bps = [...v.breakpoints].sort((a, b) => a.width - b.width);
    expect(bps.map((b) => `${b.name}:${b.width}`)).toEqual([
      "sm:640",
      "md:768",
      "lg:1024",
    ]);
    await expect(sizeChip(page, "s2")).toHaveText("lg · 1280");

    await sizeChip(page, "s2").click();
    const rows = await menuRows(page, "editor-frame-size-menu");
    expect(rows.map((r) => r.id)).toEqual([
      ...bps.map((b) => `bp:${b.name ?? b.width}`),
      "preset:Phone",
      "preset:Tablet",
      "preset:Desktop",
      "custom",
    ]);
    // 1280 is no row, so Custom is the one marked.
    expect(rows.filter((r) => r.on).map((r) => r.id)).toEqual(["custom"]);
    await expect(
      page.getByTestId("editor-frame-size-menu").locator(".v-gh"),
    ).toHaveText(["Breakpoints", "Devices"]);

    const sm = bps[0]!;
    await page
      .getByTestId("editor-frame-size-menu")
      .locator(`[data-item="bp:${sm.name ?? sm.width}"]`)
      .click();
    await expect(page.getByTestId("editor-frame-size-menu")).toHaveCount(0);
    await expect(sizeChip(page, "s2")).toBeFocused();
    const label = sm.name ? `${sm.name} · ${sm.width}` : String(sm.width);
    await expect(sizeChip(page, "s2")).toHaveText(label);
    await expect
      .poll(() => frame(page, "s2").evaluate((el) => el.style.width))
      .toBe(`${sm.width}px`);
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
    await expect(sizeChip(page, "s2")).toHaveText(label);
    expect(await frame(page, "s2").evaluate((el) => el.style.width)).toBe(
      `${sm.width}px`,
    );
    await sizeChip(page, "s2").click();
    expect(
      (await menuRows(page, "editor-frame-size-menu")).find((r) => r.on)?.id,
    ).toBe(`bp:${sm.name ?? sm.width}`);
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("editor-frame-size-menu")).toHaveCount(0);
    await expect(sizeChip(page, "s2")).toBeFocused();
  });

  test("⌥-pick adds a sibling frame at that size; Custom takes a typed width", async ({
    page,
  }) => {
    await open(page, baseUrl);
    const before = await page.getByTestId("editor-frame").count();
    const screens = saved().screens.length;

    await sizeChip(page, "s1").click();
    await page
      .getByTestId("editor-frame-size-menu")
      .locator('[data-item="preset:Tablet"]')
      .click({ modifiers: ["Alt"] });
    await expect(page.getByTestId("editor-frame")).toHaveCount(before + 1, {
      timeout: 15_000,
    });
    await expect.poll(() => saved().screens.length).toBe(screens + 1);
    const added = saved().screens.find(
      (s) => !["s1", "s2"].includes(s.id) && s.w === 834,
    );
    expect(added, "a sibling at Tablet's 834 px").toBeTruthy();
    await expect(sizeChip(page, added!.id)).toHaveText("Tablet");
    // s1 itself kept its size.
    expect(savedScreen("s1").w).toBe(1280);

    await sizeChip(page, "s1").click();
    await page
      .getByTestId("editor-frame-size-menu")
      .locator('[data-item="custom"]')
      .click();
    const field = page.getByTestId("editor-frame-size-custom");
    await expect(field).toBeFocused();
    await field.fill("12");
    await expect(field).toHaveAttribute("aria-invalid", "true");
    await field.fill("1000");
    await field.press("Enter");
    await expect.poll(() => savedScreen("s1").w).toBe(1000);
    await expect
      .poll(() => frame(page, "s1").evaluate((el) => el.style.width))
      .toBe("1000px");
  });

  test("the theme chip: Dark turns only that frame's app dark, inspa's chrome stays; it survives a reload; System undoes it", async ({
    page,
    context,
  }) => {
    const scratch = await context.newPage();
    const status = git(app, "status", "--porcelain", "--untracked-files=all");
    await open(page, baseUrl);
    expect((await viewports(page)).darkMode.has).toBe(true);
    await expect(themeChip(page, "s1")).toHaveAttribute(
      "data-theme-value",
      "system",
    );
    await expect(themeChip(page, "s1")).toHaveText(/System/);
    const app1 = frame(page, "s1").locator("iframe");
    const app2 = frame(page, "s2").locator("iframe");
    await expect(
      frame(page, "s1").frameLocator("iframe").locator("body"),
    ).toBeVisible({ timeout: 30_000 });
    await expect(
      frame(page, "s2").frameLocator("iframe").locator("body"),
    ).toBeVisible({ timeout: 30_000 });
    const light1 = await luma(scratch, await app1.screenshot());
    const light2 = await luma(scratch, await app2.screenshot());
    // inspa's own chrome: the editor's theme and the canvas behind the frames.
    const chrome = () =>
      page.evaluate(() => ({
        theme: document.documentElement.getAttribute("data-theme"),
        scheme: document.documentElement.style.colorScheme,
        canvas: getComputedStyle(
          document.querySelector('[data-testid="editor-canvas"]')!,
        ).backgroundColor,
      }));
    const chrome0 = await chrome();

    await themeChip(page, "s1").click();
    expect(
      (await menuRows(page, "editor-frame-theme-menu")).map((r) => r.id),
    ).toEqual(["light", "dark", "system"]);
    await page
      .getByTestId("editor-frame-theme-menu")
      .locator('[data-item="dark"]')
      .click();
    await expect(themeChip(page, "s1")).toHaveAttribute(
      "data-theme-value",
      "dark",
    );
    await expect(themeChip(page, "s1")).toBeFocused();
    // In pixels: Dashboard is much darker; Invoices, the neighbour, is not.
    await expect
      .poll(async () => luma(scratch, await app1.screenshot()), {
        timeout: 15_000,
      })
      .toBeLessThan(light1 - 60);
    expect(
      Math.abs((await luma(scratch, await app2.screenshot())) - light2),
    ).toBeLessThan(10);
    expect(await chrome()).toEqual(chrome0);
    await expect.poll(() => savedScreen("s1").theme).toBe("dark");

    await page.reload();
    await open(page, baseUrl);
    await expect(themeChip(page, "s1")).toHaveAttribute(
      "data-theme-value",
      "dark",
    );
    await expect
      .poll(async () => luma(scratch, await app1.screenshot()), {
        timeout: 30_000,
      })
      .toBeLessThan(light1 - 60);
    expect(await chrome()).toEqual(chrome0);

    await themeChip(page, "s1").click();
    await page
      .getByTestId("editor-frame-theme-menu")
      .locator('[data-item="system"]')
      .click();
    await expect(themeChip(page, "s1")).toHaveAttribute(
      "data-theme-value",
      "system",
    );
    await expect
      .poll(async () => luma(scratch, await app1.screenshot()), {
        timeout: 15_000,
      })
      .toBeGreaterThan(light1 - 10);
    await expect.poll(() => savedScreen("s1").theme).toBeUndefined();
    // A frame's theme is a canvas layout fact (.inspa, ignored): the user's repo is untouched.
    expect(git(app, "status", "--porcelain", "--untracked-files=all")).toBe(
      status,
    );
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
    expect(
      app && existsSync(app),
      `demo copy ${app} should be removed`,
    ).toBeFalsy();
  });

  test("there is no theme chip; the size chip is still there", async ({
    page,
  }) => {
    await open(page, baseUrl);
    expect((await viewports(page)).darkMode.has).toBe(false);
    await expect(sizeChip(page, "s1")).toBeVisible();
    await expect(sizeChip(page, "s2")).toBeVisible();
    await expect(page.getByTestId("editor-frame-theme")).toHaveCount(0);
  });
});
