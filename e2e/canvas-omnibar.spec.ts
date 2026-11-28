// Playwright project `canvas-omnibar` (derived from this file, see e2e/projects.mjs): the resting bar on the canvas home, a session prompt with its plan list on two screens, a one-screen prompt, and "Describe a new screen" through the omnibar (#1358); starts `inspa` itself
//
// E2E for Omnibar 2 (#1358, ui-revamp §11.1 and §11.4), with the fake agent, on a canvas of two
// screens (/invoices and /customers):
//
//   the bar rests above the tools with the session as its target → select a screen: the target is
//   that screen → click the bar: the omnibar opens → a session prompt → the plan lists both screens,
//   ticked, each with the file found → Run → the bar carries the spark and the step, the screen
//   being edited shows the live mark and the step (never the spark) → "Changed 2 screens" with
//   View changes → two session steps, one per screen, in two files → untick one screen and only
//   the other changes → a prompt on one selected screen runs without a plan →
//   + New screen → the omnibar → "Make a new screen instead" → the prototype lands on the canvas.
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { git, killTree, makeDemoCopy, menuClick, readText, removeDir, reveal, seedWorkspace, startInspa } from "./helpers";

test.describe.configure({ mode: "serial" });

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

const TWO_SCREENS = {
  schemaVersion: 1,
  screens: [
    { id: "s1", route: "/invoices", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 },
    { id: "s2", route: "/customers", viewport: "desktop", x: 1400, y: 0, w: 1280, h: 800 },
  ],
};

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-canvas-omnibar-");
  seedWorkspace(app, TWO_SCREENS);
  const started = await startInspa(app);
  inspa = started.child;
  baseUrl = started.url;
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

const changed = () => git(app, "diff", "--name-only").split("\n").filter(Boolean).sort();

async function openCanvas(page: Page) {
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.goto(baseUrl);
  await expect(page.getByTestId("canvas-home")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("canvas-screen")).toHaveCount(2);
}

/** Type a prompt in the omnibar and ask the agent (Tab always asks, ui-revamp §11.3). */
async function ask(page: Page, text: string) {
  const omnibar = page.getByRole("dialog", { name: "Command palette" });
  await expect(omnibar).toBeVisible();
  await omnibar.getByRole("combobox").fill(text);
  await page.keyboard.press("Tab");
  await expect(omnibar).toBeHidden();
}

