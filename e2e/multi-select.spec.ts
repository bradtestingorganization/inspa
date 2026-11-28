// E2E for multi-select (#257), with the fake agent: shift-click two Buttons in the demo → the chip
// says "2 elements" → one prompt → the source changes at BOTH call sites → History has ONE step.
// Their components (#1368): two Buttons, "Their components" → Button.tsx changes once.
// One call per file (#1367): elements in three files → three agent calls at the same time, one step;
// a file that fails is left unchanged and the designer keeps what landed or discards all.
import { type ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { expectInApp, killTree, makeDemoCopy, openChangeDetailsFirst, openPanel, removeDir, reveal, startInspa } from "./helpers";

let app = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

/** The fake agent waits this long in every call, so calls that run at the same time can be told from calls in a row. */
const FAKE_DELAY_MS = 1500;

// The tests share one demo copy and one design session, in order.
test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-multi-select-");
  const started = await startInspa(app, { INSPA_FAKE_DELAY_MS: String(FAKE_DELAY_MS) });
  inspa = started.child;
  // The editor directly; the canvas home view (#327) has its own spec.
  inspaUrl = new URL("/?view=editor", started.url).toString();
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

test("shift-select two Buttons → one prompt → one History step touching both call sites", async ({ page }) => {
  test.setTimeout(120_000);
  const rel = "src/billing/InvoicesPage.tsx";
  const file = join(app, rel);
  const lines = readFileSync(file, "utf8").split(/\r?\n/);
  const exportLine = lines.findIndex((l) => l.includes(">Export</Button>")) + 1;
  const newLine = lines.findIndex((l) => l.includes(">New invoice</Button>")) + 1;
  expect(exportLine).toBeGreaterThan(0);
  expect(newLine).toBeGreaterThan(0);
  const frame = page.frameLocator('iframe[title="Your app"]');
  const exportBtn = frame.getByRole("button", { name: "Export" }).first();
  const newBtn = frame.getByRole("button", { name: "New invoice" }).first();
  const chip = page.getByTestId("selection-chip");

  await test.step("click one Button, shift-click the other: both are selected and listed", async () => {
    await page.goto(inspaUrl);
    await expectInApp(page, () => expect(exportBtn).toBeVisible({ timeout: 30_000 }));
    await expect(async () => {
      await exportBtn.click();
      await expect(chip).toContainText(`InvoicesPage.tsx:${exportLine}`, { timeout: 1000 });
    }).toPass({ timeout: 30_000 });
    await newBtn.click({ modifiers: ["Shift"] });
    await expect(chip).toContainText("2 elements");
    const list = page.getByTestId("selection-list");
    await expect(list).toContainText(`InvoicesPage.tsx:${exportLine}`);
    await expect(list).toContainText(`InvoicesPage.tsx:${newLine}`);
    // The overlay outlines both (two visible solid selection boxes).
    await expect
      .poll(() =>
        frame
          .locator('[data-inspa-overlay="select"]')
          .evaluateAll((els) => els.filter((e) => (e as HTMLElement).style.display === "block").length),
      )
      .toBe(2);
  });

  await test.step("one prompt edits both call sites", async () => {
    await page.getByLabel("Describe the change").fill("make these match");
    await page.getByRole("button", { name: "Apply", exact: true }).click();
    await expect(page.getByRole("status").first()).toHaveAttribute("data-state", "done", { timeout: 30_000 });
    const after = readFileSync(file, "utf8").split(/\r?\n/);
    expect(after[exportLine - 1]).toContain('data-inspa-edit="a"');
    expect(after[newLine - 1]).toContain('data-inspa-edit="a"');
    // One prompt-thread entry (#256) for the whole multi-select edit, naming the other element.
    // It is the detail of its step's row in Changes (#1345); the row names the elements.
    await expect(page.getByTestId("thread-entry")).toHaveCount(1);
    await expect(page.getByTestId("history-step-1")).toContainText("+1 more");
  });

  await test.step("History has one step for it", async () => {
    await openPanel(page, "history");
    const step = page.getByTestId("history-step-1");
    await expect(step).toBeVisible({ timeout: 10_000 });
    await expect(step).toContainText("make these match");
    await expect(page.getByTestId("history-step-2")).toHaveCount(0);
  });

  await test.step("Esc clears the multi-selection", async () => {
    await openPanel(page, "prompt");
    await page.locator("body").press("Escape");
    await expect(chip).toContainText("Click an element");
  });
});

test("two Buttons, Their components: Button.tsx changes once and the call sites stay (#1368)", async ({ page }) => {
  test.setTimeout(120_000);
  const pageFile = join(app, "src/billing/InvoicesPage.tsx");
  const buttonFile = join(app, "src/components/Button.tsx");
  const pageBefore = readFileSync(pageFile, "utf8");
  expect(readFileSync(buttonFile, "utf8")).not.toContain("data-inspa-edit");
  const frame = page.frameLocator('iframe[title="Your app"]');
  const exportBtn = frame.getByRole("button", { name: "Export" }).first();
  const newBtn = frame.getByRole("button", { name: "New invoice" }).first();
  const chip = page.getByTestId("selection-chip");

  await page.goto(inspaUrl);
  await expectInApp(page, () => expect(exportBtn).toBeVisible({ timeout: 30_000 }));
  await expect(async () => {
    await exportBtn.click();
    await expect(chip).toContainText("InvoicesPage.tsx", { timeout: 1000 });
  }).toPass({ timeout: 30_000 });
  await newBtn.click({ modifiers: ["Shift"] });
  await expect(chip).toContainText("2 elements");

  await test.step("the scope pills show: these instances, or their components with how many uses change", async () => {
    const scope = page.getByTestId("scope-choice");
    await expect(scope.getByLabel(/These instances/)).toBeChecked();
    await expect(scope).toContainText("Their components (1 component, 4 uses)");
    // Both Buttons are in one file, so options are allowed for them.
    await expect(page.getByTestId("options-x3")).toBeEnabled();
    await scope.getByLabel(/Their components/).check({ force: true });
    await expect(page.getByTestId("scope-components-note")).toHaveText("Changes <Button> once, in its own file: 4 uses in your app change.");
    await reveal(page.getByTestId("preview-component"), "composer-more"); // Ink v8: under "More ways to ask"
    await expect(page.getByTestId("preview-component")).toBeVisible();
  });

  await test.step("one prompt edits the Button component once, not the two call sites", async () => {
    await page.getByLabel("Describe the change").fill("rounder corners");
    await page.getByRole("button", { name: "Apply", exact: true }).click();
    await openPanel(page, "history");
    const step = page.getByTestId("history-step-2");
    await expect(step).toBeVisible({ timeout: 30_000 });
    await expect(step).toContainText("rounder corners");
    await expect(step).toContainText("src/components/Button.tsx");
    await expect.poll(() => (readFileSync(buttonFile, "utf8").match(/data-inspa-edit="a"/g) ?? []).length).toBe(1);
    expect(readFileSync(pageFile, "utf8")).toBe(pageBefore);
    // Every Button on the page shows the change (the component itself changed).
    await expectInApp(page, () => expect(frame.locator('button[data-inspa-edit="a"]')).toHaveCount(2, { timeout: 15_000 }));
    await expect(page.getByTestId("history-step-3")).toHaveCount(0);
  });
});

test("elements in three files: three agent calls at the same time, one step; a failed file can be discarded (#1367)", async ({ page }) => {
  test.setTimeout(180_000);
  const files = ["src/components/StatusPill.tsx", "src/layout/PageHeader.tsx", "src/billing/InvoiceTable.tsx"];
  const read = () => files.map((f) => readFileSync(join(app, f), "utf8"));
  const frame = page.frameLocator('iframe[title="Your app"]');
  const pill = frame.locator(".pill").first();
  const title = frame.locator(".page-header__title");
  const subtitle = frame.locator(".page-header__subtitle");
  const customerHead = frame.getByRole("columnheader", { name: "Customer" });
  const dueHead = frame.getByRole("columnheader", { name: "Due" });
  const chip = page.getByTestId("selection-chip");
  const selectThree = async (first: typeof pill, ...rest: Array<typeof pill>) => {
    await expect(async () => {
      await first.click();
      await expect(chip).not.toContainText("Click an element", { timeout: 1000 });
      await expect(chip).not.toContainText("elements", { timeout: 1000 });
    }).toPass({ timeout: 30_000 });
    for (const el of rest) await el.click({ modifiers: ["Shift"] });
    await expect(chip).toContainText(`${rest.length + 1} elements`);
  };

  await page.goto(inspaUrl);
  await expectInApp(page, () => expect(pill).toBeVisible({ timeout: 30_000 }));
  await openPanel(page, "history");

  await test.step("each file gets its own agent call, and the running change shows them", async () => {
    await selectThree(title, customerHead, pill);
    // Three files: options need one file, and the control says so.
    await expect(page.getByTestId("options-x3")).toBeDisabled();
    await expect(page.getByTestId("options-x3")).toHaveAttribute("title", /Options need every selected element in one file; these are in 3 files/);
    await page.getByLabel("Describe the change").fill("make these match");
    await page.getByRole("button", { name: "Apply", exact: true }).click();
    const groups = page.getByTestId("thread-group");
    await expect(groups).toHaveCount(3, { timeout: 15_000 });
    for (const name of ["StatusPill.tsx", "PageHeader.tsx", "InvoiceTable.tsx"]) await expect(page.getByTestId("thread-groups")).toContainText(name);
  });

  await test.step("they land as one step, in about the time of one call", async () => {
    const step = page.getByTestId("history-step-3").first();
    await expect(step).toBeVisible({ timeout: 30_000 });
    for (const src of read()) expect(src).toContain('data-inspa-edit="a"');
    await expect(page.getByTestId("history-step-4")).toHaveCount(0);
    // Three calls of 1.5 s each ran at the same time: about 3 s of waiting was saved.
    await openChangeDetailsFirst(page, 3); // Ink v8: the timing is behind the change's Details
    const group = page.getByTestId("history-timing-group-3").first();
    await expect(group).toContainText("3 runs at the same time for 3 elements");
    const saved = Number(/([\d.]+) s saved/.exec((await group.textContent()) ?? "")?.[1] ?? 0);
    expect(saved).toBeGreaterThanOrEqual((FAKE_DELAY_MS / 1000) * 1.5);
    await expect(page.getByTestId("history-timing-calls-3").first().getByRole("listitem")).toHaveCount(3);
    await page.locator("body").press("Escape");
  });

  await test.step("a file whose call fails is left unchanged; Discard all undoes what the others landed", async () => {
    const before = read();
    await selectThree(subtitle, dueHead, pill);
    await page.getByLabel("Describe the change").fill("make these match fake:stuck:src/components/StatusPill.tsx");
    await page.getByRole("button", { name: "Apply", exact: true }).click();
    const partial = page.getByTestId("thread-partial");
    await expect(partial).toBeVisible({ timeout: 30_000 });
    await expect(partial).toContainText("2 of 3 files changed. Left unchanged: StatusPill.tsx.");
    await expect(partial).toContainText("could not be made inside src/components/StatusPill.tsx");
    const landed = read();
    expect(landed[0]).toBe(before[0]); // StatusPill.tsx: untouched
    expect(landed[1]).not.toBe(before[1]);
    expect(landed[2]).not.toBe(before[2]);
    await expect(page.getByTestId("history-step-4").first()).toBeVisible();
    await page.getByTestId("partial-discard").click();
    await expect.poll(() => read().join("\n") === before.join("\n"), { timeout: 15_000 }).toBe(true);
    await expect(page.getByTestId("partial-discard")).toHaveCount(0);
  });
});
