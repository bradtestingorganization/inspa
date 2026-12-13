// Sheets of the editor (#586; master doc › E12 Surfaces SF-1, C10 Settings and Connections, C02 Home, E15 FR-17), on
// the Ledgerly demo with INSPA_AGENT=fake and a throwaway config dir (Home's folders live "on this computer"):
//   1. ⌘, opens Settings; Esc closes it and focus goes back to the opener. Mark menu › Connections opens Connections.
//   2. Connections shows the fake agent as connected and the MCP server as Stopped; Copy puts the exact MCP command on
//      the clipboard. A cost cap saves through `/api/settings` and is still there after a reload; $0 is refused plainly.
//   3. Home is a Full sheet. The + beside Folders makes a folder and puts it into rename (no New folder row, no drag
//      hint); a design dragged onto it is filed after a reload; folders show no context count.
//   4. A pasted link as context writes a file under the project's inspa/context/ and the project shows Context · 1.
//   5. Share › Snapshot (route answered by page.route: nothing calls GitHub) shows the public notice once, then the link.
//   6. No git words in these sheets while "I ship code" is off.
import type { ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

// Terms › "Words the app doesn't use (unless I ship code is on)". "Repo" alone is allowed ("Link to a repo", C02's
// "Projects · one per repo").
const GIT_WORDS = /\b(PR|MR|branch|branches|commit|commits|pull|push|merge|rebase|diff|git)\b/i;

const WORKSPACE = {
  schemaVersion: 2,
  screens: [
    { id: "s1", route: "/dashboard", label: "Dashboard", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 },
    { id: "s2", route: "/invoices", label: "Invoices", viewport: "desktop", x: 1440, y: 0, w: 1280, h: 800 },
  ],
  sections: [],
};

test.describe.configure({ mode: "serial" });

test.describe("sheets: Settings, Connections, Home, Add context, Share (#586)", () => {
  let app = "";
  let config = "";
  let inspa: ChildProcess | undefined;
  let baseUrl = "";

  test.beforeAll(async () => {
    test.setTimeout(120_000);
    app = makeDemoCopy(".e2e-editor-sheets-");
    seedWorkspace(app, WORKSPACE);
    config = mkdtempSync(join(tmpdir(), "inspa-e2e-config-"));
    const started = await startInspa(app, { INSPA_CONFIG_DIR: config });
    inspa = started.child;
    baseUrl = started.url;
  });

  test.afterAll(async () => {
    if (inspa) await killTree(inspa);
    if (app) await removeDir(app);
    if (config) await removeDir(config);
  });

  async function open(page: Page): Promise<void> {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(new URL("/", baseUrl).toString());
    await expect(page.getByTestId("editor-frame")).toHaveCount(2, { timeout: 30_000 });
    // The first open's pages bar ("Add N more") mounts after the frames and refits the camera under it (Canvas.tsx,
    // useSafeAreaCamera), moving every frame down; a header hovered before that loses its hover and hides its chips.
    await expect(page.getByTestId("editor-pages-bar")).toBeVisible({ timeout: 15_000 });
  }

  async function noGitWords(scope: Locator): Promise<void> {
    // The MCP command is a command to paste, and the "I ship code" switch's own description names what it turns on
    // (Terms › I ship code); everything else is checked.
    const text = (await scope.innerText())
      .replace(/claude mcp add inspa -- inspa mcp/g, "")
      .replace(/Shows code words, Open pull request, Push and the terminal\./g, "");
    expect(text, "sheet text").not.toMatch(GIT_WORDS);
  }

  test("1. ⌘, opens Settings, Esc returns focus to the opener; mark › Connections opens Connections", async ({ page }) => {
    await open(page);
    const mark = page.getByTestId("editor-mark");
    await mark.focus();
    await page.keyboard.press("ControlOrMeta+Comma");
    const sheet = page.getByRole("dialog", { name: "Settings" });
    await expect(sheet).toBeVisible();
    await expect(page.getByTestId("editor-settings-general")).toBeVisible();
    // Focus is inside the sheet while it is open.
    expect(await sheet.evaluate((el) => el.contains(document.activeElement))).toBe(true);
    await page.keyboard.press("Escape");
    await expect(sheet).toHaveCount(0);
    await expect(mark).toBeFocused();

    await mark.click();
    await page.getByTestId("editor-menu-connections").click();
    await expect(page.getByRole("dialog", { name: "Settings" })).toBeVisible();
    await expect(page.getByTestId("editor-settings-connections")).toBeVisible();
    await expect(page.getByTestId("editor-settings-tab-connections")).toHaveAttribute("aria-current", /page|true/);
  });

  test("2. Connections: fake agent connected, MCP stopped, cost cap saved after a reload, Copy puts the MCP command on the clipboard", async ({
    page,
    context,
  }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await open(page);
    await page.keyboard.press("ControlOrMeta+Comma");
    await page.getByTestId("editor-settings-tab-connections").click();
    const agents = page.getByTestId("editor-conn-agents");
    await expect(agents.getByTestId("editor-conn-agent-fake")).toContainText("Connected", { timeout: 15_000 });

    // The MCP server's state comes from `/api/mcp/status` (#314): nothing runs `inspa mcp` for this throwaway project.
    await expect(page.getByTestId("editor-conn-mcp")).toContainText("Stopped");

    // The cost cap saves through `/api/settings` (#314) and is there after a reload.
    const cap = page.getByTestId("editor-conn-cap-fake");
    await expect(cap).toBeEnabled();
    await cap.fill("0");
    await cap.press("Enter");
    await expect(page.getByTestId("editor-conn-cap-state-fake")).toContainText("more than $0");
    await cap.fill("5");
    await cap.press("Enter");
    await expect(page.getByTestId("editor-conn-cap-state-fake")).toContainText("Saved");
    const saved = (await (await page.request.get(new URL("/api/settings", baseUrl).toString())).json()) as {
      settings: { costCaps?: Record<string, number> };
    };
    expect(saved.settings.costCaps).toEqual({ fake: 5 });
    expect(JSON.parse(readFileSync(join(app, ".inspa", "settings.json"), "utf8")).costCaps).toEqual({ fake: 5 });

    await expect(page.getByTestId("editor-conn-mcp-cmd")).toHaveValue("claude mcp add inspa -- inspa mcp");
    await page.getByTestId("editor-conn-mcp-copy").click();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("claude mcp add inspa -- inspa mcp");
    await noGitWords(page.getByRole("dialog", { name: "Settings" }));

    await open(page);
    await page.keyboard.press("ControlOrMeta+Comma");
    await page.getByTestId("editor-settings-tab-connections").click();
    await expect(page.getByTestId("editor-conn-cap-fake")).toHaveValue("5.00", { timeout: 15_000 });

    // Emptying the field removes the cap (`costCaps: { fake: null }`), and it stays removed after a reload.
    const again = page.getByTestId("editor-conn-cap-fake");
    await again.fill("");
    await again.press("Enter");
    await expect(page.getByTestId("editor-conn-cap-state-fake")).toContainText("No cap");
    const cleared = (await (await page.request.get(new URL("/api/settings", baseUrl).toString())).json()) as {
      settings: { costCaps?: Record<string, number> };
    };
    expect(cleared.settings.costCaps ?? {}).toEqual({});
    await open(page);
    await page.keyboard.press("ControlOrMeta+Comma");
    await page.getByTestId("editor-settings-tab-connections").click();
    await expect(page.getByTestId("editor-conn-agent-fake")).toContainText("Connected", { timeout: 15_000 });
    await expect(page.getByTestId("editor-conn-cap-fake")).toHaveValue("");
  });

  test("3. Home is a Full sheet; a design dragged onto a new folder stays filed after a reload", async ({ page }) => {
    await open(page);
    await page.keyboard.press("ControlOrMeta+Shift+KeyH");
    const home = page.getByRole("dialog", { name: "Home" });
    await expect(home).toBeVisible();
    await expect(home).toHaveClass(/e-sheet--full/);
    // Home is its own top level: nothing of the loaded project shows through (its name, Share, Send to dev, the composer,
    // the runs, History, the frames and their headers, pins).
    for (const id of ["editor-project", "editor-share", "editor-handoff", "editor-steps", "composer-wrap", "runs-stack", "editor-rail", "editor-inspector"]) {
      await expect(page.getByTestId(id), id).toBeHidden();
    }
    await expect(page.getByTestId("editor-frame").first()).toBeHidden();

    // C02 (#884): New folder is a + beside the Folders heading, not a row, and there is no drag hint under the folders.
    const nav = home.getByRole("navigation", { name: "Home" });
    const plus = nav.getByRole("button", { name: "New folder" });
    await expect(plus).toBeVisible();
    await expect(plus).toHaveAttribute("title", "New folder");
    await expect(page.getByTestId("editor-home-folders")).not.toContainText("New folder");
    await expect(nav).not.toContainText("Drag a design");

    // The + makes the folder at once and puts its name into rename, all selected.
    await plus.click();
    const nameField = page.getByTestId("editor-home-folder-name");
    await expect(nameField).toBeFocused();
    await expect(nameField).toHaveValue("New folder");
    expect(await nameField.evaluate((el: HTMLInputElement) => [el.selectionStart, el.selectionEnd])).toEqual([0, "New folder".length]);
    const made = (await (await page.request.get(new URL("/api/home/folders", baseUrl).toString())).json()) as {
      folders: Array<{ id: string; name: string }>;
    };
    expect(made.folders.map((f) => f.name)).toEqual(["New folder"]);
    await expect(home.getByRole("region", { name: "New folder" })).toBeVisible();

    // Typing replaces the name; Enter renames the folder the + made (still one folder).
    await page.keyboard.type("Client work");
    await page.keyboard.press("Enter");
    const folder = page.locator(".ed-home-folder").filter({ hasText: "Client work" }).first();
    await expect(folder).toBeVisible();
    const renamed = (await (await page.request.get(new URL("/api/home/folders", baseUrl).toString())).json()) as {
      folders: Array<{ id: string; name: string }>;
    };
    expect(renamed.folders.map((f) => f.name)).toEqual(["Client work"]);
    expect(renamed.folders[0]?.id).toBe(made.folders[0]?.id);
    await expect(nav).not.toContainText("Drag a design");
    // Folders only group things: no context count on a folder.
    await expect(page.getByTestId("editor-home-folders")).not.toContainText("Context ·");

    // A new folder opens empty; the design is under Unfiled.
    await expect(home.getByRole("region", { name: "Client work" })).toBeVisible();
    await page
      .getByTestId("editor-home-folder-unfiled")
      .getByRole("button", { name: /Unfiled/ })
      .click();
    await expect(home.getByRole("region", { name: "Unfiled" })).toBeVisible();
    const item = page.locator('[data-testid^="editor-home-item-"]').first();
    await expect(item).toBeVisible({ timeout: 15_000 });
    const name = (await item.locator("b").innerText()).trim();
    await item.dragTo(folder);
    await expect(folder.getByRole("button").first()).toHaveAccessibleName("Client work 1");

    await page.reload();
    await expect(page.getByTestId("editor-frame")).toHaveCount(2, { timeout: 30_000 });
    await page.keyboard.press("ControlOrMeta+Shift+KeyH");
    await expect(page.getByRole("dialog", { name: "Home" })).toBeVisible();
    // Opened right after the load, Home still lists the open project once the session reports it.
    await expect(page.locator('[data-testid^="editor-home-project-"]').first()).toBeVisible({ timeout: 15_000 });
    await page.locator(".ed-home-folder").filter({ hasText: "Client work" }).first().getByRole("button").first().click();
    await expect(page.getByTestId("editor-home-items")).toContainText(name);
    const stored = JSON.parse(readFileSync(join(config, "home-folders.json"), "utf8")) as { filed?: unknown[] };
    expect(stored.filed ?? []).toHaveLength(1);
    await noGitWords(page.getByRole("dialog", { name: "Home" }));
  });

  test("4. a pasted link as context writes into inspa/context/ and the project shows Context · 1", async ({ page }) => {
    await open(page);
    await page.keyboard.press("ControlOrMeta+Shift+KeyH");
    await expect(page.getByRole("dialog", { name: "Home" })).toBeVisible();
    await page.locator('[data-testid^="editor-home-project-"]').first().click();
    await expect(page.getByTestId("editor-home-context-count")).toHaveText("Context · 0");
    await page.getByRole("button", { name: "Paste a link" }).click();
    await page.getByTestId("editor-home-context-url").fill("https://example.test/brief");
    await page.getByTestId("editor-home-context-add").click();
    await expect(page.getByTestId("editor-home-context-count")).toHaveText("Context · 1");
    const dir = join(app, "inspa", "context");
    expect(existsSync(dir)).toBe(true);
    const files = readdirSync(dir).filter((f) => !f.startsWith("."));
    expect(files).toHaveLength(1);
    expect(readFileSync(join(dir, files[0]!), "utf8")).toContain("https://example.test/brief");
  });

  test("5. Share › Snapshot shows the public notice once, posts, and shows the link", async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    let acknowledged = false;
    const posts: Array<Record<string, unknown>> = [];
    await page.route("**/api/share/snapshot", async (route) => {
      const req = route.request();
      if (req.method() === "GET") {
        return route.fulfill({
          json: {
            support: { ok: true, siteUrl: "https://example.github.io/ledgerly/" },
            publicAcknowledged: acknowledged,
            publicNotice: "Snapshot links are public: anyone with the link can open them.",
          },
        });
      }
      const body = req.postDataJSON() as Record<string, unknown>;
      posts.push(body);
      if (body.publicAcknowledged) acknowledged = true;
      return route.fulfill({ json: { ok: true, url: `https://example.github.io/ledgerly/s/${posts.length}/` } });
    });
    await open(page);
    // Invoices' frame menu › Share link… (FR-17) selects Invoices and opens the Share popover (SH-16).
    const invoices = page.locator('[data-frame="s2"]');
    // ⋯ shows only while its header is hovered (V3-02 T-CV-07). On a busy runner the camera can still be settling
    // after the pages bar's refit, moving the header from under a hover made too early, and ⋯ hides again (#1519: a
    // 30 s timeout on "element is not visible"). Wait for the camera to rest, then hover and press ⋯ until its menu opens.
    await expect(page.getByTestId("editor-canvas")).not.toHaveAttribute("data-flying", "");
    const chip = invoices.getByTestId("editor-frame-menu-chip");
    await expect(async () => {
      // A press on an open menu's ⋯ closes it again: press only while it is shut.
      if ((await chip.getAttribute("aria-expanded")) !== "true") {
        await invoices.getByTestId("editor-frame-header").hover();
        await chip.click({ timeout: 2_000 });
      }
      await expect(page.getByTestId("editor-frame-menu")).toBeVisible({ timeout: 2_000 });
    }).toPass({ timeout: 20_000 });
    await page.getByTestId("editor-frame-menu").getByRole("menuitem", { name: "Share link…" }).click();
    await expect(invoices).toHaveAttribute("data-selected", "");
    await expect(page.getByTestId("editor-share-links")).toBeVisible();
    await page.getByTestId("editor-share-snapshot").click();
    await expect(page.getByTestId("editor-share-notice")).toBeVisible();
    expect(posts).toHaveLength(0);
    await page.getByTestId("editor-share-notice-ok").click();
    await expect(page.getByTestId("editor-share-link")).toHaveValue(/\/s\/1\/$/);
    expect(posts[0]).toMatchObject({ publicAcknowledged: true });
    await noGitWords(page.getByTestId("editor-share-links"));

    // The island's Share, with Invoices still selected: no notice the second time.
    await page.keyboard.press("Escape");
    await page.getByTestId("editor-share").click();
    await page.getByTestId("editor-share-snapshot").click();
    await expect(page.getByTestId("editor-share-link")).toHaveValue(/\/s\/2\/$/);
    await expect(page.getByTestId("editor-share-notice")).toHaveCount(0);
    expect(posts[1]?.publicAcknowledged).toBeUndefined();
    // The selected frame alone went with both.
    for (const p of posts) {
      expect(JSON.stringify(p.frames)).toContain("/invoices");
      expect(JSON.stringify(p.frames)).not.toContain("/dashboard");
    }
  });

  test("6. no git words in Settings, Shortcuts or Home while I ship code is off; Send to dev, not Hand off", async ({ page }) => {
    await open(page);
    await page.keyboard.press("ControlOrMeta+Comma");
    const settings = page.getByRole("dialog", { name: "Settings" });
    await expect(page.getByTestId("editor-settings-shipcode")).not.toBeChecked();
    for (const tab of ["general", "appearance", "agents", "connections", "shortcuts"]) {
      const t = page.getByTestId(`editor-settings-tab-${tab}`);
      await expect(t).toHaveCount(1);
      await t.click();
      await noGitWords(settings);
    }
    await page.keyboard.press("Escape");
    await page.getByTestId("editor-mark").click();
    await expect(page.getByTestId("editor-menu")).not.toContainText(/hand off/i);
    await expect(page.getByTestId("editor-menu")).not.toContainText(GIT_WORDS);
    await page.getByTestId("editor-menu-shortcuts").click();
    const shortcuts = page.getByRole("dialog", { name: "Keyboard shortcuts" });
    await expect(shortcuts).toBeVisible();
    await noGitWords(shortcuts);
    await page.keyboard.press("Escape");
    await expect(shortcuts).toHaveCount(0);

    // A repo project's primary button says Send to dev; "I ship code" turns it into Open pull request.
    const primary = page.getByTestId("editor-handoff");
    await expect(primary).toHaveAccessibleName(/^Send to dev/);
    await expect(primary).not.toHaveAccessibleName(/hand off/i);
    await page.keyboard.press("ControlOrMeta+Comma");
    await page.getByTestId("editor-settings-tab-general").click();
    await page.getByTestId("editor-settings-shipcode").check();
    await page.keyboard.press("Escape");
    await expect(primary).toHaveAccessibleName(/^Open pull request/);
    await page.keyboard.press("ControlOrMeta+Comma");
    await page.getByTestId("editor-settings-tab-general").click();
    await page.getByTestId("editor-settings-shipcode").uncheck();
    await page.keyboard.press("Escape");
    await expect(primary).toHaveAccessibleName(/^Send to dev/);
  });

  // Polish evidence (docs/polish.md): each sheet in both themes. Written to test-results/editor-sheets-shots/.
  test("7. polish: Settings, Connections, Home and Shortcuts in light and dark", async ({ browser }) => {
    test.setTimeout(90_000);
    // Its own context so the open/close video is recorded whatever the project's video setting is.
    const context = await browser.newContext({ recordVideo: { dir: join("test-results", "editor-sheets-video"), size: { width: 1440, height: 900 } } });
    const page = await context.newPage();
    await open(page);
    const out = join("test-results", "editor-sheets-shots");
    for (const theme of ["light", "dark"] as const) {
      await page.evaluate((t) => document.documentElement.setAttribute("data-theme", t), theme);
      await page.keyboard.press("ControlOrMeta+Comma");
      await expect(page.getByRole("dialog", { name: "Settings" })).toBeVisible();
      await page.waitForTimeout(300);
      await page.screenshot({ path: join(out, `settings-general-${theme}.png`) });
      await page.getByTestId("editor-settings-tab-connections").click();
      await page.screenshot({ path: join(out, `settings-connections-${theme}.png`) });
      await page.keyboard.press("Escape");
      await page.keyboard.press("ControlOrMeta+Shift+KeyH");
      await expect(page.getByRole("dialog", { name: "Home" })).toBeVisible();
      await page.waitForTimeout(300);
      await page.screenshot({ path: join(out, `home-${theme}.png`) });
      // Start something new with Explore from your design system open (P0-12).
      await page.getByTestId("editor-home-start-explore").click();
      await expect(page.getByTestId("editor-home-explore-start")).toBeEnabled({ timeout: 15_000 });
      await page.getByRole("region", { name: "Start something new" }).scrollIntoViewIfNeeded();
      await page.screenshot({ path: join(out, `home-explore-${theme}.png`) });
      await page.keyboard.press("Escape");
      await page.getByTestId("editor-mark").click();
      await page.getByTestId("editor-menu-shortcuts").click();
      await expect(page.getByRole("dialog", { name: "Keyboard shortcuts" })).toBeVisible();
      await page.waitForTimeout(300);
      await page.screenshot({ path: join(out, `shortcuts-${theme}.png`) });
      await page.keyboard.press("Escape");
    }
    await context.close();
  });

  test("8. Home › Explore from your design system says what it starts from and starts one draft", async ({ page }) => {
    await open(page);
    await page.keyboard.press("ControlOrMeta+Shift+KeyH");
    const home = page.getByRole("dialog", { name: "Home" });
    await expect(home).toBeVisible();
    await page.getByTestId("editor-home-start-explore").click();
    // `GET /api/explore` (P0-12): the project's own components and tokens, or the starter kit when it has none.
    const from = page.getByTestId("editor-home-explore-from");
    await expect(from).toContainText(/from your design system|The inspa starter kit/, { timeout: 15_000 });
    await expect(from).toContainText("Nothing in your project changes until you choose Make it real");
    // It names the project it starts in, like Add context's "Saved to …".
    await expect(from).toHaveText(/^In \S.*: /);
    await noGitWords(home);
    await page.getByTestId("editor-home-explore-start").click();
    await expect(home).toHaveCount(0);
    // The explore draft is drawn on the canvas (#1794): one sketch frame, no new live frame.
    await expect(page.locator('[data-scene] [data-kind="frame"][data-sketch]')).toHaveCount(1, { timeout: 15_000 });
    await expect(page.getByTestId("editor-frame")).toHaveCount(2);
  });
});
