// E2E for the Layers "Select matching" card (#279, C04), with the fake agent: select one status pill on
// Invoices → the card pinned at the foot of the Layers pane (in view without scrolling, C04) says
// "N StatusPills on this screen, M across the app" (N = the pills in the table, M = /api/usages for StatusPill,
// although the demo's pills carry no call-site attribute) → clicking it selects those N pills (the multi-select
// chip agrees). With nothing selected there is no card.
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

  const usesRes = await page.request.get(new URL("/api/usages?component=StatusPill", inspaUrl).toString());
  expect(usesRes.ok()).toBeTruthy();
  const { uses } = (await usesRes.json()) as { uses: number };
  expect(typeof uses).toBe("number");

  await selectInApp(page, pills.nth(1), "StatusPill.tsx");
  // "across the app" is the component's uses, by name: the pill has no call-site attribute, and it still shows.
  await expect(page.getByTestId("layers-select-matching-reach")).toHaveText(`${n} StatusPills on this screen, ${uses} across the app`, {
    timeout: 15_000,
  });
  // Pinned to the pane's foot: in view as it is, the tree scrolled to the selected row (no auto-scroll by a click).
  const box = await card.boundingBox();
  const viewport = page.viewportSize();
  expect(box && viewport).toBeTruthy();
  expect(box!.y).toBeGreaterThanOrEqual(0);
  expect(box!.y + box!.height).toBeLessThanOrEqual(viewport!.height);
  await expect(card).toBeInViewport({ ratio: 1 });
  const body = page.locator(".ip-panel--left .ip-panel-body");
  expect(await body.evaluate((el) => el.scrollHeight > el.clientHeight)).toBeTruthy(); // the tree is longer than the pane
  await card.click();
  await expect(chip).toContainText(`${Math.min(n, 20)} × <StatusPill>`, { timeout: 10_000 });
  await expect(page.getByTestId("selection-list").getByRole("listitem")).toHaveCount(Math.min(n, 20));
});
