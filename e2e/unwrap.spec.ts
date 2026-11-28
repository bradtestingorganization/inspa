// Playwright project `unwrap` (derived from this file, see e2e/projects.mjs): Unwrap (#491): wrap → select the wrapper in the canvas → Shift+Ctrl+G → original file → undo; starts `inspa` itself
//
// E2E for Unwrap (#491): shift-select "New invoice" + "Export" → Shift+A wraps them in a <div>, which
// is selected in the canvas → Shift+Ctrl+G (the keypress lands in the app iframe, so the overlay must
// forward it) → InvoicesPage.tsx is back to the original byte for byte, no agent call → History has
// the step "Unwrap <div>" → Undo restores the wrapped file, Undo again the original.
import { type ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { APP_FRAME, expectInApp, killTree, makeDemoCopy, openPanel, readText, removeDir, startInspa } from "./helpers";

let app = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-unwrap-");
  const started = await startInspa(app);
  inspa = started.child;
  inspaUrl = new URL("/?view=editor", started.url).toString();
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

test("wrap two buttons → select the wrapper in the canvas → Shift+Ctrl+G unwraps it → Undo", async ({ page }) => {
  test.setTimeout(180_000);
  const file = join(app, "src", "billing", "InvoicesPage.tsx");
  const original = readFileSync(file, "utf8");
  const agentCalls: string[] = [];
  page.on("request", (req) => {
    if (/\/api\/(edit|variants)/.test(req.url()) && req.method() === "POST") agentCalls.push(req.url());
  });
  const frame = page.frameLocator(APP_FRAME);
  const exportBtn = frame.getByRole("button", { name: "Export" }).first();
  const newBtn = frame.getByRole("button", { name: "New invoice" }).first();
  const chip = page.getByTestId("selection-chip");
  const status = page.getByRole("status");

  await page.goto(inspaUrl);
  await expectInApp(page, () => expect(exportBtn).toBeVisible({ timeout: 30_000 }));
  await expect(async () => {
    await newBtn.click();
    await expect(chip).toContainText("InvoicesPage.tsx", { timeout: 1000 });
  }).toPass({ timeout: 30_000 });
  await exportBtn.click({ modifiers: ["Shift"] });
  await expect(chip).toContainText("2 elements");

  // Wrap first, so there is a wrapper to unwrap.
  await page.keyboard.press("Shift+A");
  await expect(status).toHaveAttribute("data-state", "done", { timeout: 60_000 });
  await expect(status).toContainText("Wrap 2 elements in <div>");
  const wrapped = readFileSync(file, "utf8");
  expect(wrapped).not.toBe(original);
  const divLine = wrapped.split("\n").findIndex((l) => l.includes('<div style={{ display: "flex"')) + 1;
  expect(divLine).toBeGreaterThan(0);
  await expect(chip).toContainText(`InvoicesPage.tsx:${divLine}`, { timeout: 20_000 });

  // Select the wrapper in the canvas: click its gap area (between the two buttons). The click puts
  // focus in the app iframe, which is exactly the case the overlay has to forward the shortcut for.
  // If the click lands on a button instead, the chip shows its line, so retry until the div is selected.
  await expect(async () => {
    const e = await exportBtn.boundingBox();
    const n = await newBtn.boundingBox();
    if (!e || !n) throw new Error("buttons not rendered yet");
    const [left, right] = e.x < n.x ? [e, n] : [n, e];
    await page.mouse.click((left.x + left.width + right.x) / 2, left.y + left.height / 2);
    await expect(chip).toContainText(`InvoicesPage.tsx:${divLine}`, { timeout: 1000 });
    await expect(chip).not.toContainText("2 elements", { timeout: 1000 });
  }).toPass({ timeout: 30_000 });

  await page.keyboard.press("Shift+Control+G");
  await expect(status).toContainText("Unwrap <div>", { timeout: 60_000 });
  await expect(status).toHaveAttribute("data-state", "done", { timeout: 60_000 });
  await expect.poll(() => readText(file), { timeout: 60_000 }).toBe(original);
  expect(agentCalls).toEqual([]);

  await openPanel(page, "history");
  await expect(page.getByTestId("history-step-1")).toContainText("Wrap 2 elements in <div>");
  await expect(page.getByTestId("history-step-2")).toContainText("Unwrap <div>");

  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect.poll(() => readText(file), { timeout: 60_000 }).toBe(wrapped);
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect.poll(() => readText(file), { timeout: 60_000 }).toBe(original);
});
