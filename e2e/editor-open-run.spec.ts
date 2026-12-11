// Playwright project `editor-open-run` (derived from this file, see e2e/projects.mjs): a prompt with nothing selected
// (#1134, the editor half of open runs; engine #1133; master doc › V3-08 composer, V3-09 Runs), on examples/ledgerly
// with two screens (Dashboard, Invoices):
//   1. Nothing selected, the placeholder says the agent finds where; a prompt and Enter start a run: one `POST /api/edit`
//      with target kind `open`, the canvas's screens and no selection, and no refusal card.
//   2. The run card's first step is the agent's plan (the screen and the file), and the planned screen wears the aura;
//      the screen's name on the card takes the camera there. The run lands, having edited the planned file.
//   3. A screen focused with F, nothing else selected: the prompt goes to that screen, not open.
//   5. A fresh links-only copy (Ledgerly, `/api/routes` router "links"; #1224 folded in), nothing selected: "Make the
//      overdue rows louder" starts an open run that lands, with no routes refusal card.
//   6. #1270 AC1: a copy whose sidebar links nowhere (no routes at all): the same open run lands.
// Screenshots (composer empty, run card with the plan, light and dark) go to the test's output folder (the polish pass).
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

const WORKSPACE = {
  schemaVersion: 2,
  screens: [
    { id: "s1", route: "/dashboard", label: "Dashboard", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 },
    { id: "s2", route: "/invoices", label: "Invoices", viewport: "desktop", x: 1440, y: 0, w: 1280, h: 800 },
  ],
};

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.use({ video: process.env.INSPA_E2E_VIDEO ? { mode: "on", size: { width: 1440, height: 900 } } : "off" });

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-editor-open-run-");
  seedWorkspace(app, WORKSPACE);
  const started = await startInspa(app);
  inspa = started.child;
  baseUrl = started.url;
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

async function open(page: Page, theme: "light" | "dark" = "light") {
  await page.emulateMedia({ colorScheme: theme });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(() => localStorage.setItem("inspa.editor.welcomed", "1"));
  await page.goto(new URL("/", baseUrl).toString());
  await expect(page.getByTestId("editor-frame")).toHaveCount(2, { timeout: 30_000 });
  await expect(page.getByTestId("composer")).toBeVisible();
}

const GIT_WORDS = /\b(?:git|commit|branch|merge|pull request|diff|repo)\b/i;

