// E2E for the designer controls (Ink v8, ui-revamp §12.7), with the fake agent: select the Customer header → L locks it
// (a dashed outline in the app, .inspa/controls.json) → a prompt on it is refused before the agent runs → the agent
// menu unlocks it → "Ask before keeping changes" holds the next edit for Keep or Discard → Discard puts the file back →
// House rules are written to .inspa/rules.md from the dialog.
import { type ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { expectInApp, killTree, makeDemoCopy, readText, removeDir, selectInApp, startInspa } from "./helpers";

let app = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-agent-controls-");
  const started = await startInspa(app);
  inspa = started.child;
  inspaUrl = new URL("/?view=editor", started.url).toString();
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

test("lock, refuse, unlock, ask before keeping, house rules", async ({ page }) => {
  test.setTimeout(240_000);
  const frame = page.frameLocator('iframe[title="Your app"]');
  const header = frame.getByRole("columnheader", { name: "Customer" });
  const tableFile = join(app, "src", "billing", "InvoiceTable.tsx");
  const before = readFileSync(tableFile, "utf8");
  const controls = () => JSON.parse(readFileSync(join(app, ".inspa", "controls.json"), "utf8")) as { locks: string[]; askFirst: boolean };
  const input = page.getByLabel("Describe the change");
  const status = page.locator('[role="status"][data-state]').first();

  await page.goto(inspaUrl);
  await expectInApp(page, () => expect(header).toBeVisible({ timeout: 30_000 }));

  await test.step("L locks the selection: an outline in the app and a lock in .inspa/controls.json", async () => {
    await selectInApp(page, header, "<InvoiceTable>");
    await page.getByTestId("canvas-scroll").focus();
    await page.keyboard.press("l");
    await expect.poll(() => existsSync(join(app, ".inspa", "controls.json")) && controls().locks.length, { timeout: 10_000 }).toBe(1);
    expect(controls().locks[0]).toMatch(/^src\/billing\/InvoiceTable\.tsx:\d+$/);
    await expect(frame.locator('[data-inspa-overlay="lock-marker"][data-lock-src]')).toHaveCount(1);
  });

  await test.step("a prompt on a locked element is refused before the agent runs; the file is untouched", async () => {
    await input.fill("make it bold");
    await page.getByRole("button", { name: "Apply", exact: true }).click();
    await expect(status).toHaveAttribute("data-state", "error", { timeout: 30_000 });
    await expect(status).toContainText("locked from the agent");
    expect(readText(tableFile)).toBe(before);
  });

  await test.step("the agent menu unlocks it and turns on Ask before keeping changes", async () => {
    await page.getByTestId("agent-controls").click();
    await page.getByTestId("lock-toggle").click();
    await expect.poll(() => controls().locks.length).toBe(0);
    await expect(frame.locator('[data-inspa-overlay="lock-marker"][data-lock-src]')).toHaveCount(0);
    await page.getByTestId("agent-controls").click();
    await page.getByTestId("ask-first").check();
    await expect.poll(() => controls().askFirst).toBe(true);
    await page.keyboard.press("Escape");
  });

  await test.step("the next change waits for Keep or Discard; Discard puts the file back", async () => {
    await selectInApp(page, header, "<InvoiceTable>");
    await input.fill("make it bold");
    await page.getByRole("button", { name: "Apply", exact: true }).click();
    await expect(page.getByTestId("keep-strip")).toBeVisible({ timeout: 60_000 });
    await expect.poll(() => readText(tableFile)).not.toBe(before);
    await page.getByTestId("keep-strip").getByRole("button", { name: "Discard" }).click();
    await expect(page.getByTestId("keep-strip")).toHaveCount(0);
    await expect.poll(() => readText(tableFile), { timeout: 30_000 }).toBe(before);
  });

  await test.step("House rules are saved to .inspa/rules.md", async () => {
    await page.getByTestId("agent-controls").click();
    await page.getByTestId("rules-open").click();
    const dialog = page.getByTestId("rules-dialog");
    await dialog.getByLabel("House rules", { exact: true }).fill("- Cards never get a shadow.\n- Allow `2px` for optical nudges");
    await dialog.getByRole("button", { name: "Save rules" }).click();
    await expect(dialog).toHaveCount(0);
    expect(readText(join(app, ".inspa", "rules.md"))).toBe("- Cards never get a shadow.\n- Allow `2px` for optical nudges\n");
  });
});
