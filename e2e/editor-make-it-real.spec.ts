// Playwright project `editor-make-it-real` (derived from this file, see e2e/projects.mjs): Make it real on a blank
// draft in the editor (#722, FR-19; master doc › Decisions › Words, Context, Wireframe kit; Terms › Make it real: "link
// it to a repo and choose where it lands"). Over the real daemon on two demo copies:
//   1. The draft's header has Make it real; it opens the repo picker: this project first, then the projects this
//      computer has opened (a throwaway recents.json under INSPA_CONFIG_DIR, never the real one).
//   2. Picking the other project links the draft to it: the draft is written there with the wireframe Button swapped
//      for the project's own Button, and the draft's context moves into that project's inspa/context/.
//   3. A toast says so with no git words, and the canvas is not moved.
//   4. On a draft canvas (no repo linked), the people island's Make it real opens the same picker, never the hand-off
//      (Terms › Make it real: "people island in drafts"). ⌘⇧↵ does the same in a draft.
//   5. Depth follows the file: the same canvas as a draft, a repo file and a repo file with "I ship code".
import type { ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

const GIT_WORDS = /\b(PR|MR|branch|commit|pull|push|merge|rebase|diff)\b/i;

let app = "";
let other = "";
let config = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.beforeAll(async ({ request }) => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-editor-make-real-");
  other = realpathSync.native(makeDemoCopy(".e2e-editor-make-real-to-"));
  config = mkdtempSync(join(tmpdir(), "inspa-e2e-make-real-config-"));
  writeFileSync(
    join(config, "recents.json"),
    JSON.stringify({ version: 1, projects: [{ path: other, name: "ledgerly-two", lastOpened: new Date().toISOString(), framework: "vite" }] }),
  );
  // The draft is held in a project that has the wireframe kit too ("wireframeKit": true), so its parts are kit parts.
  const configFile = join(app, "inspa.config.json");
  const own = existsSync(configFile) ? (JSON.parse(readFileSync(configFile, "utf8")) as object) : {};
  writeFileSync(configFile, `${JSON.stringify({ ...own, wireframeKit: true }, null, 2)}\n`);
  seedWorkspace(app, {
    schemaVersion: 2,
    screens: [{ id: "s1", route: "/invoices", label: "Invoices", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 }],
    flows: [],
    blankDrafts: [
      {
        id: "d1",
        draft: "welcome",
        x: 1400,
        y: 0,
        w: 640,
        h: 480,
        items: [{ id: "save", component: "WFButton", import: "@inspa/kit/wireframe", props: { label: "Save" }, x: 24, y: 136, w: 96, h: 32 }],
      },
    ],
  });
  const started = await startInspa(app, { INSPA_CONFIG_DIR: config });
  inspa = started.child;
  baseUrl = started.url;
  // The draft is on disk (as after Make code), with context of its own, stored with the draft until it is linked
  // (Decisions › Context).
  const made = await request.post(new URL("/api/drafts/blank", baseUrl).toString(), {
    headers: { origin: new URL(baseUrl).origin },
    data: { name: "welcome" },
  });
  expect(made.status(), await made.text()).toBe(200);
  mkdirSync(join(app, "inspa", "drafts", "welcome", "context"), { recursive: true });
  writeFileSync(join(app, "inspa", "drafts", "welcome", "context", "brief.md"), "Welcome screen brief: calm, one action.\n");
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  for (const d of [app, other]) if (d) await removeDir(d);
  if (config) rmSync(config, { recursive: true, force: true });
});

test("on a draft canvas the people island's Make it real opens the draft's repo picker, not the hand-off", async ({ page }, info) => {
  test.setTimeout(120_000);
  // The canvas is a draft (no repo linked: Decisions › "Files, not modes"); the demo copy itself sits in a work tree.
  await page.route("**/api/drafts/file", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ repoLinked: false }) }),
  );
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL("/", baseUrl).toString());
  await expect(page.getByTestId("editor-rail")).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('[data-frame="bd:d1"]')).toHaveCount(1, { timeout: 30_000 });

  const button = page.getByTestId("editor-handoff");
  await expect(button).toHaveText("Make it real");
  await expect(button).toHaveAttribute("data-tip", "Make it real: link this draft to a repo");
  await expect(page.getByTestId("editor-handoff-behaviour")).toHaveCount(0);
  // Zoomed in, the draft's header is off-screen: the picker still drops from the button pressed, in view.
  for (let i = 0; i < 4; i++) await page.getByTestId("editor-zoom-in").click();
  await button.click();
  const picker = page.getByTestId("editor-make-real-picker");
  await expect(picker).toBeVisible();
  const at = await picker.boundingBox();
  const pressed = await button.boundingBox();
  expect(at && pressed && at.x >= 0 && at.x + at.width <= 1440 && at.y >= pressed.y + pressed.height).toBe(true);
  expect(at && at.y + at.height <= 900).toBe(true);
  await expect(picker).toContainText("Link to a repo");
  await expect(page.getByTestId("editor-make-real-target")).toHaveCount(2);
  expect(await picker.innerText()).not.toMatch(GIT_WORDS);
  await info.attach("people-island-make-real.png", { body: await page.screenshot(), contentType: "image/png" });
});

