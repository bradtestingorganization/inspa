// Playwright project `editor-composer-core` (derived from this file, see e2e/projects.mjs): the message box at the foot
// of Chat, on examples/ledgerly with two screens (Dashboard, Invoices): suggestions and Go to, no agent connected and
// signing in, @ mentions, the attach and agent menus, where a message is sent (the page, the picked element, the page a
// link led to, or the whole app), and offline. What Chat does with a message once it is sent is chat.spec.ts's.
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { signInHint } from "@inspa/agents";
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
  app = makeDemoCopy(".e2e-editor-composer-core-");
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

// The agent's own hint, as the daemon sends it (packages/cli/src/setup.ts), not a copy of it.
const SIGN_IN = signInHint("claude");

async function open(page: Page, theme: "light" | "dark" = "light", opts: { noAgent?: boolean } = {}) {
  // No agent: the default agent, signed out (the fake agent the server runs is always connected).
  if (opts.noAgent)
    await page.route("**/api/setup", (route) =>
      route.fulfill({ json: { agent: "claude", signIn: { signedIn: false, message: "Not signed in", fix: SIGN_IN }, browser: { state: "unknown" } } }),
    );
  await page.emulateMedia({ colorScheme: theme });
  await page.setViewportSize({ width: 1440, height: 900 });
  // Past the first run: its welcome toast (C01) would sit over the composer in the screenshots.
  await page.addInitScript(() => localStorage.setItem("inspa.editor.welcomed", "1"));
  await page.goto(new URL("/", baseUrl).toString());
  await expect(page.getByTestId("editor-frame")).toHaveCount(2, { timeout: 30_000 });
  const composer = page.getByTestId("composer");
  await expect(composer).toBeVisible();
  return composer;
}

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
    await open(page, theme, { noAgent: true });
    await page.keyboard.press("ControlOrMeta+k");
    // In place, the way to connect: the agent's own fix and "Sign in to Claude" (E10 "No agent yet").
    const noAgent = page.getByTestId("composer-noagent");
    // ON-4: the hint verbatim, said once, with no "Run … then try again." around it.
    await expect(page.getByTestId("composer-signin-fix")).toHaveText(SIGN_IN);
    const said = (await noAgent.textContent()) ?? "";
    expect(said.split("then try again").length - 1).toBe(1);
    expect(said).not.toContain("Not signed in. Run");
    await expect(noAgent).toContainText("Sign in to Claude");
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

test("ON-4: Sign in to Claude lands on Settings › Agents at the Sign in row; Check again connects with no reload", async ({ page }, info) => {
  await open(page, "light", { noAgent: true });
  await page.keyboard.press("ControlOrMeta+k");
  await page.getByTestId("composer-signin").click();
  await expect(page.getByTestId("sheet-settings")).toBeVisible();
  await expect(page.getByTestId("editor-settings-tab-agents")).toHaveAttribute("aria-current", "page");
  const row = page.getByTestId("editor-settings-agents").getByTestId("editor-settings-signin");
  await expect(row).toBeVisible();
  await expect(row.getByTestId("editor-settings-signin-hint")).toHaveText(SIGN_IN);
  // The row holds the focus (its Check again), not the sheet's first control.
  await expect(row.getByTestId("editor-settings-signin-check")).toBeFocused();
  await page.screenshot({ path: info.outputPath("settings-agents-signin-light.png") });

  // The person signs in outside inspa; Check again reads the setup afresh (no reload) and the composer connects.
  await page.unroute("**/api/setup");
  await page.route("**/api/setup", (route) =>
    route.fulfill({ json: { agent: "claude", signIn: { signedIn: true, message: "Signed in" }, browser: { state: "unknown" } } }),
  );
  let loads = 0;
  page.on("load", () => loads++);
  await row.getByTestId("editor-settings-signin-check").click();
  await expect(row.getByTestId("editor-settings-signin-hint")).not.toHaveText(SIGN_IN);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("sheet-settings")).toHaveCount(0);
  await page.keyboard.press("ControlOrMeta+k");
  await expect(page.getByTestId("composer-controls")).toBeVisible();
  await expect(page.getByTestId("composer-noagent")).toHaveCount(0);
  expect(loads).toBe(0);
});

