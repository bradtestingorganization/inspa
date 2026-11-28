// Playwright project `compare-main` (derived from this file, see e2e/projects.mjs): Compare with main (#303): inline edit → main's frame (worktree + dev server) lacks it → overlay → route switch; starts `inspa` itself
//
// E2E for Compare with main (#303): change the "Customer" column heading inline (no agent) →
// Compare with main → the app from `main` (a worktree + its own dev server) shows next to the
// session: the session frame has "Client", main's frame still has "Customer". Then overlay, a
// route switch from the Pages tab that moves both frames, and turning it off removes the worktree.
//
// Runs against a throwaway copy of examples/invoices (see edit-loop.spec.ts for why it lives under examples/).
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { expectInApp, killTree, makeDemoCopy, openPanel, readText, removeDir, startInspa, menuClick } from "./helpers";

let tmp = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  tmp = makeDemoCopy(".e2e-compare-");
  const started = await startInspa(tmp, {}, { screenshots: true });
  inspa = started.child;
  // The editor directly; the canvas home view (#327) has its own spec.
  inspaUrl = new URL("/?view=editor", started.url).toString();
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (tmp) await removeDir(tmp);
  expect(tmp && existsSync(tmp), `temp dir ${tmp} should be removed`).toBeFalsy();
});

test("edit → Compare with main → main's frame doesn't have the edit; overlay; route switch; off cleans up", async ({ page }) => {
  test.setTimeout(240_000);
  const file = join(tmp, "src", "billing", "InvoiceTable.tsx");
  await page.goto(inspaUrl);
  const app = page.frameLocator('iframe[title="Your app"]');
  const heading = app.getByRole("columnheader", { name: "Customer" });
  await expectInApp(page, () => expect(heading).toBeVisible({ timeout: 30_000 }));
  await expect(async () => {
    await heading.click();
    await expect(page.getByTestId("selection-chip")).toContainText("InvoiceTable.tsx", { timeout: 1000 });
  }).toPass({ timeout: 30_000 });
  await heading.dblclick();
  await expect(heading).toHaveAttribute("contenteditable", /plaintext-only|true/, { timeout: 10_000 });
  await page.keyboard.type("Client");
  await page.keyboard.press("Enter");
  await expect.poll(() => readText(file), { timeout: 60_000 }).toContain('<th scope="col">Client</th>');
  await expectInApp(page, () => expect(app.getByRole("columnheader", { name: "Client" })).toBeVisible({ timeout: 20_000 }));

  // Compare with main: a worktree of `main` and its own dev server.
  await menuClick(page.getByTestId("compare-main-toggle"));
  await expect(page.getByTestId("compare-legend")).toContainText("main @", { timeout: 120_000 });
  const worktree = join(tmp, ".inspa", "worktrees", "compare-base");
  expect(existsSync(worktree)).toBe(true);
  const mainFrameSel = '[data-testid="compare-main-frame"]';
  const main = page.frameLocator(mainFrameSel);
  await expectInApp(page, () => expect(main.getByRole("columnheader", { name: "Customer" })).toBeVisible({ timeout: 30_000 }), 120_000, mainFrameSel);
  await expect(main.getByRole("columnheader", { name: "Client" })).toHaveCount(0);
  await expect(app.getByRole("columnheader", { name: "Client" })).toBeVisible();
  await expect(page.getByTestId("compare-main-box")).toBeVisible();

  // Overlay: main over the session with an opacity slider.
  await page.getByRole("button", { name: "Overlay", exact: true }).click();
  await expect(page.getByTestId("compare-main-box")).toHaveCount(0);
  await expect(page.locator(mainFrameSel)).toHaveCSS("opacity", "0.5");
  await page.getByLabel("Main opacity").fill("80");
  await expect(page.locator(mainFrameSel)).toHaveCSS("opacity", "0.8");
  await page.getByRole("button", { name: "Side by side", exact: true }).click();

  // A route switch in the Pages tab moves both frames.
  await openPanel(page, "pages");
  await page.getByTestId("page-/settings").click();
  await expectInApp(page, () => expect(app.getByRole("heading", { level: 1, name: "Settings" })).toBeVisible({ timeout: 15_000 }), 60_000);
  await expectInApp(page, () => expect(main.getByRole("heading", { level: 1, name: "Settings" })).toBeVisible({ timeout: 15_000 }), 60_000, mainFrameSel);

  // Off: main's frame goes and the worktree is removed.
  await menuClick(page.getByTestId("compare-main-toggle"));
  await expect(page.locator(mainFrameSel)).toHaveCount(0);
  await expect.poll(() => existsSync(worktree), { timeout: 30_000 }).toBe(false);
});
