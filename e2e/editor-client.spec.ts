// Playwright project `editor-client`: client workspaces in the new editor (#278, master doc › PANEL-Actions P2-4, E07
// SH-9) on the demo, behind `?editor=2`:
//   1. Today's daemon has no /api/workspaces: the project island shows only the project, and its popover no client.
//   2. Under a client (the route answered here, as the engine will): "Acme · Invoices" on the island, the client
//      truncated at 120 px so the project's name keeps its 180 px, and the client's agent and house rules at the top
//      of the project popover. No key is ever shown.
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-editor-client-");
  seedWorkspace(app);
  const started = await startInspa(app);
  inspa = started.child;
  baseUrl = started.url;
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

async function box(target: Locator) {
  const b = await target.boundingBox();
  if (!b) throw new Error("no box");
  return b;
}

async function open(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL("/?editor=2", baseUrl).toString());
  await expect(page.getByTestId("editor")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("editor-app-state")).toHaveText("Running", { timeout: 30_000 });
}

/** What the engine will answer once it keeps clients (the contract on #278); never a key. */
function underClient(page: Page, name: string) {
  return page.route("**/api/workspaces", (route) =>
    route.fulfill({
      json: {
        current: "acme",
        workspaces: [{ id: "acme", name, provider: "claude", model: "opus", rulesSummary: "Visual only; no new colours" }],
      },
    }),
  );
}

test("today's daemon has no workspaces: the island shows just the project, and its popover no client", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const answered = page.waitForResponse((r) => r.url().endsWith("/api/workspaces"), { timeout: 30_000 });
  await open(page);
  expect((await answered).status()).toBe(404);
  const name = page.getByTestId("editor-project");
  await expect(name.locator("b")).not.toHaveText("This project");
  await expect(page.getByTestId("editor-client")).toHaveCount(0);
  await name.click();
  await expect(page.getByTestId("editor-project-pop")).toBeVisible();
  await expect(page.getByTestId("editor-project-client")).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("under a client: its name in front of the project, and its agent and rules in the popover", async ({ page }) => {
  await underClient(page, "Acme");
  await open(page);
  const name = page.getByTestId("editor-project");
  await expect(page.getByTestId("editor-client")).toHaveText("Acme");
  const project = (await name.locator("b").textContent()) ?? "";
  await expect(name).toHaveAttribute("data-tip", `Acme · ${project}`);
  await name.click();
  const client = page.getByTestId("editor-project-client");
  await expect(client).toContainText("Acme");
  await expect(client).toContainText("claude · opus");
  await expect(client).toContainText("Visual only; no new colours");
});

test("a long client name truncates at 120 px and never pushes the project's name out", async ({ page }) => {
  await underClient(page, "Acme Holdings International Group");
  await open(page);
  await expect(page.getByTestId("editor-client")).toHaveText("Acme Holdings International Group");
  expect((await box(page.getByTestId("editor-client"))).width).toBeLessThanOrEqual(120);
  const b = page.getByTestId("editor-project").locator("b");
  const fits = await b.evaluate((el) => el.scrollWidth <= el.clientWidth);
  expect(fits, "the project's name is not cut").toBe(true);
});

for (const scheme of ["light", "dark"] as const) {
  test(`polish: the island and project popover under a client, ${scheme}`, async ({ page }, info) => {
    await page.emulateMedia({ colorScheme: scheme });
    await underClient(page, "Acme");
    await open(page);
    await expect(page.getByTestId("editor-client")).toHaveText("Acme");
    await page.getByTestId("editor-project").click();
    await expect(page.getByTestId("editor-project-client")).toBeVisible();
    await page.waitForTimeout(400);
    await page.screenshot({ path: info.outputPath(`client-popover-${scheme}.png`), clip: { x: 0, y: 0, width: 560, height: 520 } });
  });
}
