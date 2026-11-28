// Playwright project `data-states` (derived from this file, see e2e/projects.mjs): data states (#291): Data → Empty shows the demo's empty state, Live brings the table back; starts `inspa` itself
//
// E2E for data states (#291), on the demo (which declares `dataStates: { query: "state",
// values: ["empty", "error"] }` in its vite.config): Inspector → Data → Empty reloads the canvas
// with `?state=empty` and the empty StateMessage shows; the top bar says so; Live brings the table back.
import { type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { killTree, makeDemoCopy, openPanel, removeDir, startInspa } from "./helpers";

let app = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-data-states-");
  const started = await startInspa(app);
  inspa = started.child;
  // The editor directly; the canvas home view (#327) has its own spec.
  inspaUrl = new URL("/?view=editor", started.url).toString();
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

test("Data → Empty shows the empty state; Live brings the table back", async ({ page }) => {
  test.setTimeout(120_000);
  const frame = page.frameLocator('iframe[title="Your app"]');
  const table = frame.getByRole("table");
  const empty = frame.getByText("No invoices yet");
  const panel = page.getByRole("complementary", { name: "Inspector" });
  const data = panel.getByRole("group", { name: "Data" });

  await page.goto(inspaUrl);
  await expect(table).toBeVisible({ timeout: 30_000 });
  await openPanel(page, "inspector");
  await expect(data).toBeVisible({ timeout: 15_000 });
  await expect(data.getByRole("button", { name: "Live" })).toHaveAttribute("aria-pressed", "true");

  await test.step("Empty: the canvas reloads with ?state=empty and shows the empty StateMessage", async () => {
    // Select the page header's Export button: it exists in every state, so it stays selected.
    const exportBtn = frame.getByRole("button", { name: "Export" });
    await expect(async () => {
      await exportBtn.click();
      await expect(page.getByTestId("inspector-target")).toBeVisible({ timeout: 1000 });
    }).toPass({ timeout: 15_000 });
    const label = await page.getByTestId("inspector-target").textContent();
    await data.getByRole("button", { name: "Empty" }).click();
    await expect(empty).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId("inspector-target")).toHaveText(label ?? "", { timeout: 15_000 });
    await expect(table).toHaveCount(0);
    await expect(page.getByTestId("data-state-chip")).toContainText("Data: Empty");
    await expect(page.locator('iframe[title="Your app"]')).toHaveAttribute("src", /[?&]state=empty\b/);
  });

  await test.step("the state survives a route change in the app", async () => {
    await openPanel(page, "pages");
    await page.getByTestId("page-/customers").click();
    await expect(frame.getByRole("heading", { level: 1, name: "Customers" })).toBeVisible({ timeout: 15_000 });
    await page.getByTestId("page-/invoices").click();
    await expect(empty).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId("data-state-chip")).toContainText("Data: Empty");
    await openPanel(page, "inspector");
  });

  await test.step("Live: the table is back and the top bar is clear", async () => {
    await data.getByRole("button", { name: "Live" }).click();
    await expect(table).toBeVisible({ timeout: 15_000 });
    await expect(empty).toHaveCount(0);
    await expect(page.getByTestId("data-state-chip")).toHaveCount(0);
  });
});
