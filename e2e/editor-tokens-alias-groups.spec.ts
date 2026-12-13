// Playwright project `editor-tokens-alias-groups` (derived from this file, see e2e/projects.mjs): TK-2 part 3 (#1534,
// master doc › PM-Specs-TK), on the tokens-cssvars and tokens-tailwind4 fixtures with the fake agent. A token that is
// only an alias (--color-accent: var(--color-brand-600); --button-bg: var(--color-accent) on cssvars) is listed under
// Colour in the Design system sheet, with its light swatch and a dark swatch read through the dark values (#91a7ff,
// brand-600's dark value), also when the list is filtered by a search that leaves the alias's target out; and
// --font-display is listed under Type.
import type { ChildProcess } from "node:child_process";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { killTree, makeDemoCopy, product, removeDir, seedWorkspace, startInspa } from "./helpers";

const FIXTURES = [
  { name: "tokens-cssvars", aliases: ["accent", "button-bg"] },
  { name: "tokens-tailwind4", aliases: ["accent"] },
];
const WORKSPACE = {
  schemaVersion: 2,
  screens: [{ id: "s2", route: "/settings", label: "Settings", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 }],
  sections: [],
  flows: [],
};
const LIGHT = "rgb(47, 74, 192)";
const DARK = "rgb(145, 167, 255)";

async function openSheet(page: Page, width = 1440) {
  await page.setViewportSize({ width, height: 900 });
  await page.addInitScript(() => {
    try {
      localStorage.setItem("inspa.editor.welcomed", "1");
    } catch {
      // Storage blocked: the toast just shows.
    }
  });
  await expect(page.getByTestId("editor-frame")).toHaveCount(1, { timeout: 30_000 });
  await page.getByTestId("editor-mark").click();
  await page.getByTestId("editor-menu-system").click();
  const sheet = page.getByTestId("system-sheet");
  await expect(sheet).toBeVisible();
  return sheet;
}

const rowOf = (sheet: Locator, label: string) =>
  sheet.getByTestId("system-token").filter({ has: sheet.page().locator(".ed-sys-name", { hasText: new RegExp(`^${label}$`) }) });

for (const f of FIXTURES) {
  test.describe(f.name, () => {
    let app = "";
    let inspa: ChildProcess | undefined;
    let baseUrl = "";

    test.beforeAll(async () => {
      test.setTimeout(120_000);
      app = makeDemoCopy(`.e2e-tokens-alias-${f.name}-`, join(product, "e2e", "fixtures", f.name));
      seedWorkspace(app, WORKSPACE);
      const started = await startInspa(app);
      inspa = started.child;
      baseUrl = started.url;
    });

    test.afterAll(async () => {
      if (inspa) await killTree(inspa);
      if (app) await removeDir(app);
    });

    test(`${f.name}: alias-only colour tokens list under Colour with light and dark swatches`, async ({ page }, info) => {
      test.setTimeout(120_000);
      await page.goto(baseUrl);
      const sheet = await openSheet(page);
      const colour = sheet.getByRole("region", { name: "Colour" });
      const other = sheet.getByRole("region", { name: "Other" });
      await expect(rowOf(colour, "brand-600")).toHaveCount(1, { timeout: 20_000 });
      for (const label of f.aliases) {
        const row = rowOf(colour, label);
        await expect(row, `${label} is under Colour`).toHaveCount(1);
        await expect(rowOf(other, label), `${label} is not under Other`).toHaveCount(0);
        const sw = row.locator(".ed-sys-pair .ed-sys-sw");
        await expect(sw).toHaveCount(2);
        await expect(sw.nth(0)).toHaveCSS("background-color", LIGHT);
        await expect(sw.nth(1)).toHaveCSS("background-color", DARK);
      }
      // Type is its own group (the checklist's colour, type, space, radius, shadow).
      await expect(rowOf(sheet.getByRole("region", { name: "Type" }), "font-display")).toHaveCount(1);
      await expect(other).toHaveCount(0);
      await page.screenshot({ path: info.outputPath(`${f.name}-groups.png`) });

      // A search that leaves brand-600 out still reads accent through it.
      await sheet.getByLabel("Find a token").fill("accent");
      await expect(rowOf(sheet.getByRole("region", { name: "Colour" }), "accent")).toHaveCount(1);
      await expect(sheet.getByRole("region", { name: "Other" })).toHaveCount(0);
    });

    if (f.name !== "tokens-cssvars") return;

    test(`${f.name}: polish shots, light and dark at 1280 and 1024`, async ({ page }, info) => {
      test.setTimeout(120_000);
      for (const scheme of ["light", "dark"] as const) {
        for (const width of [1280, 1024]) {
          await page.emulateMedia({ colorScheme: scheme });
          await page.goto(baseUrl);
          const sheet = await openSheet(page, width);
          await expect(rowOf(sheet, "accent")).toHaveCount(1, { timeout: 20_000 });
          await rowOf(sheet, "accent").click();
          await expect(sheet.getByRole("region", { name: "Colour" })).toBeVisible();
          await page.screenshot({ path: info.outputPath(`alias-groups-${scheme}-${width}.png`) });
        }
      }
    });
  });
}