test("suggestions show within 50 ms of a key", async ({ page }) => {
  await open(page);
  // Timed once the first screen's app has booted (#1368): its boot shares this page's main thread, and a key timed
  // during it measured a 44 ms garbage collection and a starved CI runner, not the composer (71 ms on main-e2e at
  // 62ab711; the composer's own render and commit take about 15 ms). Five keys, and the median keeps the 50 ms budget.
  const first = page.getByTestId("editor-frame").first();
  await expect(first).toHaveAttribute("data-state", "open", { timeout: 30_000 });
  await expect(first.locator("iframe.ed-app")).toHaveAttribute("data-loaded", "", { timeout: 60_000 });
  await page.keyboard.press("ControlOrMeta+k");
  const times: number[] = [];
  for (let i = 0; i < 5; i++) {
    times.push(
      await page.evaluate(
        () =>
          new Promise<number>((resolve, reject) => {
            const input = document.querySelector<HTMLTextAreaElement>('[data-testid="composer-input"]')!;
            const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
            const type = (text: string) => {
              set.call(input, text);
              input.dispatchEvent(new Event("input", { bubbles: true }));
            };
            // An empty input has no suggestions, so each key starts from none.
            type("");
            if (document.querySelector('[data-testid="composer-sugg"]')) return reject(new Error("suggestions with an empty input"));
            const t0 = performance.now();
            const mo = new MutationObserver(() => {
              if (document.querySelector('[data-testid="composer-sugg"]')) {
                mo.disconnect();
                resolve(performance.now() - t0);
              }
            });
            mo.observe(document.body, { childList: true, subtree: true });
            type("da");
          }),
      ),
    );
  }
  const median = [...times].sort((a, b) => a - b)[2]!;
  expect(median, `ms from a key to the suggestions, five keys: ${times.map((t) => t.toFixed(1)).join(", ")}`).toBeLessThan(50);
  await page.keyboard.press("Escape");
});

// Part 2 (#609): the @ list (CM-3c, CM-5) works with no agent wired, and Esc twice keeps the draft (CM-1; V3-04's Esc ladder).
for (const theme of ["light", "dark"] as const) {
  test(`@ lists the screens and agents; a pick is a grey chip (${theme})`, async ({ page }, info) => {
    await open(page, theme);
    await page.keyboard.press("ControlOrMeta+k");
    await page.keyboard.type("Match @");
    const menu = page.getByTestId("composer-mention-menu");
    await expect(menu).toBeVisible();
    await expect(page.getByTestId("composer-sugg")).toHaveCount(0);
    // Part 3: the host adds the project's tokens and components, so the screens are narrowed to by name.
    await expect(menu.locator('[data-testid^="composer-mention-token-"]').first()).toContainText("token");
    await page.screenshot({ path: info.outputPath(`composer-mentions-${theme}.png`) });
    await page.keyboard.type("cod");
    await expect(menu.getByTestId("composer-mention-agent-codex")).toContainText("agent");
    for (let i = 0; i < 3; i++) await page.keyboard.press("Backspace");
    await page.keyboard.type("invoices");
    await expect(menu.getByTestId("composer-mention-screen-s2")).toContainText("screen");
    await menu.getByTestId("composer-mention-screen-s2").click();
    await expect(page.getByTestId("composer-chip-screen-s2")).toHaveText("@Invoices");
    await expect(page.getByTestId("composer-input")).toHaveValue("Match ");
    await expect(menu).toHaveCount(0);
    await page.screenshot({ path: info.outputPath(`composer-mention-chip-${theme}.png`) });
    const words = (await page.getByTestId("composer-wrap").textContent()) ?? "";
    expect(words).not.toMatch(/\b(PR|branch|commit|main|push|pull|merge|diff)\b/i);
  });
}

// #1147: the host fetches its tokens and components once, after the editor opens. An @ typed before they land (a quick
// @ on a slow first load: on CI this test's twin above failed so) shows them in the list already open, with no other key.
test("@ typed before the host's tokens and components land lists them once they do", async ({ page }) => {
  // The host's components are held until the @ list is open.
  let release: () => void = () => undefined;
  const held = new Promise<void>((r) => (release = r));
  await page.route("**/api/components", async (route) => {
    await held;
    await route.continue();
  });
  await open(page);
  await page.keyboard.press("ControlOrMeta+k");
  await page.keyboard.type("Match @");
  const menu = page.getByTestId("composer-mention-menu");
  await expect(menu.getByTestId("composer-mention-screen-s1")).toBeVisible();
  // The host reads tokens and components together, so no token yet either.
  await expect(menu.locator('[data-testid^="composer-mention-token-"]')).toHaveCount(0);
  release();
  // With an empty query the 8 rows are all tokens, the host's first.
  await expect(menu.locator('[data-testid^="composer-mention-token-"]').first()).toContainText("token", { timeout: 10_000 });
  await expect(page.getByTestId("composer-input")).toHaveValue("Match @");
});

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

