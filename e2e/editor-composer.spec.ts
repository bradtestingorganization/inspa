// Playwright project `editor-composer` (derived from this file, see e2e/projects.mjs): the new editor's composer
// (#609, part 1; master doc › E10 Composer, CM-1, CM-3, CM-3b, CM-10, CM-11; E14 SY-1, SY-6) on examples/ledgerly,
// behind `?editor=2`:
//   1. ⌘K from the canvas focuses it; it grows upward to 720 px with its bottom edge fixed; Esc collapses it and
//      keeps the text as a draft.
//   2. Typing a screen's name offers Go to (the prompt row last), and ↵ on it selects the screen; ⌘P opens Go to mode.
//   3. With no agent wired to the composer yet, the prompt row and the control row say how to connect, and / still
//      lists the commands, with no git words ("with the live version").
//   4. Suggestions show within 50 ms of a key, and with the Screens panel open the composer sits right of it.
// Screenshots (idle, focused with suggestions, no agent, both themes) go to the test's output folder (the polish
// pass); INSPA_E2E_VIDEO=1 also records a video of the focus, grow and collapse.
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

const WORKSPACE = {
  schemaVersion: 2,
  screens: [
    { id: "s1", route: "/dashboard", label: "Dashboard", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 },
    { id: "s2", route: "/invoices", label: "Invoices", viewport: "desktop", x: 1440, y: 0, w: 1280, h: 800 },
  ],
  flows: [{ id: "flow1", name: "Get paid", screens: ["s1", "s2"] }],
};

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.use({ video: process.env.INSPA_E2E_VIDEO ? { mode: "on", size: { width: 1440, height: 900 } } : "off" });

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-editor-composer-");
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

async function box(target: Locator) {
  const b = await target.boundingBox();
  if (!b) throw new Error("no box");
  return b;
}

async function open(page: Page, theme: "light" | "dark" = "light") {
  await page.emulateMedia({ colorScheme: theme });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL("/?editor=2", baseUrl).toString());
  await expect(page.getByTestId("editor-frame")).toHaveCount(2, { timeout: 30_000 });
  const composer = page.getByTestId("composer");
  await expect(composer).toBeVisible();
  return composer;
}

test("⌘K focuses the composer, it grows upward with its bottom fixed, Esc keeps the draft", async ({ page }, info) => {
  const composer = await open(page);
  const idle = await box(composer);
  expect(idle.height).toBe(48);
  expect(Math.round(900 - (idle.y + idle.height))).toBe(12);
  // The hidden inspector (mounted with data-hidden) takes no room: centred on the whole canvas with no panel open.
  expect(Math.abs(idle.x + idle.width / 2 - 720)).toBeLessThanOrEqual(2);
  await page.screenshot({ path: info.outputPath("composer-idle-light.png") });

  await page.keyboard.press("ControlOrMeta+k");
  await expect(page.getByTestId("composer-input")).toBeFocused();
  await expect(composer).toHaveAttribute("data-open", "");
  const focused = await box(composer);
  expect(focused.height).toBeGreaterThan(idle.height);
  expect(Math.abs(focused.y + focused.height - (idle.y + idle.height))).toBeLessThanOrEqual(1);
  expect(Math.round((await box(page.locator(".ed-comp .v-cbox"))).width)).toBe(720);

  await page.keyboard.type("Make overdue rows impossible to miss");
  await page.keyboard.press("Escape");
  await expect(composer).not.toHaveAttribute("data-open", "");
  await expect(page.getByTestId("composer-input")).toHaveValue("Make overdue rows impossible to miss");
  expect((await box(composer)).height).toBe(48);
});

test("a screen's name offers Go to and ↵ selects it; ⌘P opens Go to mode", async ({ page }, info) => {
  await open(page);
  await page.keyboard.press("ControlOrMeta+k");
  await page.keyboard.type("invoices");
  const sugg = page.getByTestId("composer-sugg");
  await expect(sugg.getByTestId("composer-row-place-s2")).toContainText("Go to Invoices");
  await expect(sugg.locator('[role="option"]').last()).toHaveAttribute("data-testid", "composer-row-prompt");
  await page.screenshot({ path: info.outputPath("composer-focused-suggestions-light.png") });
  await page.keyboard.press("Escape");

  await page.keyboard.press("ControlOrMeta+p");
  await expect(page.getByTestId("composer-goto")).toHaveText("Go to");
  await page.keyboard.type("invo");
  await page.keyboard.press("Enter");
  await expect(page.locator('[data-testid="editor-frame"][data-selected]')).toHaveCount(1);
  await expect(page.getByTestId("composer-target")).toHaveText("Invoices");
});

