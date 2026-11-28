// Playwright project `canvas-variants` (derived from this file, see e2e/projects.mjs): options stay in the editor (#521): canvas screen → 3 options → board in the editor (Original + A/B/C) → Pick B → editor shows B → Esc → canvas screen shows B; starts `inspa` itself
//
// E2E for options from a canvas screen (#521, was #329 "options on the canvas"), with the fake agent
// held (INSPA_FAKE_HOLD_FILE, e2e/fake-hold.ts) while the spec looks at the generating board:
// canvas → open the `/` screen → select the Customer header → "give me 3 options" → still
// in the editor, the board shows the live Original next to A/B/C → Pick B → the editor shows B live →
// Esc back to the canvas → the screen shows B. No option screen is ever drawn on the canvas.
import { type ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { fakeHold, type FakeHold } from "./fake-hold";
import { expectInApp, killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

let app = "";
let hold: FakeHold | undefined;
let inspa: ChildProcess | undefined;
let inspaUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-canvas-variants-");
  // Not about the first run (#1374): start from the one-screen canvas.
  seedWorkspace(app);
  hold = fakeHold(app);
  const started = await startInspa(app, hold.env);
  inspa = started.child;
  inspaUrl = started.url;
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  hold?.remove();
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

test("3 options from a canvas screen → still in the editor with the board → Pick B → editor shows B → canvas shows B", async ({ page }) => {
  test.setTimeout(300_000);
  const rel = join("src", "billing", "InvoiceTable.tsx");
  const file = join(app, rel);
  const before = readFileSync(file, "utf8");
  const slug = "bolder-header";
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto(inspaUrl);
  const home = page.getByTestId("canvas-home");
  await expect(home).toBeVisible({ timeout: 30_000 });
  const screens = page.getByTestId("canvas-screen");
  await expect(screens).toHaveCount(1);
  const frame = page.frameLocator('iframe[title="Your app"]');
  const target = frame.getByRole("columnheader", { name: "Customer" });
  // Focused on a canvas screen, the options are frames on the canvas above the screen (no board view).
  const options = page.getByTestId("canvas-option");
  const option = (letter: string) => page.locator(`[data-testid="canvas-option"][data-letter="${letter}"]`);
  // Option screens of the old canvas flow (#329): must never exist again.
  const canvasOptions = page.getByTestId("canvas-variant");

  await test.step("open the screen and ask for 3 options", async () => {
    await screens.first().locator(".ip-screen-shield").dblclick();
    await expectInApp(page, () => expect(target).toBeVisible({ timeout: 30_000 }), 60_000);
    await expect(async () => {
      await target.click();
      await expect(page.getByTestId("selection-chip")).toContainText("<InvoiceTable>", { timeout: 1000 });
    }).toPass({ timeout: 30_000 });
    await page.getByLabel("Describe the change").fill("Bolder header, give me 3 options");
    await page.getByRole("button", { name: "Create 3" }).click();
  });

  await test.step("still in the editor: the options A/B/C are generating on the canvas above the live screen", async () => {
    await expect(options).toHaveCount(3, { timeout: 10_000 });
    await expect(home).toHaveCount(0);
    await expect(canvasOptions).toHaveCount(0);
    for (const l of ["A", "B", "C"]) await expect(option(l)).toHaveAttribute("data-state", "generating");
    await expect(target).toBeVisible({ timeout: 60_000 }); // the live screen (the original) is still there
    expect(readFileSync(file, "utf8")).toBe(before);
  });

  await test.step("ready: A/B/C on the canvas, still in the editor", async () => {
    hold!.release(); // the fake agent was held until here
    for (const l of ["A", "B", "C"]) await expect(option(l)).toHaveAttribute("data-state", "ready", { timeout: 150_000 });
    await expect(home).toHaveCount(0);
    await expect(canvasOptions).toHaveCount(0);
  });

  const optionB = readFileSync(join(app, ".inspa", "worktrees", `${slug}-b`, rel), "utf8");
  expect(optionB).toContain('data-inspa-edit="b"');

  await test.step("Pick B: the editor shows B live", async () => {
    await option("B").getByTestId("canvas-option-pick").click();
    await expect(options).toHaveCount(0, { timeout: 60_000 });
    await expect(home).toHaveCount(0);
    expect(readFileSync(file, "utf8")).toBe(optionB);
    await expect(target).toHaveAttribute("data-inspa-edit", "b", { timeout: 30_000 });
  });

  await test.step("Esc to the canvas: one screen, showing B, no option screens", async () => {
    // Focus in the Inspa UI (Pick focuses the prompt): Esc clears the selection, Esc again → canvas.
    await page.getByTestId("session-name").click();
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await expect(home).toBeVisible({ timeout: 10_000 });
    await expect(screens).toHaveCount(1);
    await expect(canvasOptions).toHaveCount(0);
    await expect(page.getByTestId("canvas-options-chip")).toHaveCount(0);
    await expect(page.frameLocator('iframe[title="Screen /"]').getByRole("columnheader", { name: "Customer" })).toHaveAttribute(
      "data-inspa-edit",
      "b",
      { timeout: 30_000 },
    );
  });
});
