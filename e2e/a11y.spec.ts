// Playwright project `a11y` (derived from this file, see e2e/projects.mjs): accessibility (#281): Inspector → Accessibility contrast + tokens, failing colour → warning, focus order; starts `inspa` itself
//
// E2E for accessibility on the selection (#281), with the fake agent: select the demo's primary
// "New invoice" button → Inspector → Accessibility shows its contrast ratio and the token names of
// its colours → set its text colour to the accent (blue on blue) via the inspector and Apply → the
// edit result warns about the contrast regression next to the off-system guardrail. Then the
// canvas's Focus order toggle numbers the page's focusable elements.
//
// Runs against a throwaway copy of examples/invoices (see edit-loop.spec.ts for why it lives under examples/).
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { expectInApp, killTree, makeDemoCopy, openPanel, removeDir, startInspa, menuClick } from "./helpers";

let tmp = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  tmp = makeDemoCopy(".e2e-a11y-");
  const started = await startInspa(tmp);
  inspa = started.child;
  // The editor directly; the canvas home view (#327) has its own spec.
  inspaUrl = new URL("/?view=editor", started.url).toString();
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (tmp) await removeDir(tmp);
  expect(tmp && existsSync(tmp), `temp dir ${tmp} should be removed`).toBeFalsy();
});

test("select a button → contrast + tokens → apply a failing colour → contrast warning; focus order numbers", async ({ page }) => {
  test.setTimeout(120_000);
  const file = join(tmp, "src", "billing", "InvoicesPage.tsx");
  const frame = page.frameLocator('iframe[title="Your app"]');
  const target = frame.getByRole("button", { name: "New invoice" }).first();
  const panel = page.getByRole("complementary", { name: "Inspector" });
  const section = panel.getByRole("region", { name: "Accessibility" });

  await test.step("select the button: Accessibility shows its contrast, tokens, name, role", async () => {
    await page.goto(inspaUrl);
    await expectInApp(page, () => expect(target).toBeVisible({ timeout: 30_000 }));
    await openPanel(page, "inspector");
    await expect(async () => {
      await target.click();
      await expect(panel).toContainText("InvoicesPage.tsx", { timeout: 1000 });
    }).toPass({ timeout: 30_000 });
    // White on the accent blue: about 5:1, AA pass for normal text.
    await expect(section.getByTestId("a11y-ratio")).toHaveText(/^\d+(\.\d+)?:1$/, { timeout: 10_000 });
    const ratio = parseFloat((await section.getByTestId("a11y-ratio").textContent()) ?? "0");
    expect(ratio).toBeGreaterThan(4.5);
    await expect(section.getByTestId("a11y-aa-normal")).toHaveText("pass");
    await expect(section.getByTestId("a11y-text-token")).toContainText("--color-accent-contrast");
    await expect(section.getByTestId("a11y-bg-token")).toContainText("--color-accent");
    await expect(section.getByTestId("a11y-name")).toContainText("New invoice");
    await expect(section.getByTestId("a11y-role")).toContainText("button");
    await expect(section.getByTestId("a11y-focusable")).toContainText("focusable");
  });

  await test.step("set the text colour to the accent: the live preview fails and suggests passing tokens", async () => {
    await panel.getByTestId("colour-colour").click();
    await panel.getByRole("button", { name: "Colour --color-accent", exact: true }).click();
    await expect(page.getByTestId("inspector-pending")).toHaveText("1 change previewing");
    await expect(section.getByTestId("a11y-ratio")).toHaveText("1:1", { timeout: 10_000 });
    await expect(section.getByTestId("a11y-suggest")).toContainText("Fails WCAG AA");
    await expect(section.getByTestId("a11y-suggest").getByRole("button").first()).toBeVisible();
  });

  await test.step("Apply → the code changes and the edit result warns about the contrast regression", async () => {
    await panel.getByRole("button", { name: "Apply styles" }).click();
    await expect(page.getByRole("status").first()).toHaveAttribute("data-state", "done", { timeout: 30_000 });
    expect(readFileSync(file, "utf8")).toContain("var(--color-accent)");
    const guard = page.getByTestId("contrast-guard");
    await expect(guard).toBeVisible({ timeout: 20_000 });
    await expect(guard).toContainText(/Contrast dropped .*:1 → 1:1 — now fails WCAG AA/);
    // After hot reload the real (not previewed) colour is what the section reads.
    await expect(target).not.toHaveAttribute("data-inspa-preview", { timeout: 10_000 });
    await expect(section.getByTestId("a11y-ratio")).toHaveText("1:1");
  });

  await test.step("Focus order numbers the page's focusable elements", async () => {
    const badges = frame.locator('[data-inspa-overlay="focus-order"]:visible');
    await expect(badges).toHaveCount(0);
    await menuClick(page.getByTestId("focus-order-toggle"));
    await expect(page.getByTestId("focus-order-toggle")).toHaveAttribute("aria-pressed", "true");
    await expect(badges.first()).toHaveText("1", { timeout: 10_000 });
    expect(await badges.count()).toBeGreaterThan(1);
    await menuClick(page.getByTestId("focus-order-toggle"));
    await expect(badges).toHaveCount(0);
  });
});