// V3-04 › The Esc ladder ("never losing a draft"): Esc leaves with the draft kept and gives the keys to the canvas;
// the next Esc is the canvas's, and the draft stays.
test("Esc leaves with the draft kept and focus on the canvas; Esc again keeps the draft", async ({ page }) => {
  await open(page);
  await page.keyboard.press("ControlOrMeta+k");
  await page.keyboard.type("A draft to keep");
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("composer-input")).toHaveValue("A draft to keep");
  await expect(page.getByTestId("editor-canvas")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("composer-input")).toHaveValue("A draft to keep");
});

// Part 3 (#609, CM-10): the host wires the composer to the runs queue. With the fake agent connected, a prompt on a
// selected screen is a real `POST /api/edit` (its route resolved to where the app's router declares it), the input
// clears and Chat shows it within 1 s; two selected screens and one prompt start two runs. The demo's routes
// are known only from its sidebar links, which are not the screens, so those tests give it a router (`/api/routes`)
// that declares both screens on App.tsx's <main> line; the last test shows the demo as it is: a failed card that says
// why, and no edit sent.
// SR-3 (#1140): the routes as a react-router app reports them, with Invoices' page resolved (SR-1) and Dashboard's
// not, so a prompt on Invoices is anchored on its page and one on Dashboard takes the runtime fallback. Neither is
// anchored on the line that declares the route any more (that edited the whole app).
async function withRouter(page: Page) {
  const lines = readFileSync(join(app, "src/App.tsx"), "utf8").split(/\r?\n/);
  const line = lines.findIndex((l) => l.includes("<main")) + 1;
  expect(line).toBeGreaterThan(0);
  const pageFile = "src/billing/InvoicesPage.tsx";
  const pageLine =
    readFileSync(join(app, pageFile), "utf8")
      .split(/\r?\n/)
      .findIndex((l) => l.startsWith("export function InvoicesPage")) + 1;
  expect(pageLine).toBeGreaterThan(0);
  const route = (path: string, label: string, page?: { file: string; line: number }) => ({
    path,
    label,
    dynamic: false,
    source: "router",
    file: "src/App.tsx",
    line,
    ...(page ? { page } : {}),
  });
  await page.route("**/api/routes", (r) =>
    r.fulfill({
      json: { router: "react-router", routes: [route("/dashboard", "Dashboard"), route("/invoices", "Invoices", { file: pageFile, line: pageLine })] },
    }),
  );
  return { declared: `src/App.tsx:${line}`, pageFile };
}

async function selectByName(page: Page, name: string) {
  await page.keyboard.press("ControlOrMeta+p");
  await page.keyboard.type(name);
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("composer-target")).toHaveText(name);
}

test("a prompt on a selected screen sends one edit and Chat shows it within 1 s", async ({ page }, info) => {
  test.setTimeout(120_000);
  const src = await withRouter(page);
  const before = (f: string) => readFileSync(join(app, f), "utf8");
  const shell = { app: before("src/App.tsx"), sidebar: before("src/layout/Sidebar.tsx") };
  const pageBefore = before(src.pageFile);
  await open(page);
  await selectByName(page, "Invoices");
  await page.keyboard.press("ControlOrMeta+k");
  await expect(page.getByTestId("composer-noagent")).toHaveCount(0);
  await expect(page.getByTestId("composer-input")).toHaveAttribute("placeholder", "Describe a change");
  await page.keyboard.type("Overdue rows louder");
  await expect(page.getByTestId("composer-row-prompt")).toBeVisible();
  await page.screenshot({ path: info.outputPath("composer-send-ready.png") });
  const edit = page.waitForRequest((r) => r.url().endsWith("/api/edit") && r.method() === "POST");
  const t0 = Date.now();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("chat-entry").first()).toBeVisible({ timeout: 1000 });
  expect(Date.now() - t0).toBeLessThan(1500);
  await expect(page.getByTestId("composer-input")).toHaveValue("");
  const body = (await edit).postDataJSON() as { prompt: string; selection: { src: string }; route?: string; screen?: unknown; mode?: unknown };
  expect(body.prompt).toBe("Overdue rows louder\n\nScreen: Invoices (/invoices)");
  // SR-3 (#1140): the screen's page, not the line in App.tsx that declares its route (#609 sent that until now).
  // Its first element the frame draws, so the edit is anchored on JSX in the page file.
  expect(body.selection.src).toMatch(new RegExp(`^${src.pageFile.replace(/[./]/g, "\\$&")}:\\d+:\\d+`));
  expect(body.selection.src.startsWith("src/App.tsx")).toBe(false);
  expect(body.screen).toEqual({ route: "/invoices", page: src.pageFile });
  expect(body.route).toBe("/invoices");
  // Only the look changes unless the person says yes: the default holds changes to how the app works.
  expect(body.mode).toBe("visual");
  await expect(page.getByTestId("chat-said").last()).not.toContainText("Screen:");
  await expect(page.getByTestId("chat-entry").last()).toHaveAttribute("data-status", "landed", { timeout: 60_000 });
  // The run changed the Invoices page and left the shell every screen shares alone.
  expect(before(src.pageFile)).not.toBe(pageBefore);
  expect(before("src/App.tsx")).toBe(shell.app);
  expect(before("src/layout/Sidebar.tsx")).toBe(shell.sidebar);
});

