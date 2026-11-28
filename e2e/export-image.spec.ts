// Playwright project `export-image` (derived from this file, see e2e/projects.mjs): Export as PNG (#471): select the invoice table → ⌘K Export selection as PNG → 2x → Download → the PNG is 2× the table wide; starts `inspa` itself
//
// E2E for Export as PNG (#471): select the invoice table on the canvas (Customer header, then
// Alt+↑ up to the <table>) → ⌘K "Export selection as PNG" → 2x → Download PNG → the downloaded
// file is `InvoiceTable-invoices@2x.png` and its PNG width is 2 × the table's width on the canvas.
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { expectInApp, killTree, makeDemoCopy, removeDir, selectInApp, startInspa } from "./helpers";

let tmp = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  tmp = makeDemoCopy(".e2e-export-image-");
  const started = await startInspa(tmp, {}, { screenshots: true });
  inspa = started.child;
  inspaUrl = new URL("/?view=editor", started.url).toString();
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (tmp) await removeDir(tmp);
  expect(tmp && existsSync(tmp), `temp dir ${tmp} should be removed`).toBeFalsy();
});

test("export the selected invoice table at 2x: the PNG is twice the table's width", async ({ page }) => {
  test.setTimeout(180_000);
  const app = page.frameLocator('iframe[title="Your app"]');
  const table = app.locator("table.invoice-table");
  const chip = page.getByTestId("selection-chip");

  await test.step("select the invoice table", async () => {
    await page.goto(inspaUrl);
    await expectInApp(page, () => expect(table).toBeVisible({ timeout: 30_000 }));
    await selectInApp(page, app.getByRole("columnheader", { name: "Customer" }), "InvoiceTable.tsx:14");
    // <th> (line 14) → <tr> (13) → <thead> (12) → <table> (11)
    for (const line of [13, 12, 11]) {
      await page.keyboard.press("Alt+ArrowUp");
      await expect(chip).toContainText(`InvoiceTable.tsx:${line}`, { timeout: 10_000 });
    }
  });

  const width = await table.evaluate((el) => el.getBoundingClientRect().width);
  expect(width).toBeGreaterThan(100);

  await test.step("⌘K Export selection as PNG → 2x → Download PNG", async () => {
    await page.keyboard.press("ControlOrMeta+k");
    const palette = page.getByTestId("command-palette");
    await expect(palette).toBeVisible();
    await page.keyboard.type("Export selection as PNG");
    await expect(palette.getByRole("option", { selected: true })).toContainText("Export selection as PNG");
    await page.keyboard.press("Enter");
    const panel = page.getByTestId("export-image");
    await expect(panel).toBeVisible();
    await expect(panel.getByTestId("export-target-selection")).toHaveAttribute("aria-pressed", "true");
    await panel.getByTestId("export-scale-2").click();
    await expect(panel.getByTestId("export-filename")).toHaveText(/@2x\.png$/);
    const downloading = page.waitForEvent("download", { timeout: 90_000 });
    await panel.getByTestId("export-download").click();
    const download = await downloading;
    expect(download.suggestedFilename()).toBe("InvoiceTable-invoices@2x.png");
    const file = await download.path();
    const png = readFileSync(file);
    expect(png.subarray(1, 4).toString("ascii")).toBe("PNG");
    const pngWidth = png.readUInt32BE(16);
    // Element screenshots round to whole device pixels.
    expect(Math.abs(pngWidth - 2 * width)).toBeLessThanOrEqual(2);
    await expect(panel.getByTestId("export-done")).toContainText("Downloaded");
  });
});
