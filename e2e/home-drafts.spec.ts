// Drafts on Home (#1182; master doc › C02 Home "Drafts · no repo", Terms › Draft, Decisions › Context), on the Ledgerly
// demo with INSPA_AGENT=fake, a throwaway config dir and INSPA_PROJECTS_DIR set to a temp projects folder holding two
// drafts (one with no git, one with local git and no remote) and one cloned repo (git with a remote):
//   1. Home › Drafts lists exactly the two drafts, each with its frame count and when it was last opened; the nav reads
//      "2 · not linked".
//   2. Opening a draft's card opens that draft's folder (the launcher's open, keyed by the draft's folder).
//   3. Context added to a draft is saved under <draft>/inspa/context/ and the card's count goes up; ?draft=../x is refused.
//   4. Filing a draft into a folder shows it under that folder and takes it out of Unfiled; nothing in the draft changes.
import type { ChildProcess } from "node:child_process";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

test.describe.configure({ mode: "serial" });

/** Every file under `dir`, relative, sorted: what "nothing in the draft changed" compares. */
function tree(dir: string): string[] {
  return (readdirSync(dir, { recursive: true }) as string[]).filter((p) => !p.startsWith(".git")).sort();
}

test.describe("Home › Drafts (#1182)", () => {
  let app = "";
  let config = "";
  let projects = "";
  let inspa: ChildProcess | undefined;
  let baseUrl = "";

  test.beforeAll(async () => {
    test.setTimeout(120_000);
    app = makeDemoCopy(".e2e-home-drafts-");
    seedWorkspace(app);
    config = mkdtempSync(join(tmpdir(), "inspa-e2e-config-"));
    projects = mkdtempSync(join(tmpdir(), "inspa-e2e-projects-"));
    const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, stdio: "ignore" });
    const make = (name: string, frames: number) => {
      const dir = join(projects, name);
      mkdirSync(join(dir, "inspa"), { recursive: true });
      const doc = { scene: null, frames: Object.fromEntries(Array.from({ length: frames }, (_, i) => [`f${i}`, null])) };
      writeFileSync(join(dir, "inspa", "canvas.json"), JSON.stringify(doc));
      return dir;
    };
    make("moodboard", 2);
    git(make("checkout-ideas", 1), "init", "-q");
    const repo = make("ledgerly-clone", 3);
    git(repo, "init", "-q");
    git(repo, "remote", "add", "origin", "https://example.test/acme/ledgerly.git");
    const started = await startInspa(app, { INSPA_CONFIG_DIR: config, INSPA_PROJECTS_DIR: projects });
    inspa = started.child;
    baseUrl = started.url;
  });

  test.afterAll(async () => {
    if (inspa) await killTree(inspa);
    for (const d of [app, config, projects]) if (d) await removeDir(d);
  });

  async function openDrafts(page: Page) {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(new URL("/", baseUrl).toString());
    await expect(page.getByTestId("editor-frame").first()).toBeVisible({ timeout: 30_000 });
    await page.keyboard.press("ControlOrMeta+Shift+KeyH");
    const home = page.getByRole("dialog", { name: "Home" });
    await expect(home).toBeVisible();
    await expect(page.getByTestId("editor-home-drafts")).toContainText("2 · not linked", { timeout: 15_000 });
    await page.getByTestId("editor-home-drafts").click();
    return home;
  }

  /** A call from the Inspa UI itself (the server refuses writes from anywhere else). */
  const api = (page: Page, method: string, path: string, body?: unknown) =>
    page.evaluate(
      async ([m, p, b]) => {
        const r = await fetch(p as string, {
          method: m as string,
          headers: { "content-type": "application/json" },
          body: b === undefined ? undefined : JSON.stringify(b),
        });
        return { status: r.status, json: (await r.json().catch(() => ({}))) as Record<string, unknown> };
      },
      [method, path, body] as const,
    );

  const card = (page: Page, id: string) => page.getByTestId(`editor-home-item-draft:${join(projects, id)}:${id}`);

  test("1. Home › Drafts lists exactly the two no-repo drafts with frames and last opened", async ({ page }) => {
    await openDrafts(page);
    const items = page.locator('[data-testid^="editor-home-item-"]');
    await expect(items).toHaveCount(2);
    await expect(card(page, "moodboard")).toContainText("2 frames");
    await expect(card(page, "checkout-ideas")).toContainText("1 frame");
    await expect(card(page, "moodboard")).toContainText(/just now|ago/);
    await expect(page.getByTestId("editor-home-items")).not.toContainText("ledgerly-clone");
    const listed = (await (await page.request.get(new URL("/api/home/drafts", baseUrl).toString())).json()) as { drafts: Array<{ id: string }> };
    expect(listed.drafts.map((d) => d.id).sort()).toEqual(["checkout-ideas", "moodboard"]);
  });

  test("2. opening a draft's card opens that draft's folder", async ({ page }) => {
    await openDrafts(page);
    // The launcher is a separate process; here it answers with a stand-in address so the open it is sent is visible.
    await page.route("**/api/launcher", (r) => r.fulfill({ json: { url: "http://127.0.0.1:9/" } }));
    const opened = new Promise<string>((ok) => page.on("request", (r) => (r.url().startsWith("http://127.0.0.1:9/") ? ok(r.url()) : undefined)));
    await page.route("http://127.0.0.1:9/**", (r) => r.fulfill({ body: "launcher" }));
    await card(page, "moodboard").click();
    expect(new URL(await opened).searchParams.get("open")).toBe(join(projects, "moodboard"));
  });

  test("3. context added to a draft lives in <draft>/inspa/context/ and the card counts it; ../x is refused", async ({ page }) => {
    await openDrafts(page);
    await expect(card(page, "moodboard")).toContainText("Context · 0");
    const res = await api(page, "POST", "/api/context", { kind: "link", name: "Moodboard refs", url: "https://example.test/refs", draft: "moodboard" });
    expect(res, JSON.stringify(res)).toMatchObject({ status: 200, json: { ok: true, count: 1 } });
    expect(readdirSync(join(projects, "moodboard", "inspa", "context"))).toEqual(["moodboard-refs.link.md"]);
    const escape = await api(page, "GET", "/api/context?draft=../x");
    expect(escape).toMatchObject({ status: 404, json: { ok: false, reason: "There is no draft with that name on this computer." } });
    expect((await api(page, "POST", "/api/context", { kind: "doc", name: "x", content: "y", draft: "../x" })).status).toBe(404);
    await openDrafts(page);
    await expect(card(page, "moodboard")).toContainText("Context · 1");
  });

  test("4. filing a draft into a folder leaves the draft's own folder as it was", async ({ page }) => {
    const before = tree(join(projects, "checkout-ideas"));
    const home = await openDrafts(page);
    const made = await api(page, "POST", "/api/home/folders", { name: "Client work" });
    const folder = made.json.folder as { id: string };
    const filed = await api(page, "PATCH", "/api/home/folders", {
      item: { kind: "draft", project: join(projects, "checkout-ideas"), draft: "checkout-ideas" },
      folder: folder.id,
    });
    expect(filed.status).toBe(200);
    await page.reload();
    await expect(page.getByTestId("editor-frame").first()).toBeVisible({ timeout: 30_000 });
    await page.keyboard.press("ControlOrMeta+Shift+KeyH");
    await expect(home).toBeVisible();
    await page.locator(".ed-home-folder").filter({ hasText: "Client work" }).first().getByRole("button").first().click();
    await expect(page.getByTestId("editor-home-items")).toContainText("checkout-ideas");
    await page
      .getByTestId("editor-home-folder-unfiled")
      .getByRole("button", { name: /Unfiled/ })
      .click();
    await expect(page.getByTestId("editor-home-items")).toContainText("moodboard");
    await expect(page.getByTestId("editor-home-items")).not.toContainText("checkout-ideas");
    expect(tree(join(projects, "checkout-ideas"))).toEqual(before);
  });

  test("5. polish: Home › Drafts in light and dark", async ({ browser }) => {
    const out = test.info().outputPath("polish");
    for (const theme of ["light", "dark"] as const) {
      const page = await browser.newPage({ colorScheme: theme });
      await openDrafts(page);
      await expect(page.locator('[data-testid^="editor-home-item-"]')).toHaveCount(2);
      await page.screenshot({ path: join(out, `home-drafts-${theme}.png`) });
      await page.close();
    }
  });
});