test("on a draft canvas ⌘⇧↵ is Make it real: it opens the repo picker, never the hand-off", async ({ page }) => {
  test.setTimeout(120_000);
  await page.route("**/api/drafts/file", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ repoLinked: false }) }),
  );
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL("/", baseUrl).toString());
  await expect(page.getByTestId("editor-rail")).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('[data-frame="bd:d1"]')).toHaveCount(1, { timeout: 30_000 });
  await expect(page.getByTestId("editor-handoff")).toHaveText("Make it real");

  await page.keyboard.press("ControlOrMeta+Shift+Enter");
  await expect(page.getByTestId("editor-make-real-picker")).toBeVisible();
  await expect(page.getByTestId("handoff-sheet")).toHaveCount(0);
});

// Acceptance 1, 3 and 4 (#722): one canvas at the three depths, driven by file facts (Decisions › "Files, not
// modes"), never by a switch. Layers show at every depth. A draft has Make it real and no terminal; a repo file
// has Send to dev and still no terminal; "I ship code" (Settings › General, per person) adds Open pull request and
// the terminal.
for (const at of [
  { name: "draft", repoLinked: false, ship: false, primary: "Make it real", terminal: false },
  { name: "repo", repoLinked: true, ship: false, primary: "Send to dev", terminal: false },
  { name: "repo-ship-code", repoLinked: true, ship: true, primary: "Open pull request", terminal: true },
] as const) {
  test(`depth follows the file: ${at.name}`, async ({ page }, info) => {
    test.setTimeout(120_000);
    await page.route("**/api/drafts/file", (route) =>
      route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ repoLinked: at.repoLinked }) }),
    );
    if (at.ship) await page.addInitScript(() => localStorage.setItem("inspa.editor.shipCode", "1"));
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(new URL("/", baseUrl).toString());
    await expect(page.getByTestId("editor-rail")).toBeVisible({ timeout: 30_000 });
    await expect(page.locator('[data-frame="bd:d1"]')).toHaveCount(1, { timeout: 30_000 });
    const primary = page.getByTestId("editor-handoff");
    // The count of changes ready follows the word in a repo file.
    await expect(primary).toHaveText(new RegExp(`^${at.primary}\\d*$`), { timeout: 15_000 });
    await expect(page.getByRole("button", { name: /^Depth|^Simple$|^Pro$/ })).toHaveCount(0);
    // Layers show in every file, a draft too (Decisions › "Files, not modes"; MODE-Drafts).
    await expect(page.getByTestId("rail-layers")).toBeVisible();
    if (!at.ship) {
      for (const island of ["editor-handoff", "editor-rail"]) expect(await page.getByTestId(island).innerText()).not.toMatch(GIT_WORDS);
    }
    await info.attach(`depth-${at.name}.png`, { body: await page.screenshot(), contentType: "image/png" });

    await page.getByTestId("editor-app-state").click();
    const pop = page.getByTestId("editor-status-pop");
    await expect(pop).toBeVisible();
    await expect(pop.getByRole("button", { name: "Open in terminal" })).toHaveCount(at.terminal ? 1 : 0);
    await info.attach(`depth-${at.name}-app-status.png`, { body: await page.screenshot(), contentType: "image/png" });
  });
}

test("Make it real links a blank draft to a repo: its components, its context, no git words", async ({ page }, info) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL("/", baseUrl).toString());
  await expect(page.getByTestId("editor-rail")).toBeVisible({ timeout: 30_000 });
  const frame = page.locator('[data-frame="bd:d1"]');
  await expect(frame).toHaveCount(1, { timeout: 30_000 });

  const chip = frame.getByTestId("editor-frame-make-real");
  await expect(chip).toHaveText("Make it real");
  await chip.click();
  const picker = page.getByTestId("editor-make-real-picker");
  await expect(picker).toBeVisible();
  await expect(picker).toContainText("Link to a repo");
  const targets = picker.getByTestId("editor-make-real-target");
  await expect(targets).toHaveCount(2);
  await expect(targets.first()).toContainText("This project");
  await expect(targets.nth(1)).toHaveAttribute("title", other);
  await info.attach("make-real-picker.png", { body: await page.screenshot(), contentType: "image/png" });
  expect(await picker.innerText()).not.toMatch(GIT_WORDS);

  await targets.nth(1).click();
  const status = page.getByTestId("editor-toast").filter({ hasText: "Linked to" });
  await expect(status).toHaveText(/^Linked to .+: 1 part uses its components, 1 context file moved$/, { timeout: 30_000 });
  expect(await status.innerText()).not.toMatch(GIT_WORDS);
  await info.attach("make-real-linked.png", { body: await page.screenshot(), contentType: "image/png" });

  // The draft is in the other project, on that project's Button; the draft's context moved into its inspa/context/.
  const take = readFileSync(join(other, "inspa", "drafts", "welcome", "A.tsx"), "utf8");
  expect(take).toMatch(/\bButton\b/);
  expect(take).not.toContain("WFButton");
  expect(take).not.toContain("@inspa/kit/wireframe");
  expect(existsSync(join(other, "inspa", "context", "brief.md"))).toBe(true);
  expect(existsSync(join(app, "inspa", "drafts", "welcome", "context", "brief.md"))).toBe(false);

  // Linking never moves the canvas.
  const ws = JSON.parse(readFileSync(join(app, ".inspa", "workspace.json"), "utf8")) as { blankDrafts?: { id: string; x: number; y: number }[] };
  expect(ws.blankDrafts?.find((d) => d.id === "d1")).toMatchObject({ x: 1400, y: 0 });
  await expect(frame).toHaveCount(1);
});
