// Playwright project `stress` (derived from this file, see e2e/projects.mjs): stress test (#428): Stress → Long text pseudo-localises the page → a broken row selects its element → off restores, repo clean; starts `inspa` itself
//
// E2E for the stress test (#428), with the fake agent: on a throwaway copy of the demo, the canvas
// toolbar's Stress → Long text pseudo-localises the page (preview only), the panel lists what breaks
// (or says "No breaks found"), clicking a row selects that element in the Inspector, inline text
// editing is paused, and turning it off puts the original text back with the repo still clean.
//
// Runs against a throwaway copy of examples/invoices (see edit-loop.spec.ts for why it lives under examples/).
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { expectInApp, git, killTree, makeDemoCopy, removeDir, startInspa, menuClick } from "./helpers";

let tmp = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  tmp = makeDemoCopy(".e2e-stress-");
  const started = await startInspa(tmp);
  inspa = started.child;
  inspaUrl = new URL("/?view=editor", started.url).toString();
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (tmp) await removeDir(tmp);
  expect(tmp && existsSync(tmp), `temp dir ${tmp} should be removed`).toBeFalsy();
});

test("Stress → Long text lists what breaks, a row selects it, off restores the page and the repo is clean", async ({ page }) => {
  test.setTimeout(120_000);
  const frame = page.frameLocator('iframe[title="Your app"]');
  const title = frame.locator("h1.page-header__title");
  const panel = page.getByTestId("stress-test");
  const rows = panel.getByTestId("stress-row");
  let original = "";

  await test.step("open Stress and turn on Long text", async () => {
    await page.goto(inspaUrl);
    await expectInApp(page, () => expect(title).toHaveText("Invoices", { timeout: 30_000 }));
    // Snapshot only once the invoices have loaded (#498): the heading renders before the data, and a
    // "Loading invoices…" snapshot would never match the restored page in the last step.
    await expect(frame.getByRole("columnheader", { name: "Customer" })).toBeVisible({ timeout: 30_000 });
    await expect(frame.getByText("Loading invoices…")).toHaveCount(0, { timeout: 30_000 });
    original = await frame.locator("body").innerText();
    await menuClick(page.getByTestId("stress-toggle"));
    await expect(panel).toBeVisible();
    await panel.getByTestId("stress-long-text").check();
    await expect(title).toHaveText("[Ïñvóíçéš ····]");
    await expect(page.getByTestId("stress-toggle")).toHaveText("Stress (1)");
    await expect(panel.getByTestId("stress-text-note")).toContainText("inline text editing and Apply are paused");
    await expect(panel.getByTestId("stress-summary")).toHaveText(/elements? breaks?|No breaks found/, { timeout: 10_000 });
  });

  await test.step("a listed element: clicking it selects it in the Inspector", async () => {
    const count = await rows.count();
    test.info().annotations.push({ type: "stress", description: (await panel.getByTestId("stress-summary").innerText()) + ` (${count} rows)` });
    if (count === 0) {
      await expect(panel.getByTestId("stress-summary")).toHaveText("No breaks found");
      return;
    }
    const first = rows.first();
    const src = (await first.getAttribute("data-src")) ?? "";
    const file = src.replace(/:\d+(?::\d+)?$/, "").split("/").pop() ?? "";
    expect(file).not.toBe("");
    await first.click();
    const inspector = page.getByRole("complementary", { name: "Inspector" });
    await expect(inspector.getByTestId("inspector-target")).toContainText(file, { timeout: 10_000 });
  });

  await test.step("inline text editing is paused while text is stressed", async () => {
    // The panel covers the narrow canvas, so the events go to the heading directly: select it, then double-click.
    await title.dispatchEvent("click");
    await title.dispatchEvent("dblclick");
    await expect(page.getByTestId("move-note")).toContainText("inline text editing and Apply are paused");
    await expect(title).not.toHaveAttribute("contenteditable", "true");
  });

  await test.step("turn it off: the original text is back and no source file changed", async () => {
    await panel.getByTestId("stress-long-text").uncheck();
    await expect(title).toHaveText("Invoices");
    await expect(page.getByTestId("stress-toggle")).toHaveText("Stress");
    await expect.poll(() => frame.locator("body").innerText(), { timeout: 10_000 }).toBe(original);
    expect(git(tmp, "status", "--porcelain")).toBe("");
  });
});
