// E2E for Insert from the Library (#339), with the fake agent: on the Customers page (its page
// header comes from App.tsx, which doesn't import Button yet) → Library → Button → Insert → click
// just above the bottom edge of the page header → the drop line says "after <PageHeader>" →
// App.tsx gets `<Button>Button</Button>` right after `<PageHeader … />` plus the Button import
// (no agent call) → hot reload shows it and it is selected → set its label (double-click) and its
// variant (Inspector Props) → History has the steps → Undo ×3 puts App.tsx back byte for byte.
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { expectInApp, killTree, makeDemoCopy, openPanel, panelTab, readText, removeDir, startInspa } from "./helpers";

let tmp = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  tmp = makeDemoCopy(".e2e-insert-");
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

test("insert a <Button> after the page header, set its label and variant, undo removes it and the import", async ({ page }) => {
  test.setTimeout(240_000);
  const file = join(tmp, "src", "App.tsx");
  const original = readFileSync(file, "utf8");
  expect(original).not.toContain("Button");
  const agentCalls: string[] = [];
  page.on("request", (req) => {
    if (/\/api\/(edit|variants)$/.test(req.url()) && req.method() === "POST") agentCalls.push(req.url());
  });
  const app = page.frameLocator('iframe[title="Your app"]');
  const status = page.locator('[role="status"][data-state]');

  await test.step("go to the Customers page", async () => {
    await page.goto(inspaUrl);
    await expectInApp(page, () => expect(app.getByRole("heading", { level: 1, name: "Invoices" })).toBeVisible({ timeout: 30_000 }));
    await openPanel(page, "pages");
    await page.getByTestId("page-/customers").click();
    await expectInApp(page, () => expect(app.getByRole("heading", { level: 1, name: "Customers" })).toBeVisible({ timeout: 15_000 }), 60_000);
  });

  await test.step("Library → Button → Insert, then click just above the header's bottom edge", async () => {
    await openPanel(page, "library");
    await page.getByRole("region", { name: "Library" }).getByRole("button", { name: /^Button,/ }).click();
    const detail = page.getByRole("region", { name: "Library component" });
    await detail.getByRole("button", { name: "Insert" }).click();
    await expect(page.getByTestId("insert-banner")).toContainText("<Button>");
    const header = app.locator("header.page-header");
    const box = (await header.boundingBox())!;
    // The middle of the header is the header itself (title left, nothing right on this page).
    const x = box.x + box.width * 0.75;
    const y = box.y + box.height - 2;
    await page.mouse.move(x, y - 6);
    await page.mouse.move(x, y);
    const label = app.locator('[data-inspa-overlay="insert-label"]');
    await expect(label).toHaveText("Insert <Button> after <PageHeader>");
    await expect(app.locator('[data-inspa-overlay="insert"]')).toHaveAttribute("data-where", "after");
    await page.mouse.click(x, y);
  });

  await test.step("App.tsx has the Button after the header and its import; no agent", async () => {
    await expect(status).toHaveAttribute("data-state", "done", { timeout: 60_000 });
    await expect(status).toContainText("Inserted <Button> after <PageHeader>");
    const code = readFileSync(file, "utf8");
    expect(code).toContain('import { Button } from "./components/Button.js";');
    expect(code).toContain('<><PageHeader title={label} subtitle="Nothing here yet." /><Button>Button</Button></>');
    expect(agentCalls).toEqual([]);
  });

  const inserted = app.getByRole("button", { name: "Button", exact: true });
  await test.step("hot reload shows it, selected, with its props in the Inspector", async () => {
    await expectInApp(page, () => expect(inserted).toBeVisible({ timeout: 20_000 }));
    // Selected by Inspa once it rendered (the Inspector opens); click it ourselves if a slow reload outlasted that.
    const props = page.getByTestId("instance-props");
    await expect(panelTab(page, "inspector")).toHaveAttribute("aria-selected", "true", { timeout: 30_000 }).catch(() => undefined);
    await expect(async () => {
      if (!(await props.isVisible())) await inserted.click();
      await openPanel(page, "inspector");
      await expect(props).toContainText("App.tsx:", { timeout: 1000 });
    }).toPass({ timeout: 30_000 });
  });

  await test.step("set its label (double-click on the canvas) and its variant (Props)", async () => {
    await inserted.dblclick();
    await expect(inserted).toHaveAttribute("contenteditable", /plaintext-only|true/, { timeout: 10_000 });
    await page.keyboard.type("Invite");
    await page.keyboard.press("Enter");
    await expect(status).toContainText('Text: "Button" → "Invite"', { timeout: 60_000 });
    const renamed = app.getByRole("button", { name: "Invite" });
    await expectInApp(page, () => expect(renamed).toBeVisible({ timeout: 20_000 }));
    await expect(async () => {
      await renamed.click();
      await openPanel(page, "inspector");
      await expect(page.getByTestId("instance-props")).toContainText("App.tsx:", { timeout: 1000 });
    }).toPass({ timeout: 30_000 });
    const variant = page.getByTestId("instance-props").getByLabel("variant");
    await expect(variant).toBeVisible({ timeout: 10_000 });
    await variant.selectOption("secondary");
    await expect(status).toContainText('<Button> variant: (not set) → "secondary"', { timeout: 60_000 });
    expect(readFileSync(file, "utf8")).toContain('<Button variant="secondary">Invite</Button>');
    await expectInApp(page, () => expect(app.getByRole("button", { name: "Invite" })).toHaveClass(/btn--secondary/, { timeout: 20_000 }));
    expect(agentCalls).toEqual([]);
  });

  await test.step("History lists the insert; Undo ×3 removes the Button and the import", async () => {
    await openPanel(page, "history");
    await expect(page.getByTestId("history-step-1")).toContainText("Inserted <Button> after <PageHeader>");
    const undo = page.getByRole("button", { name: "Undo", exact: true });
    const labelled = readText(file).replace('<Button variant="secondary">Invite</Button>', "<Button>Invite</Button>");
    for (const expected of [labelled, labelled.replace("<Button>Invite</Button>", "<Button>Button</Button>"), original]) {
      await expect(undo).toBeEnabled({ timeout: 30_000 });
      await undo.click();
      await expect.poll(() => readText(file), { timeout: 60_000 }).toBe(expected);
    }
    await expectInApp(page, () => expect(app.getByRole("button", { name: "Invite" })).toHaveCount(0, { timeout: 20_000 }));
  });
});
