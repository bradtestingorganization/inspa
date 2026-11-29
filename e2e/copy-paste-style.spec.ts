// Playwright project `copy-paste-style` (derived from this file, see e2e/projects.mjs): copy / paste style (#306, #396): copy Export → paste onto New invoice → Apply writes Export's tokens → Undo; starts `inspa` itself
//
// E2E for copy / paste style (#306, v3 criterion 7; ticket #396), with the fake agent: select the
// demo's secondary "Export" button → Ctrl+Alt+C (⌥⌘C on a Mac) copies its style with its token
// names → select "New invoice" → Ctrl+Alt+V pastes: the Inspector's checklist previews Export's
// tokens live on New invoice → Apply styles writes those token references (not raw colours) into
// New invoice's call site → Undo puts the file back.
//
// Runs against a throwaway copy of examples/ledgerly (see edit-loop.spec.ts for why it lives under examples/).
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { APP_FRAME, expectInApp, git, killTree, makeDemoCopy, openPanel, readText, removeDir, selectInApp, startInspa } from "./helpers";

let app = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-copy-paste-style-");
  const started = await startInspa(app);
  inspa = started.child;
  inspaUrl = new URL("/?view=editor", started.url).toString();
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

interface Ctx {
  file: string;
  original: string;
  lines: string[];
  exportLine: number;
  newLine: number;
}

function context(): Ctx {
  const file = join(app, "src", "billing", "InvoicesPage.tsx");
  const original = readFileSync(file, "utf8");
  const lines = original.split("\n");
  const exportLine = lines.findIndex((l) => l.includes(">Export</Button>")) + 1;
  const newLine = lines.findIndex((l) => l.includes("<Button>New invoice</Button>")) + 1;
  expect(exportLine).toBeGreaterThan(0);
  expect(newLine).toBeGreaterThan(0);
  return { file, original, lines, exportLine, newLine };
}

const textColour = (loc: Locator) => loc.evaluate((el) => getComputedStyle(el).color);
const background = (loc: Locator) => loc.evaluate((el) => getComputedStyle(el).backgroundColor);
const borderColour = (loc: Locator) => loc.evaluate((el) => getComputedStyle(el).borderTopColor);

/** Select Export → Ctrl+Alt+C → select New invoice → Ctrl+Alt+V; returns the paste checklist. */
async function copyExportPasteOnNew(page: Page, c: Ctx): Promise<Locator> {
  const frame = page.frameLocator(APP_FRAME);
  const exportBtn = frame.getByRole("button", { name: "Export" }).first();
  const newBtn = frame.getByRole("button", { name: "New invoice" }).first();
  const panel = page.getByRole("complementary", { name: "Inspector" });

  await test.step("select Export, Ctrl+Alt+C copies its style", async () => {
    await page.goto(inspaUrl);
    await expectInApp(page, () => expect(newBtn).toBeVisible({ timeout: 30_000 }));
    await selectInApp(page, exportBtn, `InvoicesPage.tsx:${c.exportLine}`);
    await openPanel(page, "inspector");
    // The pointer leaves Export (it was clicked to select it): its resting style is what gets copied (#442).
    await page.mouse.move(4, 4);
    // The Inspector may still be reading the element's computed style: press again until it lands.
    // Focus is in the app frame: the overlay forwards the shortcut to the UI.
    await expect(async () => {
      await page.keyboard.press("ControlOrMeta+Alt+c");
      await expect(panel.getByTestId("clip-chip")).toContainText("Copied from <Button>", { timeout: 2000 });
    }).toPass({ timeout: 30_000 });
  });

  await test.step("select New invoice, Ctrl+Alt+V → the paste checklist", async () => {
    // The selection chip lives on the Prompt tab; the paste brings the Inspector back by itself.
    await openPanel(page, "prompt");
    await selectInApp(page, newBtn, `InvoicesPage.tsx:${c.newLine}`);
    await expect(async () => {
      await page.keyboard.press("ControlOrMeta+Alt+v");
      await expect(panel.getByTestId("paste-checklist")).toBeVisible({ timeout: 2000 });
    }).toPass({ timeout: 30_000 });
  });
  const list = panel.getByTestId("paste-checklist");
  await expect(list).toContainText(`Pasting <Button> src/billing/InvoicesPage.tsx:${c.exportLine}`);
  return list;
}