for (const theme of ["light", "dark"] as const) {
  test(`nothing selected: the prompt starts an open run, its card shows the plan and the planned screen lights up (${theme})`, async ({ page }, info) => {
    test.setTimeout(180_000);
    await open(page, theme);
    await page.keyboard.press("ControlOrMeta+k");
    await expect(page.getByTestId("composer-target")).toHaveCount(0);
    const input = page.getByTestId("composer-input");
    await expect(input).toHaveAttribute("placeholder", "Describe a change, the agent finds where");
    await page.keyboard.type("make the invoices table header bold");
    await page.screenshot({ path: info.outputPath(`composer-nothing-selected-${theme}.png`) });
    // Which frames wear an open aura at any moment of the run.
    await page.evaluate(() => {
      const lit = new Set<string>();
      (window as unknown as { __lit: Set<string> }).__lit = lit;
      const look = () => {
        for (const e of Array.from(document.querySelectorAll('[data-testid="editing-live"][data-state="open"]')))
          lit.add(e.closest("[data-frame-name]")?.getAttribute("data-frame-name") ?? "?");
      };
      new MutationObserver(look).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-state"] });
    });
    const edit = page.waitForRequest((r) => r.url().endsWith("/api/edit") && r.method() === "POST");
    await page.keyboard.press("Enter");

    // AC1: a run starts; no refusal card.
    const stack = page.getByTestId("runs-stack");
    await expect(stack.getByTestId("run-card").first()).toBeVisible({ timeout: 2000 });
    await expect(stack).not.toHaveAttribute("data-failed", "1");
    await expect(page.getByTestId("run-failure")).toHaveCount(0);
    const body = (await edit).postDataJSON() as { prompt: string; selection?: unknown; target?: { kind: string; visible?: string[] } };
    expect(body.selection).toBeUndefined();
    expect(body.target).toEqual({ kind: "open", visible: ["/dashboard", "/invoices"] });
    expect(body.prompt).toBe("make the invoices table header bold");

    // AC2: the plan is the card's first step, and the planned screen (Invoices) wears the run's aura, Dashboard doesn't.
    await page.keyboard.press("Escape");
    await page.keyboard.press("ControlOrMeta+j");
    const line = stack.getByTestId("runs-lines").locator('[data-testid="run-card"][aria-label*="make the invoices table header bold"]');
    await line.getByTestId("run-line-title").click();
    const plan = line.getByTestId("run-open-plan");
    await expect(plan).toBeVisible({ timeout: 15_000 });
    await expect(plan.getByTestId("run-plan-screen")).toHaveText(["Invoices"]);
    await expect(plan.getByTestId("run-plan-item").first()).toContainText(/Invoices/);
    expect(await plan.innerText()).not.toMatch(GIT_WORDS);
    // The fake agent's open run is not held by fake-hold (engine #1133), so it can land before this line: the frames
    // that wore an open aura while it ran were recorded from the start (the observer installed before Enter).
    await expect.poll(() => page.evaluate(() => [...(window as unknown as { __lit: Set<string> }).__lit])).toEqual(["Invoices"]);
    const planned = await plan.getByTestId("run-plan-item").first().getAttribute("title");
    expect(planned).toBeTruthy();
    await page.screenshot({ path: info.outputPath(`run-card-plan-${theme}.png`) });
    await line.screenshot({ path: info.outputPath(`run-card-plan-card-${theme}.png`) });

    // The screen's name on the card takes the camera there.
    await plan.getByTestId("run-plan-screen").click();

    // The run edits the planned file and lands.
    await expect(stack).toHaveAttribute("data-landed", /[1-9]/, { timeout: 60_000 });
    const edited = readFileSync(join(app, planned!), "utf8");
    expect(edited).toContain("FakeAgent open run: make the invoices table header bold");
  });
}

test("a screen focused with F, nothing else selected: the prompt goes to that screen, not open", async ({ page }) => {
  test.setTimeout(120_000);
  // The demo's own links-only routes: the screen's page is SR-3's runtime fallback (#1140), from what the frame draws.
  await open(page);
  await expect.poll(() => page.evaluate(() => document.querySelectorAll('[data-testid="editor-frame"] iframe').length), { timeout: 30_000 }).toBe(2);
  await page.keyboard.press("ControlOrMeta+p");
  await page.keyboard.type("Invoices");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("composer-target")).toHaveText(/^Invoices/);
  await page.keyboard.press("Escape");
  await page.keyboard.press("f");
  await expect(page.locator('[data-testid="editor-frame"][data-focused]')).toHaveAttribute("data-frame-name", "Invoices");
  await page.keyboard.press("ControlOrMeta+k");
  // SR-3: focus is the target, its chip names the screen and its route.
  await expect(page.getByTestId("composer-target")).toHaveText(/^Invoices/);
  await page.keyboard.type("Overdue rows louder");
  const edit = page.waitForRequest((r) => r.url().endsWith("/api/edit") && r.method() === "POST");
  await page.keyboard.press("Enter");
  const body = (await edit).postDataJSON() as { target?: unknown; route?: string; selection?: { src: string }; screen?: { route: string } };
  expect(body.target).toBeUndefined();
  expect(body.route).toBe("/invoices");
  expect(body.screen?.route).toBe("/invoices");
  expect(body.selection?.src).toBeTruthy();
  expect(body.selection!.src).not.toMatch(/^src\/(?:App|layout\/Sidebar)\.tsx:/);
  await expect(page.locator('[data-testid="editor-frame"][data-focused]')).toHaveAttribute("data-frame-name", "Invoices");
});

