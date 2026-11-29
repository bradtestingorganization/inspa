// E2E for Settings (#524), with the fake agent: open Settings → set the options model to sonnet →
// 3 options → every tile says it ran on sonnet (the fake agent records the model, ignores it) →
// reload → the setting is still there, from .inspa/settings.json.
import { type ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { expectInApp, killTree, makeDemoCopy, removeDir, selectInApp, startInspa } from "./helpers";

let app = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-settings-");
  const started = await startInspa(app);
  inspa = started.child;
  inspaUrl = new URL("/?view=editor", started.url).toString();
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

test("Settings → options model sonnet → 3 options show sonnet → reload keeps it", async ({ page }) => {
  test.setTimeout(300_000);
  const frame = page.frameLocator('iframe[title="Your app"]');
  const target = frame.getByRole("columnheader", { name: "Customer" });
  const slug = "bolder-header";
  const board = page.getByTestId("board-view");

  await page.goto(inspaUrl);
  await expectInApp(page, () => expect(target).toBeVisible({ timeout: 30_000 }));

  await test.step("open Settings from the top bar and set the options model", async () => {
    await page.getByTestId("settings-open").click();
    const sheet = page.getByTestId("settings-sheet");
    await expect(sheet).toBeVisible();
    await expect(sheet.getByTestId("settings-env-provider")).toContainText("INSPA_AGENT=fake");
    // #278: this server has no /api/workspaces (404), so no Client section and no client in the crumb.
    await expect(sheet.getByTestId("settings-client")).toHaveCount(0);
    await expect(page.getByTestId("client-name")).toHaveCount(0);
    await sheet.getByTestId("settings-optionsModel").selectOption("sonnet");
    await expect(sheet.getByTestId("settings-optionsModel-effective")).toHaveText("sonnet");
    await expect(sheet.getByTestId("settings-model-effective")).toHaveText("default");
    expect(JSON.parse(readFileSync(join(app, ".inspa", "settings.json"), "utf8"))).toMatchObject({ optionsModel: "sonnet" });
    await sheet.getByRole("button", { name: "Close" }).click();
    await expect(sheet).toHaveCount(0);
  });

  await test.step("3 options: each tile says sonnet, with its time", async () => {
    await selectInApp(page, target, "<InvoiceTable>");
    await page.getByLabel("Describe the change").fill("Bolder header, give me 3 options");
    await page.getByRole("button", { name: "Create 3" }).click();
    for (const l of ["a", "b", "c"]) {
      await expect(board.getByTestId(`variant-${slug}-${l}`)).toBeVisible({ timeout: 150_000 });
      await expect(board.getByTestId(`run-${slug}-${l}`)).toHaveText(new RegExp(`^${l.toUpperCase()} · sonnet · \\d+s$`));
    }
  });

  await test.step("reload: Settings still says sonnet (⌘K opens it too)", async () => {
    await page.reload();
    await expect(page.getByTestId("settings-open")).toBeVisible({ timeout: 30_000 });
    await page.keyboard.press("ControlOrMeta+k");
    const palette = page.getByTestId("command-palette");
    await palette.getByLabel("Ask, find or run a command").fill("Settings");
    await palette.getByRole("option", { name: /^Settings/ }).click();
    const sheet = page.getByTestId("settings-sheet");
    await expect(sheet.getByTestId("settings-optionsModel")).toHaveValue("sonnet");
    await expect(sheet.getByTestId("settings-optionsModel-effective")).toHaveText("sonnet");
  });
});
