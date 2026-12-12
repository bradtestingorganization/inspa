// Context on Home (#1242; master doc › C02 Home "Search designs, projects, context" and "Add context or drop files
// here", Decisions › Context, Terms › Context), on the Ledgerly demo with INSPA_AGENT=fake, a throwaway config dir and
// INSPA_PROJECTS_DIR set to a temp projects folder holding two no-repo drafts:
//   1. Ledgerly has a transcript "Kickoff call" mentioning "overdue reminders": searching "reminders" shows Ledgerly's
//      design with "Context: Kickoff call".
//   2. A draft has a doc "Brief": searching a word from it shows that draft; opening it opens the draft's folder.
//   3. In the Drafts view, a link added as context lands under the chosen draft's inspa/context/, its count goes up,
//      and the project's inspa/context/ is unchanged.
//   4. Polish: the context line and the Add context target line, light and dark.
// (With no projects and one draft, Add context saves to that draft: the demo always has an open project, so that case
// is covered by the editor's unit test, homeContext.test.ts.)
import type { ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

test.describe.configure({ mode: "serial" });

const ls = (dir: string): string[] => {
  try {
    return readdirSync(dir).sort();
  } catch {
    return [];
  }
};

test.describe("Home › context (#1242)", () => {
  let app = "";
  let config = "";
  let projects = "";
  let inspa: ChildProcess | undefined;
  let baseUrl = "";

  test.beforeAll(async () => {
    test.setTimeout(120_000);
    app = makeDemoCopy(".e2e-home-context-");
    seedWorkspace(app);
    mkdirSync(join(app, "inspa", "context"), { recursive: true });
    writeFileSync(join(app, "inspa", "context", "kickoff-call.transcript.md"), "Maya: the big ask is overdue reminders that don't feel rude.\n");
    config = mkdtempSync(join(tmpdir(), "inspa-e2e-config-"));
    projects = mkdtempSync(join(tmpdir(), "inspa-e2e-projects-"));
    for (const name of ["payment-email", "moodboard"]) {
      mkdirSync(join(projects, name, "inspa"), { recursive: true });
      writeFileSync(join(projects, name, "inspa", "canvas.json"), JSON.stringify({ scene: null, frames: { f0: null } }));
    }
    mkdirSync(join(projects, "payment-email", "inspa", "context"), { recursive: true });
    writeFileSync(join(projects, "payment-email", "inspa", "context", "brief.md"), "A gentle nudge for customers with a late invoice.\n");
    const started = await startInspa(app, { INSPA_CONFIG_DIR: config, INSPA_PROJECTS_DIR: projects });
    inspa = started.child;
    baseUrl = started.url;
  });

  test.afterAll(async () => {
    if (inspa) await killTree(inspa);
    for (const d of [app, config, projects]) if (d) await removeDir(d);
  });

  async function openHome(page: Page) {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(new URL("/", baseUrl).toString());
    await expect(page.getByTestId("editor-frame").first()).toBeVisible({ timeout: 30_000 });
    await page.keyboard.press("ControlOrMeta+Shift+KeyH");
    const home = page.getByRole("dialog", { name: "Home" });
    await expect(home).toBeVisible();
    await expect(page.getByTestId("editor-home-drafts")).toContainText("2 · not linked", { timeout: 15_000 });
    return home;
  }

  const items = (page: Page) => page.locator('[data-testid^="editor-home-item-"]');
  const draftCard = (page: Page, id: string) => page.getByTestId(`editor-home-item-draft:${join(projects, id)}:${id}`);

  test("1. searching a word from Ledgerly's transcript shows Ledgerly with Context: Kickoff call", async ({ page }) => {
    await openHome(page);
    await page.getByTestId("editor-home-search").fill("reminders");
    await expect(items(page)).toHaveCount(1);
    const hit = items(page).first();
    await expect(hit).toHaveAttribute("data-testid", /^editor-home-item-design:/);
    await expect(hit).toContainText(/ledgerly/i);
    await expect(hit.getByTestId("editor-home-context-hit")).toHaveText("Context: Kickoff call");
  });

  test("2. searching a word from a draft's brief shows that draft, and opening it opens the draft", async ({ page }) => {
    await openHome(page);
    await page.getByTestId("editor-home-search").fill("gentle nudge");
    await expect(items(page)).toHaveCount(1);
    await expect(draftCard(page, "payment-email").getByTestId("editor-home-context-hit")).toHaveText("Context: Brief");
    // Results still respect the view: a folder with nothing in it shows nothing.
    await page.route("**/api/launcher", (r) => r.fulfill({ json: { url: "http://127.0.0.1:9/" } }));
    const opened = new Promise<string>((ok) => page.on("request", (r) => (r.url().startsWith("http://127.0.0.1:9/") ? ok(r.url()) : undefined)));
    await page.route("http://127.0.0.1:9/**", (r) => r.fulfill({ body: "launcher" }));
    await draftCard(page, "payment-email").click();
    expect(new URL(await opened).searchParams.get("open")).toBe(join(projects, "payment-email"));
  });

  test("3. in Drafts, a link added as context goes to the chosen draft only", async ({ page }) => {
    const projectBefore = ls(join(app, "inspa", "context"));
    await openHome(page);
    await page.getByTestId("editor-home-drafts").click();
    await expect(draftCard(page, "moodboard")).toContainText("Context · 0");
    const target = page.getByTestId("editor-home-context-target");
    await expect(target).toHaveText("Choose the project or draft it belongs to.");
    await expect(page.getByTestId("editor-home-context-link")).toHaveAttribute("aria-disabled", "true");
    await page.getByTestId("editor-home-context-choose").selectOption("draft:moodboard");
    await expect(target).toHaveText("Saved to moodboard. Every agent run on it can read it.");
    await page.getByTestId("editor-home-context-link").click();
    await page.getByTestId("editor-home-context-url").fill("https://example.com/refs");
    await page.getByTestId("editor-home-context-add").click();
    await expect(draftCard(page, "moodboard")).toContainText("Context · 1");
    expect(ls(join(projects, "moodboard", "inspa", "context"))).toEqual(["example-com-refs.link.md"]);
    expect(ls(join(projects, "payment-email", "inspa", "context"))).toEqual(["brief.md"]);
    expect(ls(join(app, "inspa", "context"))).toEqual(projectBefore);
  });

  test("4. polish: the context line and the target line, light and dark", async ({ browser }) => {
    const out = test.info().outputPath("polish");
    for (const theme of ["light", "dark"] as const) {
      const page = await browser.newPage({ colorScheme: theme });
      await openHome(page);
      await page.getByTestId("editor-home-search").fill("reminders");
      await expect(page.getByTestId("editor-home-context-hit")).toBeVisible();
      await page.screenshot({ path: join(out, `home-context-search-${theme}.png`) });
      await page.getByTestId("editor-home-search").fill("");
      await page.getByTestId("editor-home-drafts").click();
      await page.getByTestId("editor-home-context-choose").selectOption("draft:payment-email");
      await page.getByTestId("editor-home-add-context").scrollIntoViewIfNeeded();
      await page.getByTestId("editor-home-add-context").screenshot({ path: join(out, `home-context-target-${theme}.png`) });
      await page.close();
    }
  });
});
