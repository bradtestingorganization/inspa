// Playwright project `library` (derived from this file, see e2e/projects.mjs): component Library (#338): Button → secondary + Hover → its background token, Find instances, Show in library; starts `inspa` itself
//
// E2E for the component Library (#338), with the fake agent: Library tab → the demo's shared
// components render live → Button → secondary + Hover (forced like the canvas States row) →
// the preview really looks hovered and "Tokens it uses" leads with the background token the
// render applies; a token jumps to the Tokens list; Find instances selects the Buttons on the
// page; selecting a Button on the canvas offers Show in library.
import { type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { expectInApp, killTree, makeDemoCopy, openPanel, panelTab, removeDir, startInspa, menuClick } from "./helpers";

let app = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-library-");
  const started = await startInspa(app);
  inspa = started.child;
  inspaUrl = new URL("/?view=editor", started.url).toString();
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

test("Library → Button → secondary + hover → tokens include its background token", async ({ page }) => {
  test.setTimeout(120_000);
  const canvas = page.frameLocator('iframe[title="Your app"]');
  const library = page.getByRole("region", { name: "Library" });
  const detail = page.getByRole("region", { name: "Library component" });
  const preview = page.frameLocator('[data-testid="library-preview"]');
  const button = preview.getByRole("button");
  const bg = () => button.evaluate((el) => getComputedStyle(el).backgroundColor);

  await test.step("the Library lists the demo's shared components, each rendered live", async () => {
    await page.goto(inspaUrl);
    await expectInApp(page, () => expect(canvas.getByRole("button", { name: "New invoice" }).first()).toBeVisible({ timeout: 30_000 }));
    await openPanel(page, "library");
    const shared = library.getByTestId("library-group").first();
    await expect(shared.getByRole("heading")).toContainText("Shared");
    await expect(shared.getByTestId("library-item")).toHaveText([/Button/, /Card/, /StateMessage/, /StatusPill/, /DownloadIcon/, /HelpIcon/, /InfoIcon/]);
    // StatusPill's union comes from src/data/invoices.ts: it renders with status="Paid", no config.
    await expect(page.frameLocator('iframe[title="StatusPill thumbnail"]').getByText("Paid")).toBeVisible({ timeout: 30_000 });
    await expect(page.frameLocator('iframe[title="StateMessage thumbnail"]').getByText("Title")).toBeVisible();
  });

  await test.step("open Button: a live render in the app's styles", async () => {
    await library.getByRole("button", { name: /^Button,/ }).click();
    await expect(detail.getByRole("heading", { name: "<Button>" })).toBeVisible();
    await expect(button).toBeVisible({ timeout: 30_000 });
    await expect.poll(bg).toBe("rgb(43, 89, 255)"); // --color-accent: the primary default
  });

  await test.step("switch to secondary + hover", async () => {
    await detail.getByRole("group", { name: "variant" }).getByRole("button", { name: "secondary" }).click();
    await detail.getByRole("group", { name: "States" }).getByRole("button", { name: "Hover" }).click();
    await expect(button).toHaveAttribute("data-inspa-force", "hover", { timeout: 30_000 });
    await expect(button).toHaveClass(/btn--secondary/);
    await expect.poll(bg).toBe("rgb(244, 245, 247)"); // --color-surface-muted: .btn--secondary:hover
    const tokens = detail.getByTestId("library-tokens");
    const row = (name: string) => tokens.locator(".ip-token").filter({ has: page.locator(".ip-token-name", { hasText: new RegExp(`^${name}$`) }) });
    // The hover rule's background is the one the render applies; the resting --color-surface is overridden.
    await expect(row("--color-surface-muted")).toHaveAttribute("data-in-render", "");
    await expect(row("--color-surface-muted")).toContainText("background");
    await expect(row("--color-surface-muted").getByTestId("swatch")).toBeVisible();
    await expect(row("--color-surface")).not.toHaveAttribute("data-in-render", "");
    await expect(row("--color-accent")).toContainText("source"); // the primary variant's, from Button.css
  });

  await test.step("Find instances selects every Button on the page", async () => {
    await detail.getByRole("button", { name: "Find instances" }).click();
    await expect(page.getByTestId("selection-chip")).toContainText("2 elements", { timeout: 30_000 });
  });

  await test.step("a token jumps to it in the Tokens list", async () => {
    await detail.getByTestId("library-tokens").locator(".ip-token", { hasText: "--color-surface-muted" }).click();
    await expect(panelTab(page, "components")).toHaveAttribute("aria-selected", "true");
    await expect(page.locator('[data-token="--color-surface-muted"]')).toBeFocused();
  });

  await test.step("selecting a Button on the canvas offers Show in library", async () => {
    await page.keyboard.press("Escape");
    const target = canvas.getByRole("button", { name: "Export" }).first();
    await expect(async () => {
      await target.click();
      // It is in the chip's More menu (ui-revamp §10.3).
      await expect(page.getByTestId("chip-more")).toBeVisible({ timeout: 1000 });
    }).toPass({ timeout: 30_000 });
    await menuClick(page.getByRole("button", { name: "Show in library" }), "chip-more");
    await expect(detail.getByRole("heading", { name: "<Button>" })).toBeVisible();
  });
});