test("copy Export's style → paste onto New invoice → Apply writes Export's tokens → Undo", async ({ page }) => {
  test.setTimeout(150_000);
  const c = context();
  const frame = page.frameLocator(APP_FRAME);
  const exportBtn = frame.getByRole("button", { name: "Export" }).first();
  const newBtn = frame.getByRole("button", { name: "New invoice" }).first();
  const panel = page.getByRole("complementary", { name: "Inspector" });

  const list = await copyExportPasteOnNew(page, c);
  let previewBg = "";

  await test.step("the checklist has Export's tokens, previewed live on New invoice", async () => {
    await expect(list.getByRole("checkbox", { name: /^Colour/ })).toBeChecked();
    await expect(list.getByRole("checkbox", { name: /^Background/ })).toBeChecked();
    await expect(list.getByRole("checkbox", { name: /^Border/ })).toBeChecked();
    await expect(list).toContainText("var(--color-ink)");
    await expect(list).toContainText("var(--color-border)");
    await expect(page.getByTestId("inspector-pending")).toContainText(/\d+ changes? previewing/);
    const exportText = await textColour(exportBtn);
    const exportBorder = await borderColour(exportBtn);
    await expect.poll(() => textColour(newBtn)).toBe(exportText);
    await expect.poll(() => borderColour(newBtn)).toBe(exportBorder);
    previewBg = await background(newBtn);
    expect(git(app, "status", "--porcelain")).toBe("");
  });

  await test.step("Apply styles → New invoice's call site uses Export's token references", async () => {
    const exportText = await textColour(exportBtn);
    await panel.getByRole("button", { name: "Apply styles" }).click();
    await expect(page.getByRole("status").first()).toHaveAttribute("data-state", "done", { timeout: 60_000 });
    expect(git(app, "status", "--porcelain").split("\n").map((l) => l.trim())).toEqual(["M src/billing/InvoicesPage.tsx"]);
    const edited = readText(c.file).split("\n");
    const site = edited[c.newLine - 1]!;
    expect(site).toContain("New invoice");
    expect(site).toContain('color: "var(--color-ink)"');
    expect(site).toMatch(/backgroundColor: "var\(--color-[a-z-]+\)"/);
    expect(site).toMatch(/border: "1px solid var\(--color-border\)"/);
    expect(site).not.toMatch(/#[0-9a-f]{3,6}\b|rgb\(/i);
    // Export itself is untouched.
    expect(edited[c.exportLine - 1]).toBe(c.lines[c.exportLine - 1]);
    await expect(list).toBeHidden();
    await expect(newBtn).not.toHaveAttribute("data-inspa-preview", { timeout: 10_000 });
    // The preview is gone; after Vite's hot update the app itself shows what was previewed.
    await expectInApp(
      page,
      async () => {
        await expect.poll(() => textColour(newBtn), { timeout: 20_000 }).toBe(exportText);
        await expect.poll(() => background(newBtn), { timeout: 5_000 }).toBe(previewBg);
      },
      75_000,
    );
  });

  await test.step("Undo → the file is back", async () => {
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    await expect.poll(() => readText(c.file), { timeout: 60_000 }).toBe(c.original);
  });
});

// #442: the selection's computed style is first read at click time, while the pointer is on it;
// once the pointer leaves, Copy style must take Export's rest background, not its :hover one.
test("the copied background is Export's rest-state token, not its :hover one (#442)", async ({ page }) => {
  test.setTimeout(150_000);
  const list = await copyExportPasteOnNew(page, context());
  await expect(list).toContainText("Background var(--color-surface)");
  await expect(list).not.toContainText("--color-surface-muted");
});