// SR-3 (#1140): ledgerly's hand-rolled router only links to its screens, so discovery finds no page. The screen's own
// files (what it draws that the other screen doesn't) give it: the prompt goes to DashboardPage, not the sidebar link.
test("a screen the project only links to is sent to the page it draws (the runtime fallback)", async ({ page }) => {
  await open(page);
  await expect.poll(() => page.evaluate(() => document.querySelectorAll('[data-testid="editor-frame"] iframe').length), { timeout: 30_000 }).toBe(2);
  // Hold the edit: this test is about where the prompt goes, not the run.
  let sent: { selection: { src: string }; screen?: { route: string; page?: string; own?: string[] } } | null = null;
  await page.route("**/api/edit", (r) => {
    sent = r.request().postDataJSON() as typeof sent;
    return r.fulfill({ status: 400, json: { ok: false, error: "held by the test", reason: "test" } });
  });
  await selectByName(page, "Dashboard");
  await page.keyboard.press("ControlOrMeta+k");
  await page.keyboard.type("Calmer header");
  await page.keyboard.press("Enter");
  await expect.poll(() => sent, { timeout: 10_000 }).not.toBeNull();
  const body = sent!;
  expect(body.selection.src).toMatch(/^src\/dashboard\/DashboardPage\.tsx:\d+/);
  expect(body.screen?.route).toBe("/dashboard");
  expect(body.screen?.page).toBe("src/dashboard/DashboardPage.tsx");
  expect(body.screen?.own).toContain("src/dashboard/DashboardPage.tsx");
  expect(body.screen?.own).not.toContain("src/App.tsx");
  expect(body.screen?.own).not.toContain("src/layout/Sidebar.tsx");
});

// SR-3 (#1140), Focus = scope: a screen focused with F, nothing else selected, is the composer's target; its chip reads
// "Invoices · /invoices" and the prompt goes to its page. Esc leaves focus (V3-04's ladder: one rung), and the chip
// drops the route: the focus scope is gone.
test("a screen focused with F is the composer's target; its chip names the route", async ({ page }, info) => {
  const src = await withRouter(page);
  await open(page);
  await page
    .locator('[data-frame="s2"]')
    .getByTestId("editor-frame-header")
    .click({ position: { x: 30, y: 8 } });
  await page.keyboard.press("f");
  await expect(page.locator('[data-testid="editor-frame"][data-focused]')).toHaveAttribute("data-frame", "s2");
  await expect(page.getByTestId("composer-target")).toHaveText("Invoices · /invoices");
  await expect(page.locator('[data-frame="s2"] iframe')).toHaveAttribute("data-loaded", "", { timeout: 60_000 });
  let sent: { selection: { src: string }; screen?: { route: string; page?: string } } | null = null;
  await page.route("**/api/edit", (r) => {
    sent = r.request().postDataJSON() as typeof sent;
    return r.fulfill({ status: 400, json: { ok: false, error: "held by the test", reason: "test" } });
  });
  await page.keyboard.press("ControlOrMeta+k");
  await page.keyboard.type("Overdue rows louder");
  await page.screenshot({ path: info.outputPath("focus-chip.png") });
  if (process.env.INSPA_SHOTS) await page.screenshot({ path: `${process.env.INSPA_SHOTS}/focus-chip.png` });
  // Sending keeps the focus: the composer opening from the focused screen doesn't clear it.
  await page.keyboard.press("Enter");
  await expect.poll(() => sent, { timeout: 10_000 }).not.toBeNull();
  expect(sent!.selection.src.startsWith(`${src.pageFile}:`)).toBe(true);
  expect(sent!.screen).toEqual({ route: "/invoices", page: src.pageFile });
  await expect(page.locator('[data-testid="editor-frame"][data-focused]')).toHaveAttribute("data-frame", "s2");
  // Esc out of the composer, then out of focus: the route leaves the chip with the focus.
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(page.locator('[data-testid="editor-frame"][data-focused]')).toHaveCount(0);
  await expect(page.getByTestId("composer-target")).toHaveText("Invoices");
});

