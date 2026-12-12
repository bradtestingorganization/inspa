// Playwright project `editor-client`: client workspaces in the new editor (#278, master doc › PANEL-Actions P2-4, E07
// SH-9) on the demo, behind `?editor=2`:
//   1. No client workspaces (#1014: the daemon answers 200 with an empty list): the project island shows only the
//      project, and its popover no client.
//   2. Under a client (the route answered here, as the engine will): "Acme · Invoices" on the island, the client
//      truncated at 120 px so the project's name keeps its 180 px, and the client's agent and house rules at the top
//      of the project popover. No key is ever shown.
import type { ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";
let cfg = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-editor-client-");
  seedWorkspace(app);
  // #1014: client workspaces are per user; an empty config folder of its own, so the user's own clients never show.
  cfg = mkdtempSync(join(tmpdir(), "inspa-e2e-client-cfg-"));
  const started = await startInspa(app, { INSPA_CONFIG_DIR: cfg });
  inspa = started.child;
  baseUrl = started.url;
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  if (cfg) rmSync(cfg, { recursive: true, force: true });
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

test("no client workspaces: the island shows just the project, and its popover no client", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const answered = page.waitForResponse((r) => r.url().endsWith("/api/workspaces"), { timeout: 30_000 });
  await open(page);
  // #1014 (audit #1156): 200 with an empty list, never a 404 and its red console error.
  const res = await answered;
  expect(res.status()).toBe(200);
  expect(await res.json()).toEqual({ current: null, workspaces: [] });
  const name = page.getByTestId("editor-project");
  await expect(name.locator("b")).not.toHaveText("This project");
  await expect(page.getByTestId("editor-client")).toHaveCount(0);
  await name.click();
  // V3-05: the name opens the project menu; Open project… opens the project's facts, its client and Switch to.
  await page.getByTestId("project-menu-open").click();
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
  // V3-05: the name opens the project menu; Open project… opens the project's facts, its client and Switch to.
  await page.getByTestId("project-menu-open").click();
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

/**
 * Clients the engine keeps (the contract on #278): GET lists them, POST /current puts the project under one or none.
 * Starts under none.
 */
async function clientsRoute(page: Page) {
  const state: { current: string | null; posted: Array<string | null> } = {
    current: null,
    posted: [],
  };
  const body = () => ({
    current: state.current,
    workspaces: [
      {
        id: "acme",
        name: "Acme",
        provider: "claude",
        model: "opus",
        rulesSummary: "Visual only; no new colours",
      },
      { id: "globex", name: "Globex" },
    ],
  });
  await page.route("**/api/workspaces", (route) => route.fulfill({ json: body() }));
  await page.route("**/api/workspaces/current", (route) => {
    const { id } = route.request().postDataJSON() as { id: string | null };
    state.current = id;
    state.posted.push(id);
    return route.fulfill({ json: body() });
  });
  return state;
}

async function openAgents(page: Page) {
  await page.keyboard.press("ControlOrMeta+Comma");
  await expect(page.getByRole("dialog", { name: "Settings" })).toBeVisible();
  await page.getByTestId("editor-settings-tab-agents").click();
  return page.getByTestId("editor-settings-agents");
}

test("Settings without workspaces (an empty list): no Client section, the agents stay yours", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await open(page);
  const agents = await openAgents(page);
  await expect(agents.getByRole("radiogroup", { name: "Default agent" })).toBeVisible();
  await expect(page.getByTestId("editor-settings-client")).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("Settings › Agents › Client: pick a client, its agent and rules are set by it, None gives them back", async ({ page }) => {
  const state = await clientsRoute(page);
  await open(page);
  const agents = await openAgents(page);
  const section = page.getByTestId("editor-settings-client");
  await expect(section.getByRole("radio")).toHaveText(["Acme", "Globex", /None \(this project's own settings\)/]);
  await expect(page.getByTestId("editor-settings-client-none")).toHaveAttribute("aria-checked", "true");

  await page.getByTestId("editor-settings-client-acme").click();
  await expect(page.getByTestId("editor-settings-client-acme")).toHaveAttribute("aria-checked", "true");
  expect(state.posted).toEqual(["acme"]);
  const set = page.getByTestId("editor-settings-client-set");
  await expect(set).toContainText("claude · opus");
  await expect(set).toContainText("Visual only; no new colours");
  await expect(set).toContainText("Set by Acme");
  await expect(page.getByTestId("editor-settings-agents-note")).toContainText("Set by Acme");
  for (const row of await agents.getByRole("radiogroup", { name: "Default agent" }).getByRole("radio").all()) {
    await expect(row).toHaveAttribute("aria-disabled", "true");
  }
  await expect(page.getByTestId("editor-client")).toHaveText("Acme");

  await page.getByTestId("editor-settings-client-none").click();
  await expect(page.getByTestId("editor-settings-client-none")).toHaveAttribute("aria-checked", "true");
  expect(state.posted).toEqual(["acme", null]);
  await expect(page.getByTestId("editor-settings-client-set")).toHaveCount(0);
  await expect(page.getByTestId("editor-client")).toHaveCount(0);
  await expect(page.getByTestId("editor-settings-agents-note")).not.toContainText("Set by");
});

for (const scheme of ["light", "dark"] as const) {
  test(`polish: Settings › Agents under a client, ${scheme}`, async ({ page }, info) => {
    await page.emulateMedia({ colorScheme: scheme });
    await clientsRoute(page);
    await open(page);
    await openAgents(page);
    await page.getByTestId("editor-settings-client-acme").click();
    await expect(page.getByTestId("editor-settings-client-set")).toBeVisible();
    await page.waitForTimeout(400);
    await page.getByRole("dialog", { name: "Settings" }).screenshot({ path: info.outputPath(`settings-client-${scheme}.png`) });
  });
}

for (const scheme of ["light", "dark"] as const) {
  test(`polish: the island and project popover under a client, ${scheme}`, async ({ page }, info) => {
    await page.emulateMedia({ colorScheme: scheme });
    await underClient(page, "Acme");
    await open(page);
    await expect(page.getByTestId("editor-client")).toHaveText("Acme");
    await page.getByTestId("editor-project").click();
    await page.getByTestId("project-menu-open").click();
    await expect(page.getByTestId("editor-project-client")).toBeVisible();
    await page.waitForTimeout(400);
    await page.screenshot({ path: info.outputPath(`client-popover-${scheme}.png`), clip: { x: 0, y: 0, width: 560, height: 520 } });
  });
}
