// Playwright project `design` (derived from this file, see e2e/projects.mjs): design mode (#190): drag handles + reorder on the canvas, Apply, fake agent; starts `inspa` itself
//
// E2E for design mode (#190): drag the "New invoice" button's padding handle on the canvas, see the
// token-snapped value while dragging, Apply, and find the change in the source (fake agent); then
// (#340) drag "New invoice" before "Export": the JSX moves in the source with no agent, as one History
// step that Undo reverts; and the same with Ctrl+Alt+↓ on "Export".
//
// Runs against a throwaway copy of examples/invoices (see edit-loop.spec.ts for why it lives under examples/).
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { expectInApp, killTree, makeDemoCopy, openPanel, removeDir, startInspa } from "./helpers";

let tmp = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  tmp = makeDemoCopy(".e2e-design-");
  const started = await startInspa(tmp);
  inspa = started.child;
  // The editor directly; the canvas home view (#327) has its own spec.
  inspaUrl = new URL("/?view=editor", started.url).toString();
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (tmp) await removeDir(tmp);
  expect(tmp && existsSync(tmp), `temp dir ${tmp} should be removed`).toBeFalsy();
});

test.describe.configure({ mode: "serial" });

async function openDesign(page: Page) {
  await page.goto(inspaUrl);
  const app = page.frameLocator('iframe[title="Your app"]');
  const button = app.getByRole("button", { name: "New invoice" }).first();
  await expectInApp(page, () => expect(button).toBeVisible({ timeout: 30_000 }));
  // The overlay may still be connecting: click until the selection chip shows the button.
  await expect(async () => {
    await button.click();
    await expect(page.getByTestId("selection-chip")).toContainText("<Button>", { timeout: 1000 });
  }).toPass({ timeout: 30_000 });
  // Ink v8 (change list B8): the spacing handles are switched on from the Design tab's Layout section.
  await openPanel(page, "inspector");
  const handles = page.getByRole("button", { name: "Design Handles" });
  await handles.click();
  // Switching to the handles can drop the selection: select the button again, with the handles on.
  await expect(async () => {
    await button.click();
    await expect(page.getByTestId("selection-chip")).toContainText("<Button>", { timeout: 1000 });
  }).toPass({ timeout: 30_000 });
  await expect(page.getByRole("button", { name: "Design Handles" })).toHaveAttribute("aria-pressed", "true");
  return { app, button };
}

test("drag the padding handle → token label → Apply → the source changes", async ({ page }) => {
  test.setTimeout(150_000);
  const file = join(tmp, "src", "billing", "InvoicesPage.tsx");
  const before = readFileSync(file, "utf8");
  const useLine = before.split(/\r?\n/).findIndex((l) => l.includes("<Button>New invoice</Button>")) + 1;
  expect(useLine).toBeGreaterThan(0);

  const { app, button } = await openDesign(page);
  const knob = app.locator('[data-inspa-overlay="handle"][data-handle="padding-left"]');
  await expect(knob).toBeVisible();
  const box = (await knob.boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  const startPadding = await button.evaluate((el) => getComputedStyle(el).paddingLeft);
  expect(startPadding).toBe("16px"); // --space-4 in the demo's Button.css

  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 4, y, { steps: 2 });
  await page.mouse.move(x + 8, y, { steps: 2 });
  // While dragging: snapped to the next token, shown as token + px, previewed live.
  await expect(app.locator('[data-inspa-overlay="drag-label"]')).toHaveText("padding-left · --space-5 · 24px");
  await expect.poll(() => button.evaluate((el) => getComputedStyle(el).paddingLeft)).toBe("24px");
  await page.mouse.up();

  const pending = page.getByTestId("pending-changes");
  await expect(pending).toContainText("1 pending change");
  await expect(pending).toContainText(`<Button> InvoicesPage.tsx:${useLine}`);
  await expect(pending).toContainText("padding-left --space-5");
  // The selection stayed on the button (the click after the drag didn't reach the app).
  await expect(page.getByTestId("selection-chip")).toContainText(`InvoicesPage.tsx:${useLine}`);

  await page.getByRole("button", { name: "Apply changes" }).click();
  await expect(page.getByRole("status")).toHaveAttribute("data-state", "done", { timeout: 30_000 });
  await expect(pending).toBeHidden();
  await expect(page.getByTestId("edit-result")).toContainText("src/billing/InvoicesPage.tsx");

  const after = readFileSync(file, "utf8");
  expect(after.split(/\r?\n/)[useLine - 1]).toContain('style={{ paddingLeft: "var(--space-5)" }}');
  // Hot reload: the real code now renders the padding (the overlay dropped its inline preview first).
  // Under parallel load Vite can miss the hot update, so retry with an iframe reload (#298).
  await expectInApp(page, async () => {
    await expect.poll(() => button.evaluate((el) => (el as HTMLElement).style.paddingLeft), { timeout: 20_000 }).toBe(
      "var(--space-5)",
    );
    await expect.poll(() => button.evaluate((el) => getComputedStyle(el).paddingLeft), { timeout: 5_000 }).toBe("24px");
  }, 75_000);
});

