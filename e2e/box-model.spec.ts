// Playwright project `box-model` (derived from this file, see e2e/projects.mjs): box-model diagram (#311): New invoice → padding-left side → --space-5 → Apply changes only that side; starts `inspa` itself
//
// E2E for the box-model diagram (#311, v3 criterion 7), with the fake agent: select the demo's
// "New invoice" button (padding var(--space-2) var(--space-4) = 8px 16px) → Inspector → Layout's
// box-model diagram labels each padding side with its token → click the left padding side → pick
// --space-5 → it previews live → Apply styles → only padding-left changes in the source (and on the
// page after hot reload) → Undo puts the file back.
//
// Runs against a throwaway copy of examples/invoices (see edit-loop.spec.ts for why it lives under examples/).
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { APP_FRAME, expectInApp, git, killTree, makeDemoCopy, openPanel, pickInkSelect, readText, removeDir, selectInApp, startInspa } from "./helpers";

let app = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-box-model-");
  const started = await startInspa(app);
  inspa = started.child;
  inspaUrl = new URL("/?view=editor", started.url).toString();
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

test("box model: padding-left side → --space-5 → Apply → only that side changes → Undo", async ({ page }) => {
  test.setTimeout(150_000);
  const file = join(app, "src", "billing", "InvoicesPage.tsx");
  const original = readFileSync(file, "utf8");
  const line = original.split("\n").findIndex((l) => l.includes("<Button>New invoice</Button>")) + 1;
  expect(line).toBeGreaterThan(0);
  const frame = page.frameLocator(APP_FRAME);
  const button = frame.getByRole("button", { name: "New invoice" }).first();
  const panel = page.getByRole("complementary", { name: "Inspector" });
  const box = panel.getByTestId("box-model");
  const padding = () =>
    button.evaluate((el) => {
      const s = getComputedStyle(el);
      return `${s.paddingTop} ${s.paddingRight} ${s.paddingBottom} ${s.paddingLeft}`;
    });

  await test.step("select New invoice: the diagram labels each padding side with its token", async () => {
    await page.goto(inspaUrl);
    await expectInApp(page, () => expect(button).toBeVisible({ timeout: 30_000 }));
    // The selection chip is on the Prompt tab: select there, then open the Inspector.
    await selectInApp(page, button, `InvoicesPage.tsx:${line}`);
    await openPanel(page, "inspector");
    await expect(box).toBeVisible();
    await expect(box.getByTestId("box-padding-top")).toHaveText("space-2");
    await expect(box.getByTestId("box-padding-right")).toHaveText("space-4");
    await expect(box.getByTestId("box-padding-bottom")).toHaveText("space-2");
    await expect(box.getByTestId("box-padding-left")).toHaveText("space-4");
    expect(await padding()).toBe("8px 16px 8px 16px");
  });

  await test.step("click the left side, pick --space-5: only padding-left previews", async () => {
    await box.getByTestId("box-padding-left").click();
    await pickInkSelect(panel, "Token for padding left", "--space-5");
    await expect(box.getByTestId("box-padding-left")).toHaveText("space-5");
    await expect(box.getByTestId("box-padding-top")).toHaveText("space-2");
    await expect(box.getByTestId("box-padding-right")).toHaveText("space-4");
    await expect(page.getByTestId("inspector-pending")).toHaveText("1 change previewing");
    await expect.poll(padding).toBe("8px 16px 8px 24px");
    expect(git(app, "status", "--porcelain")).toBe("");
  });

  await test.step("Apply styles → one line of the source changes, with only the left side new", async () => {
    await panel.getByRole("button", { name: "Apply styles" }).click();
    await expect(page.getByRole("status").first()).toHaveAttribute("data-state", "done", { timeout: 60_000 });
    expect(git(app, "status", "--porcelain").split("\n").map((l) => l.trim())).toEqual(["M src/billing/InvoicesPage.tsx"]);
    const before = original.split("\n");
    const after = readText(file).split("\n");
    expect(after).toHaveLength(before.length);
    const changed = after.flatMap((l, i) => (l === before[i] ? [] : [i + 1]));
    expect(changed).toEqual([line]);
    const edited = after[line - 1]!;
    // Top, right and bottom keep their values (8px 16px 8px); only the left side is the new token.
    expect(edited).toContain('padding: "8px 16px 8px var(--space-5)"');
    await expect(button).not.toHaveAttribute("data-inspa-preview", { timeout: 10_000 });
    await expectInApp(page, () => expect.poll(padding, { timeout: 20_000 }).toBe("8px 16px 8px 24px"), 75_000);
  });

  await test.step("Undo → the file is back", async () => {
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    await expect.poll(() => readText(file), { timeout: 60_000 }).toBe(original);
    await expectInApp(page, () => expect.poll(padding, { timeout: 20_000 }).toBe("8px 16px 8px 16px"), 75_000);
  });
});
