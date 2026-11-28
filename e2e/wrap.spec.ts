// Playwright project `wrap` (derived from this file, see e2e/projects.mjs): Wrap in stack (#367): shift-select Export + New invoice → Shift+A → one flex container, no agent → undo; starts `inspa` itself
//
// E2E for Wrap in stack (#367): shift-click "Export" and "New invoice" → Shift+A → InvoicesPage.tsx
// has both inside one flex container with a spacing-token gap (no agent call) → the new container is
// selected → History has one step → Undo restores the file.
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
  app = makeDemoCopy(".e2e-wrap-");
  const started = await startInspa(app);
  inspa = started.child;
  inspaUrl = new URL("/?view=editor", started.url).toString();
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

test("multi-select New invoice + Export → Shift+A → one flex container with a gap token → Undo restores it", async ({ page }) => {
  test.setTimeout(150_000);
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

  await page.goto(inspaUrl);
  await expectInApp(page, () => expect(exportBtn).toBeVisible({ timeout: 30_000 }));
  await expect(async () => {
    await newBtn.click();
    await expect(chip).toContainText("InvoicesPage.tsx", { timeout: 1000 });
  }).toPass({ timeout: 30_000 });
  await exportBtn.click({ modifiers: ["Shift"] });
  await expect(chip).toContainText("2 elements");

  await page.keyboard.press("Shift+A");
  await expect(page.getByRole("status")).toHaveAttribute("data-state", "done", { timeout: 60_000 });
  await expect(page.getByRole("status")).toContainText("Wrap 2 elements in <div>");
  const edited = readFileSync(file, "utf8");
  expect(edited).toContain(
    [
      '            <div style={{ display: "flex", flexDirection: "row", gap: "var(--space-2)" }}>',
      '              <Button variant="secondary">Export</Button>',
      "              <Button>New invoice</Button>",
      "            </div>",
    ].join("\n"),
  );
  expect(agentCalls).toEqual([]);
  const divLine = edited.split("\n").findIndex((l) => l.includes('<div style={{ display: "flex"')) + 1;

  // The new container is selected once the hot reload has rendered it.
  await expect(chip).toContainText(`InvoicesPage.tsx:${divLine}`, { timeout: 20_000 });
  await expect(chip).not.toContainText("2 elements");
  // Selecting it keeps the wrap's result on screen.
  await expect(page.getByRole("status")).toContainText("Wrap 2 elements in <div>");

  await openPanel(page, "history");
  await expect(page.getByTestId("history-step-1")).toContainText("Wrap 2 elements in <div>");
  await expect(page.getByTestId("history-step-2")).toHaveCount(0);

  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect.poll(() => readText(file), { timeout: 60_000 }).toBe(original);
});
