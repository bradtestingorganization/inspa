// E2E for the colour contrast matrix (#506), no agent: ⌘K "Colour contrast matrix" on the invoices
// demo lists its colour tokens as a text × background grid; a known failing pair (--color-border on
// --color-surface, ~1.3:1) is marked failing, "Only failing pairs" hides passing ones, "Only pairs used
// on this page" appears once the overlay's audit data arrives, clicking a cell offers Where used, and
// switching to the dark theme recomputes the ratios from the dark token values.
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { expectInApp, killTree, makeDemoCopy, removeDir, startInspa } from "./helpers";

let tmp = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  tmp = makeDemoCopy(".e2e-contrast-matrix-");
  const started = await startInspa(tmp);
  inspa = started.child;
  inspaUrl = new URL("/?view=editor", started.url).toString();
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (tmp) await removeDir(tmp);
  expect(tmp && existsSync(tmp), `temp dir ${tmp} should be removed`).toBeFalsy();
});

test("⌘K Colour contrast matrix marks the failing border-on-surface pair; filters, Where used and theme work", async ({ page }) => {
  test.setTimeout(150_000);
  const frame = page.frameLocator('iframe[title="Your app"]');
  const sheet = page.getByTestId("contrast-matrix");
  const cell = (fg: string, bg: string) => sheet.locator(`[data-pair="${fg}|${bg}"]`);

  await test.step("open it from ⌘K", async () => {
    await page.goto(inspaUrl);
    await expectInApp(page, () => expect(frame.getByRole("heading", { name: "Invoices", level: 1 })).toBeVisible({ timeout: 30_000 }));
    await page.keyboard.press("ControlOrMeta+k");
    const palette = page.getByTestId("command-palette");
    await expect(palette).toBeVisible();
    await page.keyboard.type("Colour contrast matrix");
    await expect(palette.getByRole("option", { selected: true })).toContainText("Colour contrast matrix");
    await page.keyboard.press("Enter");
    await expect(sheet).toBeVisible();
    await expect(sheet.getByTestId("contrast-summary")).toContainText(/14 colour tokens · \d+ of \d+ pairs fail AA/, { timeout: 20_000 });
  });

  await test.step("a known failing pair is marked; a known passing pair is not", async () => {
    await expect(cell("--color-border", "--color-surface")).toHaveAttribute("data-pass", "fail");
    await expect(cell("--color-border", "--color-surface")).toContainText("Aa");
    await expect(cell("--color-ink", "--color-surface")).toHaveAttribute("data-pass", "aa");
    await expect(cell("--color-ink", "--color-surface")).toContainText(/1[89]\.\d+:1/);
  });

  await test.step("Only failing pairs hides the passing pair", async () => {
    await sheet.getByLabel("Only failing pairs").check();
    await expect(cell("--color-ink", "--color-surface")).toHaveCount(0);
    await expect(cell("--color-border", "--color-surface")).toBeVisible();
    await sheet.getByLabel("Only failing pairs").uncheck();
  });

  await test.step("Only pairs used on this page: ink on the surface is used, border-as-text is not", async () => {
    const used = sheet.getByLabel("Only pairs used on this page");
    await expect(used).toBeVisible({ timeout: 30_000 });
    await used.check();
    await expect(cell("--color-border", "--color-surface")).toHaveCount(0);
    await expect(sheet.locator("[data-pair]").first()).toBeVisible();
    await used.uncheck();
  });

  await test.step("click a cell: both tokens with values, and Where used outlines uses on the page", async () => {
    await cell("--color-accent-contrast", "--color-accent").click();
    const detail = sheet.getByTestId("contrast-detail");
    await expect(detail.getByTestId("contrast-text")).toContainText("#ffffff");
    await expect(detail.getByTestId("contrast-background")).toContainText("#2b59ff");
    await detail.getByRole("button", { name: "Where used: --color-accent", exact: true }).click();
    await expect(detail.getByTestId("contrast-usage")).toHaveText(/^[1-9]\d* on this page$/, { timeout: 30_000 });
    await expect(frame.locator('[data-inspa-overlay="token-usage"]:visible').first()).toBeVisible();
  });

  await test.step("the dark theme recomputes from the dark token values", async () => {
    const before = await cell("--color-ink", "--color-surface").locator(".ip-cm-ratio").textContent();
    await sheet.getByRole("combobox", { name: "Theme" }).selectOption("dark");
    await expect(cell("--color-ink", "--color-surface").locator(".ip-cm-ratio")).not.toHaveText(before ?? "", { timeout: 30_000 });
    await expect(cell("--color-border", "--color-surface")).toHaveAttribute("data-pass", "fail");
    await sheet.getByRole("combobox", { name: "Theme" }).selectOption("");
    await expect(cell("--color-ink", "--color-surface").locator(".ip-cm-ratio")).toHaveText(before ?? "", { timeout: 30_000 });
  });

  await test.step("close", async () => {
    await sheet.getByRole("button", { name: "Close colour contrast matrix" }).click();
    await expect(sheet).toHaveCount(0);
  });
});