test("AC5: a fresh links-only app (Ledgerly), nothing selected: 'Make the overdue rows louder' runs and lands, no routes refusal", async ({ page }) => {
  test.setTimeout(180_000);
  // Its own fresh copy, no seeded workspace: the canvas is what a first open lays out (#1224, folded into #1134).
  const fresh = makeDemoCopy(".e2e-editor-open-run-fresh-");
  let child: ChildProcess | undefined;
  try {
    const started = await startInspa(fresh);
    child = started.child;
    const routes = (await (await fetch(new URL("/api/routes", started.url))).json()) as { router: string };
    expect(routes.router).toBe("links");
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.addInitScript(() => localStorage.setItem("inspa.editor.welcomed", "1"));
    await page.goto(new URL("/", started.url).toString());
    await expect(page.getByTestId("composer")).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId("editor-frame").first()).toBeVisible({ timeout: 30_000 });
    await page.keyboard.press("ControlOrMeta+k");
    await expect(page.getByTestId("composer-target")).toHaveCount(0);
    await page.keyboard.type("Make the overdue rows louder");
    const edit = page.waitForRequest((r) => r.url().endsWith("/api/edit") && r.method() === "POST");
    await page.keyboard.press("Enter");
    const body = (await edit).postDataJSON() as { selection?: unknown; target?: { kind: string } };
    expect(body.selection).toBeUndefined();
    expect(body.target?.kind).toBe("open");
    const stack = page.getByTestId("runs-stack");
    await expect(stack.getByTestId("run-card").first()).toBeVisible({ timeout: 2000 });
    await expect(stack).toHaveAttribute("data-landed", /[1-9]/, { timeout: 60_000 });
    await expect(stack).not.toHaveAttribute("data-failed", "1");
    await expect(page.getByTestId("run-failure")).toHaveCount(0);
    await expect(page.getByText("Couldn't find where this app declares its routes")).toHaveCount(0);
    await page.screenshot({ path: test.info().outputPath("ac5-ledgerly-links-only-landed.png") });
  } finally {
    if (child) await killTree(child);
    await removeDir(fresh);
  }
});

test("#1270 AC1: an app with no routes at all, nothing selected: 'Make the overdue rows louder' runs and lands", async ({ page }) => {
  test.setTimeout(180_000);
  // A fresh copy whose sidebar links nowhere: no router config and no links, so the app declares no routes at all.
  const fresh = makeDemoCopy(".e2e-editor-open-run-noroutes-");
  let child: ChildProcess | undefined;
  try {
    const sidebar = join(fresh, "src/layout/Sidebar.tsx");
    const src = readFileSync(sidebar, "utf8");
    const stripped = src.replace(/export const navItems: NavItem\[\] = \[[\s\S]*?\];/, "export const navItems: NavItem[] = [];");
    expect(stripped).not.toBe(src);
    writeFileSync(sidebar, stripped);
    const started = await startInspa(fresh);
    child = started.child;
    const routes = (await (await fetch(new URL("/api/routes", started.url))).json()) as { router: string; routes: unknown[] };
    expect(routes.routes).toHaveLength(0);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.addInitScript(() => localStorage.setItem("inspa.editor.welcomed", "1"));
    await page.goto(new URL("/", started.url).toString());
    await expect(page.getByTestId("composer")).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId("editor-frame").first()).toBeVisible({ timeout: 30_000 });
    await page.keyboard.press("ControlOrMeta+k");
    await expect(page.getByTestId("composer-target")).toHaveCount(0);
    await expect(page.getByTestId("composer-input")).toHaveAttribute("placeholder", "Describe a change, the agent finds where");
    await page.keyboard.type("Make the overdue rows louder");
    const edit = page.waitForRequest((r) => r.url().endsWith("/api/edit") && r.method() === "POST");
    await page.keyboard.press("Enter");
    const body = (await edit).postDataJSON() as { selection?: unknown; target?: { kind: string } };
    expect(body.selection).toBeUndefined();
    expect(body.target?.kind).toBe("open");
    const stack = page.getByTestId("runs-stack");
    await expect(stack.getByTestId("run-card").first()).toBeVisible({ timeout: 2000 });
    await expect(stack).toHaveAttribute("data-landed", /[1-9]/, { timeout: 60_000 });
    await expect(stack).not.toHaveAttribute("data-failed", "1");
    await expect(page.getByTestId("run-failure")).toHaveCount(0);
    await expect(page.getByText("Couldn't find where this app declares its routes")).toHaveCount(0);
    await page.screenshot({ path: test.info().outputPath("ac1-no-routes-landed.png") });
  } finally {
    if (child) await killTree(child);
    await removeDir(fresh);
  }
});
