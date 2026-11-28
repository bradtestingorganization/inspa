// Playwright project `options-tab` (derived from this file, see e2e/projects.mjs): the right panel's Options tab (#148): focus a canvas screen → ask for 3 options → the Options tab opens with A/B/C Writing → Ready → Phone draws the option frames at the phone width → Discard all options leaves the screen as it was → ask again → Pick B from the tab lands one step in Changes and the tab goes away; starts `inspa` itself
//
// The fake agent is held (INSPA_FAKE_HOLD_FILE, e2e/fake-hold.ts) while the spec looks at the rows being written.
import { type ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { fakeHold, type FakeHold } from "./fake-hold";
import { expectInApp, killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

let app = "";
let hold: FakeHold | undefined;
let inspa: ChildProcess | undefined;
let inspaUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-options-tab-");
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

const rows = (page: Page) => page.getByTestId("options-tab-row");
const row = (page: Page, letter: string) => page.locator(`[data-testid="options-tab-row"][data-letter="${letter}"]`);
const states = async (page: Page) => rows(page).evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.state));

test("Options tab: Writing → Ready, Phone, Discard all options, then Pick B lands in Changes", async ({ page }) => {
  test.setTimeout(300_000);
  const rel = join("src", "billing", "InvoiceTable.tsx");
  const file = join(app, rel);
  const before = readFileSync(file, "utf8");
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto(inspaUrl);
  const home = page.getByTestId("canvas-home");
  await expect(home).toBeVisible({ timeout: 30_000 });
  const screens = page.getByTestId("canvas-screen");
  await expect(screens).toHaveCount(1);
  const frame = page.frameLocator('iframe[title="Your app"]');
  const target = frame.getByRole("columnheader", { name: "Customer" });
  const right = page.getByTestId("right-panel");
  const optionsTab = right.getByRole("tab", { name: "Options" });
  const frames = page.getByTestId("canvas-option");
  const ask = async (text: string) => {
    await page.getByLabel("Describe the change").fill(text);
    await page.getByRole("button", { name: "Create 3" }).click();
  };

  await test.step("focus the screen, select the Customer header, ask for 3 options", async () => {
    await screens.first().locator(".ip-screen-shield").dblclick();
    await expectInApp(page, () => expect(target).toBeVisible({ timeout: 30_000 }), 60_000);
    await expect(async () => {
      await target.click();
      await expect(page.getByTestId("selection-chip")).toContainText("<InvoiceTable>", { timeout: 1000 });
    }).toPass({ timeout: 30_000 });
    await expect(optionsTab).toHaveCount(0);
    await ask("Bolder header, give me 3 options");
  });

  await test.step("the Options tab opens with A/B/C writing", async () => {
    await expect(optionsTab).toHaveAttribute("aria-selected", "true", { timeout: 10_000 });
    await expect(page.getByTestId("options-tab-head")).toContainText("<InvoiceTable>");
    await expect(page.getByTestId("options-tab-head")).toContainText("“Bolder header, give me 3 options” · 3 options");
    await expect(rows(page)).toHaveCount(3);
    expect(await states(page)).toEqual(["writing", "writing", "writing"]);
    await expect(row(page, "A")).toContainText("Writing…");
  });

  await test.step("released: A/B/C go Ready with their diff summary", async () => {
    hold!.release();
    await expect.poll(() => states(page), { timeout: 150_000 }).toEqual(["ready", "ready", "ready"]);
    await expect(row(page, "B").getByTestId("options-tab-state")).toContainText(/Ready · \+\d+ −\d+ · \d+ files?/);
  });

  await test.step("Phone draws the option frames at the phone width; Side by side puts them back", async () => {
    const view = page.getByRole("group", { name: "Options view" });
    await view.getByRole("button", { name: "Phone" }).click();
    for (const l of ["A", "B", "C"]) {
      const f = page.locator(`[data-testid="canvas-option"][data-letter="${l}"]`);
      await expect(f).toHaveAttribute("data-view", "phone");
      await expect(f.locator("iframe")).toHaveCSS("width", "390px");
    }
    await view.getByRole("button", { name: "Side by side" }).click();
    await expect(frames.first()).toHaveAttribute("data-view", "side");
  });

  await test.step("Discard all options: the screen stays as it was, the tab goes away", async () => {
    await right.getByRole("button", { name: "Discard all options" }).click();
    await expect(frames).toHaveCount(0, { timeout: 10_000 });
    await expect(optionsTab).toHaveCount(0);
    await expect(right.getByRole("tab", { name: "Design" })).toHaveAttribute("aria-selected", "true");
    expect(readFileSync(file, "utf8")).toBe(before);
  });

  await test.step("ask again, then Pick B from the tab: one step in Changes, the tab goes away", async () => {
    await expect(async () => {
      await target.click();
      await expect(page.getByTestId("selection-chip")).toContainText("<InvoiceTable>", { timeout: 1000 });
    }).toPass({ timeout: 30_000 });
    await ask("Larger header, give me 3 options");
    await expect(optionsTab).toHaveAttribute("aria-selected", "true", { timeout: 10_000 });
    await expect.poll(() => states(page), { timeout: 150_000 }).toEqual(["ready", "ready", "ready"]);
    const optionB = readFileSync(join(app, ".inspa", "worktrees", "larger-header-b", rel), "utf8");
    expect(optionB).toContain('data-inspa-edit="b"');
    await row(page, "B").getByRole("button", { name: "Pick B" }).click();
    await expect(frames).toHaveCount(0, { timeout: 60_000 });
    await expect(optionsTab).toHaveCount(0);
    await expect(right.getByRole("tab", { name: "Changes" })).toHaveAttribute("aria-selected", "true");
    expect(readFileSync(file, "utf8")).toBe(optionB);
    await expect(target).toHaveAttribute("data-inspa-edit", "b", { timeout: 30_000 });
  });
});