// SR-3 (#1140): with Interact on, a link clicked inside a frame navigates it. The header shows the page it landed on
// with "Keep /customers", the next prompt carries the landed route, and Keep makes it the screen's route.
test("a frame that followed a link: the prompt carries the landed route, and Keep rewrites the screen's route", async ({ page }, info) => {
  test.setTimeout(120_000);
  await open(page);
  await page
    .locator('[data-frame="s2"]')
    .getByTestId("editor-frame-header")
    .click({ position: { x: 30, y: 8 } });
  await page.keyboard.press("f");
  await expect(page.locator('[data-frame="s2"] iframe')).toHaveAttribute("data-loaded", "", { timeout: 60_000 });
  const inv = page.frameLocator('[data-frame="s2"] iframe');
  await expect(inv.locator("h1")).toHaveText("Invoices", { timeout: 30_000 });
  await page.keyboard.press("i");
  await expect(page.getByTestId("editor-interact-banner")).toBeVisible();
  const iframe = page.locator('[data-frame="s2"] iframe');
  const f = await iframe.evaluate((el: HTMLIFrameElement) => {
    const r = el.getBoundingClientRect();
    return { x: r.left, y: r.top, k: r.width / el.offsetWidth };
  });
  const r = await inv
    .getByRole("link", { name: "Customers", exact: true })
    .first()
    .evaluate((el) => {
      const b = el.getBoundingClientRect();
      return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
    });
  await page.mouse.click(f.x + r.x * f.k, f.y + r.y * f.k);
  await expect(inv.locator("h1")).toHaveText("Customers");
  const header = page.locator('[data-frame="s2"]').getByTestId("editor-frame-header");
  await expect(header.getByTestId("editor-frame-landed")).toHaveText("→ /customers");
  await expect(header.getByTestId("editor-frame-keep")).toHaveText("Keep /customers");
  await page.keyboard.press("Escape");
  await page.screenshot({ path: info.outputPath("drift-header.png") });
  if (process.env.INSPA_SHOTS) await page.screenshot({ path: `${process.env.INSPA_SHOTS}/drift-header.png` });
  // The next prompt is about the page the frame shows now.
  let sent: { route?: string; selection: { src: string }; screen?: { route: string; page?: string } } | null = null;
  await page.route("**/api/edit", (rt) => {
    sent = rt.request().postDataJSON() as typeof sent;
    return rt.fulfill({ status: 400, json: { ok: false, error: "held by the test", reason: "test" } });
  });
  // Still focused: the chip names the page the frame shows now.
  await expect(page.getByTestId("composer-target")).toHaveText("Invoices · /customers");
  // The app's frame has the keyboard after the click inside it: take it back by clicking the composer.
  await page.getByTestId("composer-input").click();
  await page.keyboard.type("Calmer header");
  await page.keyboard.press("Enter");
  await expect.poll(() => sent, { timeout: 10_000 }).not.toBeNull();
  expect(sent!.route).toBe("/customers");
  expect(sent!.screen?.route).toBe("/customers");
  expect(sent!.selection.src).toMatch(/^src\/customers\/CustomersPage\.tsx:\d+/);
  // Keep: the screen's route becomes /customers (saved to the layout), and the drift is gone.
  await page.keyboard.press("Escape");
  // The response, not the request (#1368): the server writes the layout before it answers, so the reseed in
  // `finally` comes after that write. Waiting on the request alone let the write land after the reseed, and the next
  // test in this worker found the Invoices screen on /customers.
  const saved = page.waitForResponse((rs) => rs.url().endsWith("/api/workspace") && rs.request().method() === "PUT");
  try {
    await header.getByTestId("editor-frame-keep").click();
    const ws = (await saved).request().postDataJSON() as { screens: Array<{ id: string; route: string }> };
    expect(ws.screens.find((x) => x.id === "s2")!.route).toBe("/customers");
    await expect(header.getByTestId("editor-frame-landed")).toHaveCount(0);
  } finally {
    // Put the layout back for the tests after this one, whatever happened.
    seedWorkspace(app, WORKSPACE);
  }
});

