// E2E for the command palette (#270): select → prompt → the fake agent edits the file, then
// focus the app iframe, ⌘/Ctrl+K (forwarded by the overlay) → type "undo" → Enter → the
// step is undone and the file is back. Also ⌘/Ctrl+= zooms from inside the iframe.
import { type ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { expectInApp, killTree, makeDemoCopy, readText, removeDir, startInspa } from "./helpers";

let tmp = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

// Both tests edit the same file of one demo copy through one server: one at a time.
test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  test.setTimeout(120_000);
  tmp = makeDemoCopy(".e2e-palette-");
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

test("⌘K → undo → the last step is undone", async ({ page }) => {
  test.setTimeout(150_000);
  const file = join(tmp, "src", "billing", "InvoiceTable.tsx");
  const before = readFileSync(file, "utf8");

  await page.goto(inspaUrl);
  const app = page.frameLocator('iframe[title="Your app"]');
  const target = app.getByRole("table").getByRole("columnheader", { name: "Customer" });
  await expectInApp(page, () => expect(target).toBeVisible({ timeout: 30_000 }));
  await expect(page.getByRole("button", { name: "Select", exact: true })).toHaveAttribute("aria-pressed", "true");
  await target.click();
  await expect(page.getByTestId("selection-chip")).toContainText("<InvoiceTable>");

  await page.getByLabel("Describe the change").fill("make the table stand out");
  await page.getByLabel("Describe the change").press("ControlOrMeta+Enter");
  await expect(page.locator('[role="status"][data-state]').first()).toHaveAttribute("data-state", "done", { timeout: 30_000 });
  await expect.poll(() => readFileSync(file, "utf8")).not.toBe(before);

  // Focus inside the app: the overlay forwards the shortcuts to the UI.
  await target.click();
  await page.keyboard.press("ControlOrMeta+=");
  await expect(page.getByTestId("zoom-value")).toHaveText("125%");
  await page.keyboard.press("ControlOrMeta+0");
  await expect(page.getByTestId("zoom-value")).toHaveText("100%");

  await page.keyboard.press("ControlOrMeta+k");
  const palette = page.getByTestId("command-palette");
  await expect(palette).toBeVisible();
  await page.keyboard.type("undo");
  await expect(palette.getByRole("option", { selected: true })).toContainText("Undo");
  await page.keyboard.press("Enter");
  await expect(palette).toBeHidden();
  await expect.poll(() => readText(file), { timeout: 60_000 }).toBe(before);
});

// The omnibar (#1357, ui-revamp §11.1 to §11.3): the palette with the breadcrumb as chips, Ask and
// Ticket as its two fixed rows, Find, the prefixes, and Tab asking the agent through the composer's path.
test("the omnibar: / opens it, chips widen with Backspace, Find and prefixes narrow, Tab asks the agent", async ({ page }) => {
  test.setTimeout(150_000);
  const file = join(tmp, "src", "billing", "InvoiceTable.tsx");
  const before = readFileSync(file, "utf8");
  const omnibar = page.getByTestId("command-palette");
  const chips = omnibar.getByTestId("omnibar-chips").getByRole("button");
  const highlighted = omnibar.getByRole("option", { selected: true });

  await page.goto(inspaUrl);
  const app = page.frameLocator('iframe[title="Your app"]');
  const target = app.getByRole("table").getByRole("columnheader", { name: "Customer" });
  await expectInApp(page, () => expect(target).toBeVisible({ timeout: 30_000 }));
  await target.click();
  await expect(page.getByTestId("selection-chip")).toContainText("<InvoiceTable>");

  await test.step("/ from the canvas opens it on the element: session / screen / element, as in the top bar", async () => {
    await page.keyboard.press("/");
    await expect(omnibar).toBeVisible();
    await expect(chips).toHaveCount(3);
    await expect(chips.nth(0)).toHaveText(await page.getByTestId("session-name").innerText());
    await expect(chips.nth(1)).toContainText("/invoices");
    await expect(chips.nth(2)).toContainText("<InvoiceTable>");
    await expect(omnibar.getByRole("option").nth(0)).toContainText("Ask the agent");
    await expect(omnibar.getByRole("option").nth(1)).toContainText("Create a ticket from this selection…");
    // Tickets (#1359): row 2 is live; it opens the ticket draft (tickets.spec.ts).
    await expect(omnibar.getByRole("option").nth(1)).not.toHaveAttribute("aria-disabled", "true");
  });

  await test.step("Backspace in the empty field widens to the screen, then the session", async () => {
    await page.keyboard.press("Backspace");
    await expect(chips).toHaveCount(2);
    await expect(omnibar.getByRole("combobox")).toHaveAttribute("placeholder", /Describe a change to \/invoices/);
    await chips.nth(1).click();
    await expect(chips).toHaveCount(1);
    await expect(omnibar.getByRole("combobox")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(omnibar).toBeHidden();
  });

  await test.step("Find: a layer, and @ for components only; > for commands only", async () => {
    await page.keyboard.press("ControlOrMeta+k");
    await expect(chips).toHaveCount(3);
    await page.keyboard.type("@invoicetable");
    await expect(highlighted).toContainText("Open component InvoiceTable");
    // A component is not a command, and a command is not a component: with nothing left, Enter would ask.
    await omnibar.getByRole("combobox").fill(">open component");
    await expect(highlighted).toContainText("Ask the agent");
    await expect(omnibar.getByTestId("omnibar-section-find")).toHaveCount(0);
    await omnibar.getByRole("combobox").fill("@undo");
    await expect(highlighted).toContainText("Ask the agent");
    await omnibar.getByRole("combobox").fill(">undo");
    await expect(highlighted).toContainText("Undo");
    await omnibar.getByRole("combobox").fill("New invoice");
    await expect(omnibar.getByTestId("omnibar-section-find")).toBeVisible();
    await expect(omnibar.getByRole("option", { name: /New invoice.*Layers/ }).first()).toBeVisible();
  });

  await test.step("Tab asks the agent with the text as typed: the edit lands as the composer's would", async () => {
    await omnibar.getByRole("combobox").fill("undo the plain header: make it stand out");
    await expect(omnibar.getByRole("option").nth(0)).toContainText('Ask the agent: "undo the plain header: make it stand out"');
    await page.keyboard.press("Tab");
    await expect(omnibar).toBeHidden();
    await expect(page.locator('[role="status"][data-state]').first()).toHaveAttribute("data-state", "done", { timeout: 30_000 });
    await expect.poll(() => readFileSync(file, "utf8")).not.toBe(before);
  });

  await test.step("the prompt is under Recent the next time, with nothing typed", async () => {
    await page.keyboard.press("ControlOrMeta+k");
    await expect(omnibar.getByTestId("omnibar-section-recent")).toBeVisible();
    await expect(omnibar.getByRole("option", { name: /undo the plain header: make it stand out/ })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(omnibar).toBeHidden();
  });
});