test("the resting bar, and a session prompt planned and run on two screens", async ({ page }) => {
  test.setTimeout(240_000);
  await openCanvas(page);
  const bar = page.getByTestId("omnibar-rest");
  const tools = page.getByTestId("canvas-tools");

  await test.step("the bar rests at the bottom centre, in the dock beside the tools: target chip, placeholder, the ⌘K hint", async () => {
    await expect(bar).toBeVisible();
    await expect(bar).toHaveAttribute("data-state", "rest");
    await expect(bar).toHaveAttribute("data-level", "session");
    await expect(page.getByTestId("omnibar-rest-text")).toHaveText("Describe a new screen, or a change to every screen…");
    await expect(bar.locator("kbd")).toHaveText(/K$/);
    // Ink v8 (ui-revamp §12.2): the bar and the tools share the dock, the tools first.
    const [b, t] = [await bar.boundingBox(), await tools.boundingBox()];
    expect(b!.x, "the bar is beside the tools, after them").toBeGreaterThanOrEqual(t!.x + t!.width);
    await expect(page.getByTestId("canvas-dock").getByTestId("omnibar-rest")).toBeVisible();
    await expect(page.getByTestId("canvas-dock").getByTestId("canvas-tools")).toBeVisible();
  });

  await test.step("with one screen selected the target is that screen; with none it is the session", async () => {
    // Ink v8: a screen's title selects it (a click on the screen itself focuses it, into its editor).
    await page.locator('[data-testid="canvas-screen"][data-route="/customers"]').getByTestId("canvas-screen-title").click({ position: { x: 12, y: 8 } });
    await expect(bar).toHaveAttribute("data-level", "screen");
    await expect(page.getByTestId("omnibar-rest-chip")).toHaveText("/customers");
    await expect(page.getByTestId("omnibar-rest-text")).toHaveText("Describe a change to /customers…");
    // Clicking the bar opens the omnibar on that screen.
    await page.getByTestId("omnibar-rest-open").click();
    const omnibar = page.getByRole("dialog", { name: "Command palette" });
    await expect(omnibar.getByRole("group", { name: "Acts on" }).getByRole("button")).toHaveCount(2);
    // Backspace in the empty field widens it to the session.
    await page.keyboard.press("Backspace");
    await expect(omnibar.getByRole("group", { name: "Acts on" }).getByRole("button")).toHaveCount(1);
    await page.keyboard.press("Escape");
    await expect(omnibar).toBeHidden();
  });

  await test.step("a session prompt plans first: both screens, ticked, with the file found", async () => {
    await reveal(page.getByRole("button", { name: "+ Section" }), "canvas-insert");
    await page.getByRole("button", { name: "+ Section" }).focus(); // off the selected screen; the omnibar is opened on the session below
    await page.keyboard.press("ControlOrMeta+k");
    await page.keyboard.press("Backspace"); // the screen chip → the session
    await ask(page, "make every page calmer");
    const plan = page.getByTestId("session-plan");
    await expect(plan).toBeVisible();
    await expect(plan.getByTestId("plan-prompt")).toHaveText('"make every page calmer"');
    const rows = plan.getByTestId("plan-row");
    await expect(rows).toHaveCount(2);
    await expect(plan.getByTestId("plan-run")).toHaveText("Run on 2 screens", { timeout: 60_000 });
    await expect(rows.nth(0).getByRole("checkbox")).toBeChecked();
    await expect(rows.nth(1).getByRole("checkbox")).toBeChecked();
    await expect(rows.nth(0).getByTestId("plan-file")).toHaveText(/^src\/billing\/Invoices\w+\.tsx$/);
    await expect(rows.nth(1).getByTestId("plan-file")).toHaveText("src/App.tsx");
    // Nothing has run yet.
    expect(changed()).toEqual([]);
  });

  let invoicesFile = "";
  await test.step("Run: the bar carries the spark and the step; when it lands it says what changed, with View changes", async () => {
    const plan = page.getByTestId("session-plan");
    invoicesFile = (await plan.getByTestId("plan-row").nth(0).getByTestId("plan-file").textContent())!;
    await plan.getByTestId("plan-run").click();
    await expect(plan).toBeHidden();
    await expect(bar).toHaveAttribute("data-state", "landed", { timeout: 120_000 });
    await expect(page.getByTestId("omnibar-rest-text")).toHaveText(/^Changed 2 screens/);
    // Each screen was one edit, in its own file.
    expect(changed()).toEqual([invoicesFile, "src/App.tsx"].sort());
    expect(readText(join(app, invoicesFile))).toMatch(/data-inspa-edit="[a-z]"/);
    expect(readText(join(app, "src/App.tsx"))).toMatch(/data-inspa-edit="[a-z]"/);
    // Two session steps: Hand off shows what it would send.
    await expect(page.getByTestId("canvas-handoff")).toContainText("2", { timeout: 30_000 });
    // It does not open a panel by itself; View changes shows the diff of both.
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await page.getByTestId("omnibar-rest-view").click();
    const diff = page.getByRole("dialog");
    await expect(diff).toContainText(invoicesFile);
    await expect(diff).toContainText("src/App.tsx");
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
  });

  await test.step("each screen was its own session step, on its own page", async () => {
    const session = (await (await page.request.get(new URL("/api/session", baseUrl).toString())).json()) as { session: { cur: number; steps: Array<{ n: number; route?: string; prompt?: string; files?: string[] }> } };
    const steps = session.session.steps.filter((s) => s.n > 0);
    expect(steps.map((s) => s.route)).toEqual(["/invoices", "/customers"]);
    expect(steps.map((s) => s.prompt)).toEqual(["make every page calmer", "make every page calmer"]);
    expect(steps.map((s) => s.files)).toEqual([[invoicesFile], ["src/App.tsx"]]);
  });
});