test("with nothing selected, a prompt on an app with no router config starts an open run that lands (#1224, #1134)", async ({ page }, info) => {
  test.setTimeout(120_000);
  // The demo's own routes (`router: "links"`, every route from src/layout/Sidebar.tsx), not withRouter's.
  const routes = page.waitForResponse((r) => r.url().endsWith("/api/routes"));
  await open(page);
  const listed = (await (await routes).json()) as { router: string; routes: Array<{ source: string }> };
  expect(listed.router).toBe("links");
  expect(listed.routes.every((r) => r.source === "link")).toBe(true);
  await expect(page.getByTestId("composer-target")).toHaveCount(0);
  await page.keyboard.press("ControlOrMeta+k");
  await page.keyboard.type("Make the overdue rows louder");
  const edit = page.waitForRequest((r) => r.url().endsWith("/api/edit") && r.method() === "POST");
  await page.keyboard.press("Enter");
  // #1134: no routes file is needed: the prompt is an open run (no selection), which the agent plans before it edits.
  const body = (await edit).postDataJSON() as { prompt: string; selection?: unknown; target?: { kind: string }; route?: string };
  expect(body.prompt).toBe("Make the overdue rows louder");
  expect(body.selection).toBeUndefined();
  expect(body.target?.kind).toBe("open");
  expect(body.route).toBeUndefined();
  await expect(page.getByTestId("chat-entry").first()).toBeVisible({ timeout: 1000 });
  await expect(page.getByTestId("chat-entry").last()).toHaveAttribute("data-status", "landed", { timeout: 60_000 });
  await expect(page.getByTestId("run-failure")).toHaveCount(0);
  await expect(page.getByText("Couldn't find where this app declares its routes")).toHaveCount(0);
  await page.screenshot({ path: info.outputPath("composer-unselected-landed.png") });
});

test("with nothing selected, an image dropped on the composer rides the open run's request to the agent (#1270, OP-3)", async ({ page }, info) => {
  test.setTimeout(120_000);
  // #1521: keep a copy of each /api/edit stream as the editor reads it. Asking the browser for a streamed body
  // afterwards (`res.text()`) fails under load with "No data found for resource" once it has dropped the buffer.
  await page.addInitScript(() => {
    const w = window as unknown as { __editStreams?: Promise<string>[] };
    w.__editStreams = [];
    const real = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      const res = await real(input, init);
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (!url.endsWith("/api/edit") || !res.body) return res;
      const [mine, copy] = res.body.tee();
      w.__editStreams!.push(new Response(copy).text());
      return new Response(mine, { status: res.status, statusText: res.statusText, headers: res.headers });
    };
  });
  await open(page);
  await expect(page.getByTestId("composer-target")).toHaveCount(0);
  await page.keyboard.press("ControlOrMeta+k");
  // A real 1×1 PNG, dropped on the composer as a file from the desktop would be.
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
  const dropped = await page.evaluateHandle((b64) => {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const dt = new DataTransfer();
    dt.items.add(new File([bytes], "reference.png", { type: "image/png" }));
    return dt;
  }, png);
  await page.getByTestId("composer-input").dispatchEvent("drop", { dataTransfer: dropped });
  // The image is read before the prompt goes, or the request would leave without it.
  await expect(page.getByTestId("composer-attachment")).toHaveCount(1);
  await expect(page.getByTestId("composer-attachment")).toHaveAttribute("data-status", "attached");
  await page.getByTestId("composer-input").focus();
  await page.keyboard.type("Match the overdue rows to this reference");
  const edit = page.waitForResponse((r) => r.url().endsWith("/api/edit") && r.request().method() === "POST", { timeout: 60_000 });
  await page.keyboard.press("Enter");
  const res = await edit;
  const body = res.request().postDataJSON() as { selection?: unknown; target?: { kind: string }; images?: Array<{ mediaType: string; data: string }> };
  expect(body.selection).toBeUndefined();
  expect(body.target?.kind).toBe("open");
  expect(body.images).toHaveLength(1);
  expect(body.images?.[0]?.mediaType).toBe("image/png");
  expect(body.images?.[0]?.data).toBe(png);
  // This run's own line lands (earlier runs in this daemon have landed too, so not the stack's count). Watched before
  // the stream is read to its end: a landed line folds away after a while, and under load that came first (#1521).
  const line = page.getByTestId("chat-entry").filter({ hasText: "Match the overdue rows to this reference" });
  await expect(line).toHaveAttribute("data-status", "landed", { timeout: 60_000 });
  // The agent got it: the fake agent says how many reference images reached it, in the run's stream.
  const stream = await page.evaluate(() => Promise.all((window as unknown as { __editStreams: Promise<string>[] }).__editStreams));
  expect(stream.join("\n")).toContain("received 1 image");
  await expect(page.getByTestId("run-failure")).toHaveCount(0);
  await page.screenshot({ path: info.outputPath("composer-unselected-image-landed.png") });
});