test("#340: drag New invoice before Export → drop line → the JSX moves (no agent) → one History step → Undo", async ({ page }) => {
  test.setTimeout(150_000);
  const file = join(tmp, "src", "billing", "InvoicesPage.tsx");
  const original = readFileSync(file, "utf8");
  const order = (code: string) => code.indexOf(">New invoice</Button>") < code.indexOf(">Export</Button>");
  expect(order(original)).toBe(false);

  // The agent must not run for a move.
  const agentCalls: string[] = [];
  page.on("request", (req) => {
    if (/\/api\/(edit|variants)$/.test(new URL(req.url()).pathname) && req.method() === "POST") agentCalls.push(req.url());
  });

  const { app, button } = await openDesign(page);
  const exportButton = app.getByRole("button", { name: "Export" });
  const from = (await button.boundingBox())!;
  const to = (await exportButton.boundingBox())!;
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + from.width / 2 - 10, from.y + from.height / 2, { steps: 2 });
  await page.mouse.move(to.x + 4, to.y + to.height / 2, { steps: 4 });
  await expect(app.locator('[data-inspa-overlay="drop"]')).toBeVisible();
  await expect(app.locator('[data-inspa-overlay="drag-label"]')).toHaveText("move before <Button>");
  await page.mouse.up();

  // The source changes right away: the two lines swapped, nothing else.
  await expect.poll(() => order(readFileSync(file, "utf8")), { timeout: 30_000 }).toBe(true);
  const moved = readFileSync(file, "utf8");
  expect(moved.split("\n").sort()).toEqual(original.split("\n").sort());
  await expect(page.getByRole("status")).toHaveAttribute("data-state", "done", { timeout: 30_000 });
  await expect(page.getByRole("status")).toContainText("Move <Button> before <Button>");
  await expect(page.getByTestId("pending-changes")).toBeHidden();
  expect(agentCalls).toEqual([]);
  // Hot reload renders it (the overlay dropped its CSS order preview).
  await expectInApp(page, () =>
    expect.poll(async () => (await button.boundingBox())!.x < (await exportButton.boundingBox())!.x, { timeout: 20_000 }).toBe(true),
  );
  expect(await button.evaluate((el) => (el as HTMLElement).style.order)).toBe("");

  await openPanel(page, "history");
  await expect(page.getByTestId("history-step-2")).toContainText("Move <Button> before <Button>");

  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect.poll(() => readFileSync(file, "utf8"), { timeout: 60_000 }).toBe(original);
  await expectInApp(page, () =>
    expect.poll(async () => (await button.boundingBox())!.x > (await exportButton.boundingBox())!.x, { timeout: 20_000 }).toBe(true),
  );
});

test("#340: Ctrl+Alt+↓ on Export moves it after New invoice; Undo puts it back", async ({ page }) => {
  test.setTimeout(150_000);
  const file = join(tmp, "src", "billing", "InvoicesPage.tsx");
  const original = readFileSync(file, "utf8");
  const order = (code: string) => code.indexOf(">New invoice</Button>") < code.indexOf(">Export</Button>");
  expect(order(original)).toBe(false);

  const { app, button } = await openDesign(page);
  const exportButton = app.getByRole("button", { name: "Export" });
  const exportLine = original.split("\n").findIndex((l) => l.includes(">Export</Button>")) + 1;
  await expect(async () => {
    await exportButton.click();
    await expect(page.getByTestId("selection-chip")).toContainText(`InvoicesPage.tsx:${exportLine}`, { timeout: 1000 });
  }).toPass({ timeout: 30_000 });
  await exportButton.press("Control+Alt+ArrowDown");

  await expect.poll(() => order(readFileSync(file, "utf8")), { timeout: 30_000 }).toBe(true);
  await expect(page.getByRole("status")).toContainText("Move <Button> after <Button>");
  await expectInApp(page, () =>
    expect.poll(async () => (await button.boundingBox())!.x < (await exportButton.boundingBox())!.x, { timeout: 20_000 }).toBe(true),
  );

  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect.poll(() => readFileSync(file, "utf8"), { timeout: 60_000 }).toBe(original);
});

test("#523: a selection made in Select mode is dropped on the switch to Design (no outline, no handles)", async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto(inspaUrl);
  const app = page.frameLocator('iframe[title="Your app"]');
  const button = app.getByRole("button", { name: "New invoice" }).first();
  await expectInApp(page, () => expect(button).toBeVisible({ timeout: 30_000 }));
  const select = page.getByRole("button", { name: "Select", exact: true });
  await expect(select).toHaveAttribute("aria-pressed", "true");
  await expect(async () => {
    await button.click();
    await expect(page.getByTestId("selection-chip")).toContainText("<Button>", { timeout: 1000 });
  }).toPass({ timeout: 30_000 });

  // Ink v8 (B8): the handles are switched on from the Design tab's Layout section.
  await openPanel(page, "inspector");
  await page.getByRole("button", { name: "Design Handles" }).click();
  await expect(page.getByTestId("selection-chip")).toContainText("Click an element");
  // Nothing selected in the frame either: Design would draw its handles round a selection.
  await expect(app.locator('[data-inspa-overlay="handle"]').first()).toBeHidden();
  // A click in Design selects again, with handles.
  await button.click();
  await expect(page.getByTestId("selection-chip")).toContainText("<Button>");
  await expect(app.locator('[data-inspa-overlay="handle"][data-handle="padding-left"]')).toBeVisible();
  await expect(page.getByRole("button", { name: "Design Handles" })).toHaveAttribute("aria-pressed", "true");
});
