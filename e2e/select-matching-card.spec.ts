// E2E for the Layers "Select matching" card (#279, C04), with the fake agent: select one status pill on
// Invoices → the card under the tree says "N StatusPills on this screen" (N = the pills in the table) →
// clicking it selects those N pills (the multi-select chip agrees). With nothing selected there is no card.
import { type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { APP_FRAME, expectInApp, killTree, makeDemoCopy, openPanel, removeDir, selectInApp, startInspa } from "./helpers";

let app = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-select-matching-card-");
  const started = await startInspa(app);
  inspa = started.child;
  inspaUrl = new URL("/?view=editor", started.url).toString();
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

test("the Layers card says how many pills Select matching reaches, and a click selects them", async ({ page }) => {
  test.setTimeout(120_000);
  const frame = page.frameLocator(APP_FRAME);
  const pills = frame.locator(".pill");
  const chip = page.getByTestId("selection-chip");
  const card = page.getByTestId("layers-select-matching");

  await page.goto(inspaUrl);
  await expectInApp(page, () => expect(pills.first()).toBeVisible({ timeout: 30_000 }));
  const n = await pills.count();
  expect(n).toBeGreaterThan(2);
  await openPanel(page, "layers");
  await expect(page.getByRole("tree", { name: "Page layers" })).toBeVisible({ timeout: 15_000 });
  await expect(card).toHaveCount(0); // nothing selected: no card

  await selectInApp(page, pills.nth(1), "StatusPill.tsx");
  // "across the app" comes from the component's uses once they load; unknown is left out.
  await expect(page.getByTestId("layers-select-matching-reach")).toHaveText(
    new RegExp(`^${n} StatusPills on this screen(, \\d+ across the app)?$`),
    { timeout: 15_000 },
  );
  await card.click();
  await expect(chip).toContainText(`${Math.min(n, 20)} × <StatusPill>`, { timeout: 10_000 });
  await expect(page.getByTestId("selection-list").getByRole("listitem")).toHaveCount(Math.min(n, 20));
});
