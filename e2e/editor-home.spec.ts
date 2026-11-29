// The new editor's Home (#586, master doc › C02 Home, E12 SF-1 Full) on examples/ledgerly, behind `?editor=2`:
//   1. The mark menu's Home opens Home as a Full sheet (the whole window, the islands staying above it); Esc closes it
//      with focus back on the mark; ⌘⇧H opens it too.
//   2. A new folder, and the open design dragged onto it: filed, and still filed after a reload. No folder row shows
//      a context count.
//   3. A pasted link added as context on the project goes to POST /api/context, and the project shows Context · 1.
//   4. No git words in Home.
// The daemon doesn't register #595's /api/home/folders and /api/context yet (#314), so this spec answers them with
// page.route, holding their state the way home-folders.json and inspa/context/ do.
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-editor-home-");
  seedWorkspace(app);
  const started = await startInspa(app);
  inspa = started.child;
  baseUrl = started.url;
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

type Item = Record<string, string>;

/** #595's two routes, faked: one folder per item, counts from the items, context entries counted. */
async function fakeRoutes(page: Page) {
  const folders: Array<{ id: string; name: string; createdAt: string }> = [];
  const filed = new Map<string, { folder: string; item: Item }>();
  const context: Array<Record<string, unknown>> = [];
  const listing = () => {
    const items: Record<string, Item[]> = {};
    for (const { folder, item } of filed.values()) (items[folder] ??= []).push(item);
    return { folders: folders.map((f) => ({ ...f, count: items[f.id]?.length ?? 0 })), items, unfiled: [] };
  };
  await page.route("**/api/home/folders*", async (route) => {
    const req = route.request();
    const body = req.postData() ? (JSON.parse(req.postData()!) as Record<string, unknown>) : {};
    if (req.method() === "POST") {
      const folder = { id: `f${folders.length + 1}`, name: String(body.name), createdAt: new Date().toISOString() };
      folders.push(folder);
      return route.fulfill({ json: { ok: true, folder: { ...folder, count: 0 } } });
    }
    if (req.method() === "PATCH" && body.item) {
      const item = body.item as Item;
      const key = JSON.stringify(item);
      if (body.folder) filed.set(key, { folder: String(body.folder), item });
      else filed.delete(key);
      return route.fulfill({ json: { ok: true, ...listing() } });
    }
    if (req.method() === "PATCH") {
      const f = folders.find((x) => x.id === body.id);
      if (f) f.name = String(body.name);
      return route.fulfill({ json: { ok: true, ...listing() } });
    }
    return route.fulfill({ json: listing() });
  });
  await page.route("**/api/context*", async (route) => {
    const req = route.request();
    if (req.method() === "POST") {
      const body = JSON.parse(req.postData()!) as Record<string, unknown>;
      context.push(body);
      return route.fulfill({ json: { ok: true, entry: { name: body.name, kind: body.kind, title: body.name, size: 1 }, count: context.length } });
    }
    return route.fulfill({ json: { entries: [], count: context.length } });
  });
  return { context };
}

async function open(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL("/?editor=2", baseUrl).toString());
  await expect(page.getByTestId("editor")).toBeVisible({ timeout: 30_000 });
}

async function openHome(page: Page) {
  await page.getByTestId("editor-mark").click();
  await page.getByTestId("editor-menu-home").click();
  const sheet = page.getByTestId("editor-home");
  await expect(sheet).toBeVisible();
  return sheet;
}

const GIT = /\b(PR|pull request|branch|commit|push|pull|merge|rebase|diff)\b/i;

test("mark menu › Home opens Home as a Full sheet under the islands; Esc closes it with focus on the mark; ⌘⇧H opens it", async ({ page }) => {
  await fakeRoutes(page);
  await open(page);
  const sheet = await openHome(page);
  await expect(sheet).toHaveClass(/e-sheet--full/);
  const b = (await sheet.boundingBox())!;
  expect(b.width).toBe(1440);
  expect(b.height).toBe(900);
  // The islands stay, above the sheet.
  await expect(page.getByTestId("editor-mark")).toBeVisible();
  await expect(page.getByTestId("editor-home-search")).toBeFocused();
  // Close sits below the islands, so a real click reaches it; focus goes back to the mark.
  await expect(page.getByTestId("editor-home").getByRole("heading", { name: "Home" })).toBeVisible();
  await page.getByTestId("editor-home-close").click();
  await expect(sheet).toHaveCount(0);
  await expect(page.getByTestId("editor-mark")).toBeFocused();
  await openHome(page);
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
  await expect(page.getByTestId("editor-mark")).toBeFocused();
  await page.locator("body").click({ position: { x: 700, y: 450 } });
  await page.keyboard.press("ControlOrMeta+Shift+H");
  await expect(page.getByTestId("editor-home")).toBeVisible();
  await expect(page.getByTestId("editor-home")).not.toContainText(GIT);
});

test("a new folder, the design dropped on it: filed, and still filed after a reload; folders show no context", async ({ page }) => {
  await fakeRoutes(page);
  await open(page);
  await openHome(page);
  await page.getByTestId("editor-home-new-folder").click();
  await page.getByTestId("editor-home-folder-name").fill("Billing redesign");
  await page.getByTestId("editor-home-folder-name").press("Enter");
  const folder = page.getByTestId("editor-home-folder-f1");
  await expect(folder).toContainText("Billing redesign");
  await expect(folder).toContainText("0");
  await page.locator(".ed-home-nav .ed-home-row", { hasText: "Recent" }).click();
  const card = page.getByTestId("editor-home-items").getByRole("button").first();
  await expect(card).toBeVisible();
  const design = (await card.locator("b").textContent())!;
  await card.dragTo(folder);
  await expect(folder).toContainText("1");

  await page.reload();
  await expect(page.getByTestId("editor")).toBeVisible({ timeout: 30_000 });
  await openHome(page);
  const again = page.getByTestId("editor-home-folder-f1");
  await expect(again).toContainText("1");
  await again.getByText("Billing redesign").click();
  await expect(page.getByTestId("editor-home-items").getByRole("button")).toHaveCount(1);
  await expect(page.getByTestId("editor-home-items")).toContainText(design);
  await expect(page.getByTestId("editor-home-folders")).not.toContainText("Context");
  await expect(page.getByTestId("editor-home-context-count")).toHaveCount(0);
});

test("a pasted link added as context on the project: POST /api/context, and the project shows Context · 1", async ({ page }) => {
  const { context } = await fakeRoutes(page);
  await open(page);
  await openHome(page);
  await page.getByTestId("editor-home-projects").getByRole("button").first().click();
  await expect(page.getByTestId("editor-home-context-count")).toHaveText("Context · 0");
  await page.getByTestId("editor-home-context-link").click();
  await page.getByTestId("editor-home-context-url").fill("https://example.com/brief/q3");
  await page.getByTestId("editor-home-context-add").click();
  await expect(page.getByTestId("editor-home-context-count")).toHaveText("Context · 1");
  expect(context).toEqual([{ kind: "link", name: "example.com-brief-q3", url: "https://example.com/brief/q3" }]);
  await expect(page.getByTestId("editor-home")).not.toContainText(GIT);
});
