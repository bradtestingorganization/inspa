// Assets: the library's components beside the pages of a design. Dragged onto a page or placed by click or keyboard,
// their details, the way to the component in the library's own tab, and the library's changes coming into a design. On a
// copy of examples/ledgerly with the fake agent.
import type { ChildProcess } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { designDir, killTree, libraryUrl, makeDemoCopy, openAssets, removeDir, seedWorkspace, startInspa } from "./helpers";

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-assets-");
  seedWorkspace(app, {
    schemaVersion: 2,
    screens: [{ id: "s1", route: "/invoices", label: "Invoices", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 }],
    sections: [],
    flows: [],
  });
  const started = await startInspa(app);
  inspa = started.child;
  baseUrl = started.url;
});
test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
});

const undo = (page: Page) =>
  page.evaluate(() => fetch("/api/session/undo", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }).then((r) => r.status));
const ghost = (page: Page) => page.getByTestId("library-ghost");

async function open(page: Page, tab: string) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL(`/?tab=${tab}`, baseUrl).toString());
  await expect(page.getByTestId("editor-frame")).toHaveCount(1, { timeout: 30_000 });
}
const middle = async (l: Locator) => {
  const b = (await l.boundingBox())!;
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
};

test("a component is dragged onto a page as itself, Esc puts it back, and undo takes it off", async ({ page }) => {
  test.setTimeout(120_000);
  await open(page, "drag");
  const card = await openAssets(page);
  const from = await middle(card);
  const to = await middle(page.getByTestId("editor-frame"));
  const grab = async () => {
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x + 40, from.y + 10, { steps: 4 });
    await expect(ghost(page)).toHaveAttribute("data-on", "");
    // The component itself, not its tile.
    await expect(ghost(page).locator(".ed-pv")).toHaveAttribute("data-status", "drawn", { timeout: 15_000 });
    await page.mouse.move(to.x, to.y - 40, { steps: 8 });
    await expect(page.locator(".ed-ld > [data-on]").first()).toBeVisible({ timeout: 15_000 });
  };
  await grab();
  await page.keyboard.press("Escape");
  await expect(ghost(page)).not.toHaveAttribute("data-on");
  await page.mouse.up();
  await expect(page.getByTestId("assets-details")).toHaveCount(0);
  await expect(page.getByTestId("library-note")).toHaveCount(0);

  await grab();
  await page.mouse.up();
  await expect(page.getByTestId("library-note")).toContainText("Button is on the page", { timeout: 60_000 });
  await expect(ghost(page)).not.toHaveAttribute("data-on");
  expect(await undo(page)).toBe(200);
});

test("its details set how it goes on a page, where a click is the place", async ({ page }) => {
  test.setTimeout(120_000);
  await open(page, "click");
  await (await openAssets(page)).click();
  const details = page.getByTestId("assets-details");
  await details.getByRole("textbox", { name: "Label" }).fill("Set in Assets");
  await page.getByTestId("assets-put").click();
  await expect(page.getByTestId("library-placing")).toContainText("Click where Button goes");
  const to = await middle(page.getByTestId("editor-frame"));
  await page.mouse.move(to.x - 40, to.y - 40);
  await page.mouse.move(to.x, to.y, { steps: 4 });
  await expect(page.locator(".ed-ld > [data-on]").first()).toBeVisible({ timeout: 15_000 });
  await page.mouse.click(to.x, to.y);
  await expect(page.getByTestId("library-note")).toContainText("Button is on the page", { timeout: 60_000 });
  await expect(page.getByTestId("library-placing")).toHaveCount(0);
  const shown = page.frameLocator('[data-testid="editor-frame"] iframe.ed-app').getByText("Set in Assets");
  await expect(shown.first()).toBeVisible({ timeout: 60_000 });
  expect(await undo(page)).toBe(200);
  await expect(shown).toHaveCount(0, { timeout: 60_000 });
});

test("from the keyboard the arrows pick the place", async ({ page }) => {
  await open(page, "keys");
  const card = await openAssets(page);
  await card.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("assets-back")).toBeFocused();
  await page.getByTestId("assets-put").focus();
  await page.keyboard.press("Enter");
  const placing = page.getByTestId("library-placing");
  await expect(placing).toContainText("The arrows pick the place", { timeout: 15_000 });
  await page.keyboard.press("ArrowDown");
  await expect(placing).toHaveAttribute("data-slot", "1");
  await page.keyboard.press("Escape");
  await expect(placing).toHaveCount(0);
  await expect(page.getByTestId("assets-details")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("assets-details")).toHaveCount(0);
  await expect(card).toBeFocused();
});

test("the main component is in the library's own tab, and what is changed there comes into a design", async ({ page, context }) => {
  test.setTimeout(150_000);
  await open(page, "design");
  await (await openAssets(page)).click();
  const opened = context.waitForEvent("page");
  await page.getByTestId("assets-main").click();
  const library = await opened;
  await expect(library.getByTestId("library-component")).toBeVisible({ timeout: 60_000 });
  await expect(library.getByTestId("library-part-aside")).toContainText("Button");
  await library.close();

  // A change in the library is in no design until it is asked for.
  await page.goto(libraryUrl(baseUrl));
  await page.locator('[data-testid="library-color"][data-name="--color-accent"]').click({ timeout: 30_000 });
  await page.getByTestId("library-value").fill("#0f766e");
  await page.getByTestId("library-style").getByRole("button", { name: "Save" }).click();
  await expect(page.getByTestId("library-said")).toContainText("One line changed", { timeout: 30_000 });
  const slug = await page.evaluate(async () => {
    const made = (await (
      await fetch("/api/designs", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "Takes it" }) })
    ).json()) as { design: { slug: string } };
    await fetch("/api/designs/open", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ slug: made.design.slug, tab: "takes" }),
    });
    return made.design.slug;
  });
  const css = () => readFileSync(join(app, ".inspa/worktrees/designs", slug, "src/tokens.css"), "utf8");
  await open(page, "takes");
  await openAssets(page);
  await expect(page.getByTestId("assets-update")).toContainText("The library has 1 change this design doesn't have.", { timeout: 15_000 });
  expect(css()).not.toContain("#0f766e");
  await page.getByTestId("assets-update").getByRole("button", { name: "Update" }).click();
  await expect(page.getByTestId("assets-update")).toHaveCount(0, { timeout: 30_000 });
  expect(css()).toContain("#0f766e");
  expect(designDir(app)).toBeTruthy();
});
