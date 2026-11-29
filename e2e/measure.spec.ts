// Playwright project `measure` (derived from this file, see e2e/projects.mjs): measure and redlines (#280): select the header, Alt-hover the table → token-labelled distance; grid overlay
//
// E2E for measure and redlines (#280) on the demo app: select the page header, hold Alt and hover
// the invoice table, and see the distance between them labelled with a spacing token; hover a table
// cell's padding for its token; turn on the layout grid overlay.
//
// Runs against a throwaway copy of examples/ledgerly (see edit-loop.spec.ts for why it lives under examples/).
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, startInspa, menuClick } from "./helpers";

let tmp = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  tmp = makeDemoCopy(".e2e-measure-");
  const started = await startInspa(tmp);
  inspa = started.child;
  inspaUrl = new URL("/?view=editor", started.url).toString(); // canvas home is "/" (#327)
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (tmp) await removeDir(tmp);
  expect(tmp && existsSync(tmp), `temp dir ${tmp} should be removed`).toBeFalsy();
});

test("select the page header, Alt-hover the table → redline with a token name; grid overlay", async ({ page }) => {
  test.setTimeout(90_000);
  await page.goto(inspaUrl);
  const app = page.frameLocator('iframe[title="Your app"]');
  const header = app.locator("header.page-header");
  await expect(header).toBeVisible({ timeout: 30_000 });
  const frameBox = (await page.locator('iframe[title="Your app"]').boundingBox())!;

  // Select the header itself: click the empty middle of it (between the title and the actions).
  await expect(async () => {
    const hb = (await header.boundingBox())!;
    await page.mouse.click(hb.x + hb.width / 2, hb.y + hb.height - 4);
    await expect(page.getByTestId("selection-chip")).toContainText("<PageHeader>", { timeout: 1000 });
  }).toPass({ timeout: 15_000 });

  // The element bar has no room above the header (it keeps clear of the selection chip, #85), so it sits
  // below it, over the table's header row, and would take the hover. The bar steps aside while the composer
  // has focus (ElementBar), and the selection stays (Esc would clear it).
  await expect(page.getByTestId("element-bar")).toBeVisible();
  await page.getByLabel("Describe the change").focus();
  await expect(page.getByTestId("element-bar")).toHaveCount(0);
  await expect(page.getByTestId("selection-chip")).toContainText("<PageHeader>");

  // The first header cell sits in the card under the header: header margin (--space-5) + the card's 1px border.
  const th = app.locator(".invoice-table th").first();
  const { gap } = await header.evaluate((h) => {
    const cell = document.querySelector(".invoice-table th")!;
    return { gap: Math.round((cell.getBoundingClientRect().top - h.getBoundingClientRect().bottom) * 100) / 100 };
  });
  const label = app.locator('[data-inspa-overlay="redline-label"]').filter({ visible: true });

  await page.keyboard.down("Alt");
  try {
    // Into the cell's text, away from its padding: a pure distance. Re-read the cell's box and
    // re-hover until exactly one label shows: on a loaded CI machine the layout can still shift
    // after the first read, landing the pointer in the padding (4 padding labels instead of 1).
    await expect(async () => {
      const b = (await th.boundingBox())!;
      await page.mouse.move(b.x + b.width / 2 + 1, b.y + b.height / 2, { steps: 3 });
      await expect(label).toHaveCount(1, { timeout: 2000 });
    }).toPass({ timeout: 20_000 });
    await expect(label).toHaveText(new RegExp(`^${gap}px · (--space-\\d+|off-scale \\(nearest: --space-\\d+\\))$`));
    await expect(label).toContainText("--space-5"); // 25px: off-scale, nearest --space-5 (the header's margin)
    // The canvas kit's .k-measure (#63): --measure pink even off-scale (orange is the Note colour), 16 px, white mono.
    await expect(label).toHaveClass("k-measure");
    await expect(label).toHaveCSS("background-color", "rgb(226, 54, 111)");
    await expect(label).toHaveCSS("color", "rgb(255, 255, 255)");
    await expect(label).toHaveCSS("height", "16px");
    await expect(app.locator('[data-inspa-overlay="redline"]').filter({ visible: true })).toHaveCount(1);

    // Token hover: the cell's left padding is --space-5 (24px).
    const tb = (await th.boundingBox())!;
    await page.mouse.move(tb.x + 6, tb.y + tb.height / 2, { steps: 2 });
    await expect(label.filter({ hasText: "padding-left" })).toHaveText("padding-left · 24px · --space-5");
    // The padding it measures is tinted with the kit's .k-pad (--measure-soft).
    await expect(app.locator('[data-inspa-overlay="spacing-region"]')).toHaveCSS("background-color", "rgba(226, 54, 111, 0.14)");
  } finally {
    await page.keyboard.up("Alt");
  }
  await page.mouse.move(frameBox.x + 5, frameBox.y + 5);
  await expect(label).toHaveCount(0);

  // Grid overlay: the canvas toolbar toggle, remembered across a reload of the UI in this session.
  const grid = app.locator('[data-inspa-overlay="grid"]');
  await expect(grid).toBeHidden();
  await menuClick(page.getByTestId("grid-toggle"));
  await expect(grid).toBeVisible();
  await expect(grid).toHaveAttribute("data-columns", "12");
  await expect(grid).toHaveAttribute("data-baseline", "8");
  await page.reload();
  await expect(page.getByTestId("grid-toggle")).toHaveAttribute("aria-pressed", "true");
  await expect(page.frameLocator('iframe[title="Your app"]').locator('[data-inspa-overlay="grid"]')).toBeVisible({ timeout: 30_000 });
});
