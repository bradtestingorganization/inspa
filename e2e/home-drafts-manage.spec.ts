// Looking after drafts on Home (#1258; master doc › C02 Home "Drafts · no repo", PM-Specs-DX › DX-7), on the Ledgerly
// demo with INSPA_AGENT=fake. The projects folder (INSPA_PROJECTS_DIR) holds the demo itself (local history, no
// remote: a draft, open in the editor) and one more draft, "moodboard", with two frames and one piece of context:
//   1. Rename the open draft inline on its card (Esc cancels, Enter saves); after a reload Home and the editor's
//      header both show the new name.
//   2. Duplicate moodboard: the copy has the same frames and context, the same drawing, and sits in the same folder.
//   3. Throw moodboard away: it leaves the list for Recently thrown away (30 days); Restore brings it back where it
//      was, still in its folder.
//   4. Polish: the card menu, inline rename and Recently thrown away, light and dark.
import type { ChildProcess } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import {
  killTree,
  makeDemoCopy,
  product,
  removeDir,
  seedWorkspace,
  startInspa,
} from "./helpers";

test.describe.configure({ mode: "serial" });

test.describe("Home › Drafts: rename, duplicate, throw away (#1258)", () => {
  let config = "";
  let projects = "";
  let app = "";
  let moodboard = "";
  let inspa: ChildProcess | undefined;
  let baseUrl = "";
  const SCENE = JSON.stringify({ scene: null, frames: { f0: null, f1: null } });

  test.beforeAll(async () => {
    test.setTimeout(120_000);
    // The projects folder sits under examples/ like every demo copy, so the demo still finds its packages.
    projects = mkdtempSync(join(product, "examples", ".e2e-drafts-manage-"));
    config = join(projects, ".config");
    mkdirSync(config);
    const copy = makeDemoCopy(".e2e-drafts-manage-app-");
    app = join(projects, "reminder");
    renameSync(copy, app);
    seedWorkspace(app);
    moodboard = join(projects, "moodboard");
    mkdirSync(join(moodboard, "inspa", "context"), { recursive: true });
    writeFileSync(join(moodboard, "inspa", "canvas.json"), SCENE);
    writeFileSync(
      join(moodboard, "inspa", "context", "brief.doc.md"),
      "Calm, one action.\n",
    );
    const started = await startInspa(app, {
      INSPA_CONFIG_DIR: config,
      INSPA_PROJECTS_DIR: projects,
    });
    inspa = started.child;
    baseUrl = started.url;
  });

  test.afterAll(async () => {
    if (inspa) await killTree(inspa);
    if (projects) await removeDir(projects);
  });

  async function openDrafts(page: Page) {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(new URL("/", baseUrl).toString());
    await expect(page.getByTestId("editor-frame").first()).toBeVisible({
      timeout: 30_000,
    });
    await page.keyboard.press("ControlOrMeta+Shift+KeyH");
    const home = page.getByRole("dialog", { name: "Home" });
    await expect(home).toBeVisible();
    await expect(page.getByTestId("editor-home-drafts")).toContainText(
      "not linked",
      { timeout: 15_000 },
    );
    await page.getByTestId("editor-home-drafts").click();
    return home;
  }

  const api = (page: Page, method: string, path: string, body?: unknown) =>
    page.evaluate(
      async ([m, p, b]) => {
        const r = await fetch(p as string, {
          method: m as string,
          headers: { "content-type": "application/json" },
          body: b === undefined ? undefined : JSON.stringify(b),
        });
        return {
          status: r.status,
          json: (await r.json().catch(() => ({}))) as Record<string, unknown>,
        };
      },
      [method, path, body] as const,
    );

  const card = (page: Page, id: string) =>
    page.getByTestId(`editor-home-item-draft:${join(projects, id)}:${id}`);
  const menuFor = async (page: Page, id: string) => {
    await card(page, id).hover();
    await page.getByTestId(`editor-home-more-${id}`).click();
    await expect(page.getByTestId(`editor-home-menu-${id}`)).toBeVisible();
  };

  test("1. rename a draft inline; Home and the editor's header show the new name after a reload", async ({
    page,
  }) => {
    await openDrafts(page);
    await expect(card(page, "reminder")).toContainText("reminder");
    // Esc cancels.
    await menuFor(page, "reminder");
    await page.getByTestId("editor-home-draft-rename").click();
    await page.getByTestId("editor-home-draft-name").fill("Not this");
    await page.getByTestId("editor-home-draft-name").press("Escape");
    await expect(card(page, "reminder")).toContainText("reminder");
    await expect(page.getByRole("dialog", { name: "Home" })).toBeVisible(); // Esc left the name, not Home
    // Enter saves.
    await menuFor(page, "reminder");
    await page.getByTestId("editor-home-draft-rename").click();
    await page.getByTestId("editor-home-draft-name").fill("Payment reminder");
    await page.getByTestId("editor-home-draft-name").press("Enter");
    await expect(card(page, "reminder")).toContainText("Payment reminder");
    expect(
      JSON.parse(readFileSync(join(app, "inspa", "draft.json"), "utf8")),
    ).toEqual({ name: "Payment reminder" });

    await openDrafts(page); // a fresh load of the editor and Home
    await expect(card(page, "reminder")).toContainText("Payment reminder");
    await expect(page.getByTestId("editor-project")).toContainText(
      "Payment reminder",
    );
  });

  test("2. duplicate: the copy has the same frames, drawing and context, in the same folder", async ({
    page,
  }) => {
    await openDrafts(page);
    const made = await api(page, "POST", "/api/home/folders", {
      name: "Billing",
    });
    const folder = (made.json.folder as { id: string }).id;
    await api(page, "PATCH", "/api/home/folders", {
      item: { kind: "draft", project: moodboard, draft: "moodboard" },
      folder,
    });
    await openDrafts(page);
    await expect(card(page, "moodboard")).toContainText(
      "2 frames · Context · 1",
    );
    await menuFor(page, "moodboard");
    await page.getByTestId("editor-home-draft-duplicate").click();
    await expect(card(page, "moodboard-copy")).toContainText("moodboard copy");
    await expect(card(page, "moodboard-copy")).toContainText(
      "2 frames · Context · 1",
    );
    expect(
      readFileSync(
        join(projects, "moodboard-copy", "inspa", "canvas.json"),
        "utf8",
      ),
    ).toBe(SCENE);
    expect(
      readFileSync(
        join(projects, "moodboard-copy", "inspa", "context", "brief.doc.md"),
        "utf8",
      ),
    ).toBe("Calm, one action.\n");
    const folders = await api(page, "GET", "/api/home/folders");
    expect(
      (folders.json.items as Record<string, unknown[]>)[folder],
    ).toContainEqual({
      kind: "draft",
      project: join(projects, "moodboard-copy"),
      draft: "moodboard-copy",
    });
  });

  test("3. throw away, then restore from Recently thrown away: the draft is back where it was", async ({
    page,
  }) => {
    await openDrafts(page);
    await menuFor(page, "moodboard");
    await page.getByTestId("editor-home-draft-throw-away").click();
    await expect(card(page, "moodboard")).toHaveCount(0);
    const gone = page.getByTestId("editor-home-gone-moodboard");
    await expect(gone).toContainText("moodboard");
    await expect(gone).toContainText("Gone in 30 days");
    await expect(page.getByTestId("editor-home-thrown-away")).toContainText(
      "Recently thrown away",
    );
    // Still there after a reload, and on disk nothing was removed.
    await openDrafts(page);
    await expect(page.getByTestId("editor-home-gone-moodboard")).toBeVisible();
    expect(readFileSync(join(moodboard, "inspa", "canvas.json"), "utf8")).toBe(
      SCENE,
    );

    await page.getByTestId("editor-home-restore-moodboard").click();
    await expect(card(page, "moodboard")).toContainText(
      "2 frames · Context · 1",
    );
    await expect(page.getByTestId("editor-home-thrown-away")).toHaveCount(0);
    await page
      .locator(".ed-home-folder")
      .filter({ hasText: "Billing" })
      .first()
      .getByRole("button")
      .first()
      .click();
    await expect(card(page, "moodboard")).toBeVisible(); // still in its folder
  });

  test("4. polish: card menu, inline rename and Recently thrown away, light and dark", async ({
    browser,
  }) => {
    const out = test.info().outputPath("polish");
    for (const theme of ["light", "dark"] as const) {
      const page = await browser.newPage({
        colorScheme: theme,
        recordVideo: { dir: out, size: { width: 1440, height: 900 } },
      });
      await openDrafts(page);
      await menuFor(page, "moodboard-copy");
      await page.waitForTimeout(250);
      await page.screenshot({ path: join(out, `drafts-menu-${theme}.png`) });
      await page.getByTestId("editor-home-draft-rename").click();
      await page.screenshot({ path: join(out, `drafts-rename-${theme}.png`) });
      await page.getByTestId("editor-home-draft-name").press("Escape");
      await menuFor(page, "moodboard-copy");
      await page.getByTestId("editor-home-draft-throw-away").click();
      await expect(
        page.getByTestId("editor-home-gone-moodboard-copy"),
      ).toBeVisible();
      await page.waitForTimeout(250);
      await page.screenshot({
        path: join(out, `drafts-thrown-away-${theme}.png`),
      });
      await page.getByTestId("editor-home-restore-moodboard-copy").click();
      await expect(page.getByTestId("editor-home-thrown-away")).toHaveCount(0);
      await page.close();
    }
  });
});