for (const theme of ["light", "dark"] as const) {
  test(`with no agent, commands work and prompting says how to connect, no git words (${theme})`, async ({ page }, info) => {
    await open(page, theme);
    await page.keyboard.press("ControlOrMeta+k");
    await expect(page.getByTestId("composer-noagent")).toContainText("To prompt, connect an agent.");
    await page.keyboard.type("/");
    await expect(page.getByTestId("composer-row-command-compare")).toContainText("with the live version");
    await page.screenshot({ path: info.outputPath(`composer-commands-${theme}.png`) });
    const words = (await page.getByTestId("composer-wrap").textContent()) ?? "";
    expect(words).not.toMatch(/\b(PR|branch|commit|main|push|pull|merge|diff)\b/i);
    await page.keyboard.type("calmer header");
    await expect(page.getByTestId("composer-row-prompt")).toContainText("Connect an agent");
    await page.screenshot({ path: info.outputPath(`composer-noagent-${theme}.png`) });
  });
}

test("suggestions show within 50 ms of a key, and the composer never sits under the open panel", async ({ page }) => {
  await open(page);
  await page.keyboard.press("ControlOrMeta+k");
  const ms = await page.evaluate(
    () =>
      new Promise<number>((resolve) => {
        const input = document.querySelector<HTMLTextAreaElement>('[data-testid="composer-input"]')!;
        const t0 = performance.now();
        const mo = new MutationObserver(() => {
          if (document.querySelector('[data-testid="composer-sugg"]')) {
            mo.disconnect();
            resolve(performance.now() - t0);
          }
        });
        mo.observe(document.body, { childList: true, subtree: true });
        const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
        set.call(input, "da");
        input.dispatchEvent(new Event("input", { bubbles: true }));
      }),
  );
  expect(ms).toBeLessThan(50);
  await page.keyboard.press("Escape");

  await page.getByTestId("rail-screens").click();
  await expect(page.getByTestId("editor-panel")).toBeVisible();
  await expect
    .poll(async () => (await box(page.getByTestId("composer"))).x)
    .toBeGreaterThanOrEqual((await box(page.getByTestId("editor-panel"))).x + (await box(page.getByTestId("editor-panel"))).width);
});

// Part 2 (#609): the @ list (CM-3c, CM-5) works with no agent wired, and Esc twice clears the draft (CM-1, Keys).
for (const theme of ["light", "dark"] as const) {
  test(`@ lists the screens and agents; a pick is a grey chip (${theme})`, async ({ page }, info) => {
    await open(page, theme);
    await page.keyboard.press("ControlOrMeta+k");
    await page.keyboard.type("Match @");
    const menu = page.getByTestId("composer-mention-menu");
    await expect(menu).toBeVisible();
    await expect(menu.getByTestId("composer-mention-screen-s2")).toContainText("screen");
    await expect(menu.getByTestId("composer-mention-agent-codex")).toContainText("agent");
    await expect(page.getByTestId("composer-sugg")).toHaveCount(0);
    await page.screenshot({ path: info.outputPath(`composer-mentions-${theme}.png`) });
    await page.keyboard.type("inv");
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("composer-chip-screen-s2")).toHaveText("@Invoices");
    await expect(page.getByTestId("composer-input")).toHaveValue("Match ");
    await expect(menu).toHaveCount(0);
    await page.screenshot({ path: info.outputPath(`composer-mention-chip-${theme}.png`) });
    const words = (await page.getByTestId("composer-wrap").textContent()) ?? "";
    expect(words).not.toMatch(/\b(PR|branch|commit|main|push|pull|merge|diff)\b/i);
  });
}

for (const theme of ["light", "dark"] as const) {
  test(`the agent picker and the + menu; Connect another agent opens Settings › Connections (${theme})`, async ({ page }, info) => {
    await open(page, theme);
    await page.keyboard.press("ControlOrMeta+k");
    await page.getByTestId("composer-plus").click();
    const plus = page.getByTestId("composer-plus-menu");
    await expect(plus.getByTestId("composer-plus-context")).toContainText("Add context from the project");
    await expect(plus.getByTestId("composer-plus-connect-mcp")).toContainText("Connect an MCP tool…");
    await page.screenshot({ path: info.outputPath(`composer-plus-menu-${theme}.png`) });
    await page.getByTestId("composer-agent").click();
    const menu = page.getByTestId("composer-agent-menu");
    await expect(menu.locator('[role="menuitemradio"]')).toHaveText([/Claude Code/, /Codex/, /Cursor/, /All three/]);
    await page.screenshot({ path: info.outputPath(`composer-agent-menu-${theme}.png`) });
    await menu.getByTestId("composer-agent-connect").click();
    await expect(page.getByTestId("editor-settings-connections")).toBeVisible();
  });
}

test("Esc leaves with the draft kept, Esc again clears it", async ({ page }) => {
  await open(page);
  await page.keyboard.press("ControlOrMeta+k");
  await page.keyboard.type("A draft to drop");
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("composer-input")).toHaveValue("A draft to drop");
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("composer-input")).toHaveValue("");
});