test("the screen being edited shows the live mark and the step, never the spark; an unticked screen is left alone", async ({ page }) => {
  test.setTimeout(240_000);
  await openCanvas(page);
  const bar = page.getByTestId("omnibar-rest");
  const before = readText(join(app, "src/App.tsx"));
  // Hold the fake agent's edit so the running state can be looked at.
  let release: () => void = () => undefined;
  const held = new Promise<void>((ok) => (release = ok));
  await page.route("**/api/edit", async (route) => {
    await held;
    await route.continue();
  });

  await page.getByTestId("omnibar-rest-open").click();
  await ask(page, "tighten the spacing");
  const plan = page.getByTestId("session-plan");
  await expect(plan.getByTestId("plan-run")).toHaveText("Run on 2 screens", { timeout: 60_000 });
  // Untick /customers: only /invoices runs.
  await plan.locator('[data-testid="plan-row"][data-path="/customers"]').getByRole("checkbox").uncheck();
  await expect(plan.getByTestId("plan-run")).toHaveText("Run on 1 screen");
  await plan.getByTestId("plan-run").click();

  await expect(bar).toHaveAttribute("data-state", "running");
  await expect(bar).toHaveClass(/ip-spark/);
  // The step, the time and Cancel are on the run strip above the dock's bar (Ink v8).
  await expect(page.getByTestId("canvas-dock").getByTestId("omnibar-rest-step")).toContainText("/invoices");
  await expect(page.getByTestId("omnibar-rest-cancel")).toBeVisible();
  const invoices = page.locator('[data-testid="canvas-screen"][data-route="/invoices"]');
  const working = invoices.getByTestId("canvas-screen-working");
  await expect(working).toBeVisible();
  await expect(working.locator(".ip-live")).toHaveAttribute("data-state", "busy");
  // The spark is Inspa's own: it is on the bar, and on no screen (#1364).
  await expect(page.locator(".ip-screen .ip-spark, .ip-screen.ip-spark")).toHaveCount(0);
  await expect(page.locator('[data-testid="canvas-screen"][data-route="/customers"]').getByTestId("canvas-screen-working")).toHaveCount(0);

  release();
  await expect(bar).toHaveAttribute("data-state", "landed", { timeout: 120_000 });
  await expect(page.getByTestId("omnibar-rest-text")).toHaveText(/^Changed 1 screen/);
  await expect(working).toHaveCount(0);
  expect(readText(join(app, "src/App.tsx")), "the unticked screen's file is untouched").toBe(before);

  // Cancel stops the run: the screen that hadn't been written yet is left alone.
  await page.unroute("**/api/edit");
  let letGo: () => void = () => undefined;
  const waiting = new Promise<void>((ok) => (letGo = ok));
  await page.route("**/api/edit", async (route) => {
    await waiting;
    await route.abort();
  });
  const invoicesBefore = git(app, "diff", "--stat");
  await page.getByTestId("omnibar-rest-open").click();
  await ask(page, "and denser");
  await expect(plan.getByTestId("plan-run")).toHaveText("Run on 2 screens", { timeout: 60_000 });
  await plan.getByTestId("plan-run").click();
  await expect(bar).toHaveAttribute("data-state", "running");
  await page.getByTestId("omnibar-rest-cancel").click();
  letGo();
  await expect(bar).toHaveAttribute("data-state", "landed", { timeout: 60_000 });
  await expect(page.getByTestId("omnibar-rest-text")).toHaveText("Cancelled before any screen changed");
  await expect(page.getByTestId("omnibar-rest-view")).toHaveCount(0);
  await expect(page.getByTestId("canvas-screen-working")).toHaveCount(0);
  expect(git(app, "diff", "--stat")).toBe(invoicesBefore);
});

test("Describe a new screen at session level replaces the + New screen form", async ({ page }) => {
  test.setTimeout(240_000);
  await openCanvas(page);
  const slug = "billing-overview";
  const route = `/__inspa/proto/${slug}`;
  // + New screen opens the omnibar on the session; there is no form any more.
  await menuClick(page.getByRole("button", { name: "+ New screen" }), "canvas-insert");
  await expect(page.getByRole("group", { name: "New screen" })).toHaveCount(0);
  await ask(page, "Billing overview");
  const plan = page.getByTestId("session-plan");
  await expect(plan).toBeVisible();
  await plan.getByTestId("plan-new-screen").click();
  await expect(plan).toBeHidden();
  const bar = page.getByTestId("omnibar-rest");
  await expect(bar).toHaveAttribute("data-state", "landed", { timeout: 120_000 });
  await expect(page.getByTestId("omnibar-rest-text")).toHaveText(`Made a new screen · ${route}`);
  await expect(page.locator(`[data-testid="canvas-screen"][data-route="${route}"]`)).toHaveCount(1);
  await expect(page.getByTestId("canvas-screen")).toHaveCount(3);
  expect(readText(join(app, ".inspa", "prototypes", `${slug}.tsx`))).toContain("export default function Prototype()");
});
