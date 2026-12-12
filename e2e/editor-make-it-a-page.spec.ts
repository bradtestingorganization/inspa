// Playwright project `editor-make-it-a-page` (derived from this file, see e2e/projects.mjs): Make it a page from the run
// card (#1386, SR-6 part 2; master doc › PM-Specs-SR, SR-3's "no page of its own" state). On the react-router fixture,
// with a placeholder route added to the copy (`/settings` draws an inline <p>, so it has no page of its own), and the
// fake agent, driven from the UI:
// - a prompt on the Settings screen changes nothing and its card says the screen has no page of its own yet, offering
//   Make it a page (not Fix it or Retry, which would be refused the same way);
// - Make it a page writes src/pages/Settings.tsx and points the declared /settings route at it (no second route); the
//   card goes, the screen draws the new page live, and the toast's Send it again sends the prompt about that page;
// - nothing it shows uses git words.
import type { ChildProcess } from "node:child_process";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { killTree, makeDemoCopy, product, removeDir, seedWorkspace, startInspa } from "./helpers";

const fixture = join(product, "e2e", "fixtures", "react-router-app");
const PAGE = "src/pages/Settings.tsx";
const PLACEHOLDER = '<Route path="settings" element={<p>Settings are on their way</p>} />';
const GIT_WORDS = /\b(PR|MR|branch|commit|pull|push|merge|rebase|diff)\b/i;

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.describe.configure({ mode: "serial" });

const git = (...args: string[]) => execFileSync("git", args, { cwd: app, stdio: "pipe" }).toString();

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-editor-make-it-a-page-", fixture);
  // The placeholder screen: a declared route that draws no page of its own. Part of the copy's baseline.
  const appFile = join(app, "src/App.tsx");
  const anchor = '          <Route path="projects" element={<ProjectsPage />} />\n';
  const source = readFileSync(appFile, "utf8");
  if (!source.includes(anchor)) throw new Error("the react-router fixture's App.tsx changed: update this spec's placeholder");
  writeFileSync(appFile, source.replace(anchor, `${anchor}          ${PLACEHOLDER}\n`));
  git("commit", "-q", "-am", "placeholder settings route", "--no-gpg-sign");
  seedWorkspace(app, {
    schemaVersion: 2,
    screens: [
      { id: "s1", route: "/projects", label: "Projects", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 },
      { id: "s2", route: "/settings", label: "Settings", viewport: "desktop", x: 1440, y: 0, w: 1280, h: 800 },
    ],
  });
  const started = await startInspa(app);
  inspa = started.child;
  baseUrl = started.url;
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
});

test("a prompt on a screen with no page of its own offers Make it a page; it writes the page, draws it live, and the prompt can go again", async ({
  page,
}, info) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(() => {
    try {
      localStorage.setItem("inspa.editor.welcomed", "1");
    } catch {
      // Storage blocked: the toast just shows.
    }
  });
  await page.goto(baseUrl);
  await expect(page.getByTestId("editor-frame")).toHaveCount(2, { timeout: 30_000 });
  const frame = page.locator('[data-frame="s2"]');
  await expect(frame.locator("iframe")).toHaveAttribute("data-loaded", "", { timeout: 60_000 });
  const doc = frame.locator("iframe").contentFrame();
  await expect(doc.getByText("Settings are on their way")).toBeVisible({ timeout: 30_000 });

  // A prompt on Settings: it has no page of its own, so nothing is sent and the card says so.
  let edits = 0;
  let sent: { screen?: { page?: string }; selection?: { src?: string } } | undefined;
  await page.route("**/api/edit", (r) => {
    if (r.request().method() !== "POST") return r.continue();
    edits++;
    sent = r.request().postDataJSON() as typeof sent;
    return r.abort();
  });
  await page.keyboard.press("ControlOrMeta+p");
  await page.keyboard.type("Settings");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("composer-target")).toHaveText("Settings");
  await page.keyboard.press("ControlOrMeta+k");
  await page.keyboard.type("Calmer header");
  await page.keyboard.press("Enter");
  const card = page.getByTestId("run-failure").filter({ hasText: "Calmer header" });
  await expect(card).toBeVisible({ timeout: 15_000 });
  await expect(card).toContainText("no page of its own yet");
  const make = card.getByTestId("run-make-page");
  await expect(make).toHaveText("Make it a page");
  await expect(make).toBeEnabled();
  await expect(card.getByTestId("run-fix")).toHaveCount(0);
  await expect(card.getByTestId("run-retry")).toHaveCount(0);
  expect(edits).toBe(0);
  expect(await card.innerText()).not.toMatch(GIT_WORDS);
  await page.screenshot({ path: info.outputPath("make-it-a-page-card.png") });

  // Make it a page: the page is written and the declared route points at it, one route only.
  await make.click();
  const toast = page.getByTestId("editor-toast").filter({ hasText: /Settings/ });
  await expect(toast).toBeVisible({ timeout: 30_000 });
  expect(await toast.innerText()).not.toMatch(GIT_WORDS);
  await expect(card).toHaveCount(0);
  expect(existsSync(join(app, PAGE))).toBe(true);
  const appAfter = readFileSync(join(app, "src/App.tsx"), "utf8");
  expect(appAfter).toContain('<Route path="settings" element={<Settings />} />');
  expect(appAfter).not.toContain(PLACEHOLDER);
  expect(appAfter.match(/path="settings"/g)).toHaveLength(1);

  // The screen draws its new page live.
  await expect(doc.getByRole("heading", { level: 1, name: "Settings" })).toBeVisible({ timeout: 30_000 });
  await expect(doc.getByText("Settings are on their way")).toHaveCount(0);
  await page.screenshot({ path: info.outputPath("make-it-a-page-live.png") });

  // Send it again: the same prompt, now about the new page.
  await toast.getByRole("button", { name: "Send it again" }).click();
  await expect.poll(() => edits, { timeout: 20_000 }).toBe(1);
  expect(sent?.screen?.page).toBe(PAGE);
  expect(sent?.selection?.src ?? "").toMatch(/^src\/pages\/Settings\.tsx:\d+/);
  await page.unroute("**/api/edit");
});