test("two selected screens and one prompt start two runs", async ({ page }) => {
  test.setTimeout(180_000);
  await withRouter(page);
  await open(page);
  const frames = page.getByTestId("editor-frame");
  const a = await box(frames.nth(0));
  const b = await box(frames.nth(1));
  await page.mouse.move(a.x + 10, a.y + a.height + 40);
  await page.mouse.down();
  await page.mouse.move(b.x + 20, b.y + b.height - 20, { steps: 6 });
  await page.mouse.up();
  await expect(page.locator('[data-testid="editor-frame"][data-selected]')).toHaveCount(2);
  // One chip per selected screen, each with its own ×.
  await expect(page.getByTestId("composer-target")).toHaveText(["Dashboard", "Invoices"]);
  const srcs: string[] = [];
  page.on("request", (r) => {
    if (r.url().endsWith("/api/edit") && r.method() === "POST") srcs.push((r.postDataJSON() as { selection: { src: string } }).selection.src);
  });
  await page.keyboard.press("ControlOrMeta+k");
  await page.keyboard.type("Denser stat cards");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("chat-entry").first()).toBeVisible({ timeout: 1000 });
  await expect(page.locator('[data-testid="chat-entry"][data-status="landed"]')).toHaveCount(2, { timeout: 120_000 });
  expect(srcs).toHaveLength(2);
});

// Part 4 (#609, CM-4): a selected element is the target. Its chip reads its name, the placeholder names it, and the
// prompt is sent where the element is written (its `data-inspa-src`), with no route lookup. ⌫ at the start of the
// input takes the element chip off and the prompt goes to the element's screen.
for (const theme of ["light", "dark"] as const) {
  test(`a selected StatusPill is the chip and the edit's selection; ⌫ sends to its screen instead (${theme})`, async ({ page }, info) => {
    test.setTimeout(180_000);
    await open(page, theme);
    await selectByName(page, "Invoices");
    const iframe = page.getByTestId("editor-frame").nth(1).locator("iframe.ed-app");
    await expect(iframe).toHaveAttribute("data-loaded", "", { timeout: 60_000 });
    const pillEl = page.frameLocator('[data-testid="editor-frame"] >> nth=1 >> iframe.ed-app').locator(".pill").first();
    await expect(pillEl).toBeVisible({ timeout: 60_000 });
    // The app can still be swapping its loading card for the table (#1368: locally this selected InvoicesLoadingStatus,
    // or nothing, 2 runs in 4), so the pill's box is measured again and the click repeated until it selects the pill.
    await expect(async () => {
      const f = await iframe.evaluate((el: HTMLIFrameElement) => {
        const r = el.getBoundingClientRect();
        return { x: r.left, y: r.top, k: r.width / el.offsetWidth };
      });
      const r = await pillEl.evaluate((el) => {
        const b = el.getBoundingClientRect();
        return { x: b.left, y: b.top, width: b.width, height: b.height };
      });
      // ⌘-click (Ctrl) reaches the deepest element: the pill itself, not the table round it.
      const at = { x: f.x + (r.x + r.width / 2) * f.k, y: f.y + (r.y + r.height / 2) * f.k };
      await page.mouse.move(at.x, at.y);
      await page.keyboard.down("Control");
      await page.mouse.move(at.x + 1, at.y);
      await page.mouse.down();
      await page.mouse.up();
      await page.keyboard.up("Control");
      await expect(page.getByTestId("editor-sel")).toHaveAttribute("data-name", "StatusPill", { timeout: 3000 });
    }).toPass({ timeout: 30_000 });
    await expect(page.getByTestId("composer-target")).toHaveText("StatusPill");
    await page.keyboard.press("ControlOrMeta+k");
    await expect(page.getByTestId("composer-input")).toHaveAttribute("placeholder", "Describe a change");
    await page.keyboard.type("Softer pill");
    await page.screenshot({ path: info.outputPath(`composer-element-chip-${theme}.png`) });
    const edit = page.waitForRequest((q) => q.url().endsWith("/api/edit") && q.method() === "POST");
    const t0 = Date.now();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("chat-entry").first()).toBeVisible({ timeout: 1000 });
    expect(Date.now() - t0).toBeLessThan(1500);
    const body = (await edit).postDataJSON() as {
      prompt: string;
      selection: { src: string; scope?: string; definition?: string; component?: string };
      route?: string;
    };
    // StatusPill doesn't pass its props to its span, so the page stamps no use (`data-inspa-usage`): the element is
    // where it is written, the span in StatusPill.tsx (an instance stamped with its use goes there, hostComposer.test.ts).
    const line =
      readFileSync(join(app, "src/components/StatusPill.tsx"), "utf8")
        .split(/\r?\n/)
        .findIndex((l) => l.includes("<span")) + 1;
    expect(body.selection.src).toMatch(new RegExp(`StatusPill\\.tsx:${line}:\\d+$`));
    expect(body.selection.component).toBe("StatusPill");
    expect(body.route).toBe("/invoices");
    expect(body.prompt).toBe("Softer pill\n\nScreen: Invoices (/invoices)");
    await expect(page.getByTestId("chat-entry").last()).toHaveAttribute("data-status", "landed", { timeout: 60_000 });
    // ⌫ at the start of an empty input: the element chip goes, the screen is the target.
    await page.keyboard.press("ControlOrMeta+k");
    await page.keyboard.press("Backspace");
    await expect(page.getByTestId("composer-target")).toHaveText("Invoices");
    await expect(page.getByTestId("composer-input")).toHaveAttribute("placeholder", "Describe a change");
  });
}

// Part 6 (#609, CM-1 / CM-10 offline): while the browser says it is offline the composer reads "Offline", prompts
// queue locally (no edit is sent, the input still clears) and, once it is back online, the queue goes in the order it
// was sent, each with the screen it was sent for. Playwright's setOffline would also cut the page off from the local
// server and its run stream, so the test sets navigator.onLine itself and fires the browser's own offline/online events.
async function setOnline(page: Page, online: boolean) {
  await page.evaluate((on) => {
    Object.defineProperty(navigator, "onLine", { configurable: true, get: () => on });
    window.dispatchEvent(new Event(on ? "online" : "offline"));
  }, online);
}

test("offline, prompts queue locally and go in order once the connection is back", async ({ page }, info) => {
  test.setTimeout(180_000);
  await withRouter(page);
  await open(page);
  const edits: { prompt: string; route?: string }[] = [];
  page.on("request", (r) => {
    if (r.url().endsWith("/api/edit") && r.method() === "POST") edits.push(r.postDataJSON() as { prompt: string; route?: string });
  });
  await setOnline(page, false);
  const composer = page.getByTestId("composer");
  await expect(composer).toHaveAttribute("data-offline", "");
  await expect(page.getByTestId("composer-offline-rest")).toHaveText("Offline · prompts queue");

  await selectByName(page, "Invoices");
  await page.keyboard.press("ControlOrMeta+k");
  await page.keyboard.type("Overdue rows louder");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("composer-input")).toHaveValue("");
  await expect(page.getByTestId("composer-offline")).toHaveText("Offline · 1 queued");
  await page.keyboard.press("Escape");

  // The second one is for another screen: each queued prompt keeps the target it was sent with.
  await selectByName(page, "Dashboard");
  await page.keyboard.press("ControlOrMeta+k");
  await page.keyboard.type("Calmer header");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("composer-offline")).toHaveText("Offline · 2 queued");
  await page.screenshot({ path: info.outputPath("composer-offline-queued.png") });
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("composer-offline-rest")).toHaveText("Offline · 2 queued");
  await page.screenshot({ path: info.outputPath("composer-offline-rest.png") });
  await page.emulateMedia({ colorScheme: "dark" });
  await page.screenshot({ path: info.outputPath("composer-offline-rest-dark.png") });
  await page.emulateMedia({ colorScheme: "light" });
  await page.waitForTimeout(300);
  expect(edits).toHaveLength(0);
  await expect(page.getByTestId("chat-entry")).toHaveCount(0);

  await setOnline(page, true);
  await expect(composer).not.toHaveAttribute("data-offline", "");
  await expect(page.getByTestId("composer-offline-rest")).toHaveCount(0);
  await expect(page.getByTestId("chat-entry").first()).toBeVisible({ timeout: 2000 });
  await expect.poll(() => edits.length, { timeout: 60_000 }).toBe(2);
  expect(edits.map((e) => [e.prompt.split("\n")[0], e.route])).toEqual([
    ["Overdue rows louder", "/invoices"],
    ["Calmer header", "/dashboard"],
  ]);
  await expect(page.locator('[data-testid="chat-entry"][data-status="landed"]')).toHaveCount(2, { timeout: 90_000 });
});

