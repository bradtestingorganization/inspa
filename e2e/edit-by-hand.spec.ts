// Edit by hand on examples/ledgerly: the Design tab writes only the picked button's own lines, Your edits lists each
// change and undoes one or all of them, Code marks the changed lines, and comments get a pin, a reply and Send to chat.
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { AxeBuilder } from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { designDir, killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

const WORKSPACE = {
  schemaVersion: 2,
  screens: [{ id: "s1", route: "/invoices", label: "Invoices", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 }],
  sections: [],
  flows: [],
};

// Each hand edit is a git checkpoint: a loaded machine takes seconds over one.
test.setTimeout(120_000);

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-edit-by-hand-");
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

async function open(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL("/", baseUrl).toString());
  await expect(page.locator(`[data-frame="s1"] iframe.ed-app`)).toHaveAttribute("data-loaded", "", { timeout: 60_000 });
  await expect(page.getByTestId("editor-overlay")).toHaveAttribute("data-boxes", /[1-9]/, { timeout: 30_000 });
}

/** Points at the page's `role` named `text` until the overlay has it as `name`, then clicks. */
async function pick(page: Page, text: string, role: "button" | "heading" = "button", name = "Button") {
  await expect(async () => {
    const k = await page.locator(`[data-frame="s1"] iframe.ed-app`).evaluate((el: HTMLIFrameElement) => {
      const r = el.getBoundingClientRect();
      return { x: r.left, y: r.top, k: r.width / el.offsetWidth };
    });
    const b = await page
      .frameLocator(`[data-frame="s1"] iframe.ed-app`)
      .getByRole(role, { name: text })
      .evaluate((el) => {
        const r = el.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      });
    await page.mouse.move(700, 800);
    await page.mouse.move(k.x + b.x * k.k, k.y + b.y * k.k);
    await expect(page.getByTestId("editor-hover")).toHaveAttribute("data-name", name, { timeout: 1000 });
  }).toPass({ timeout: 20_000 });
  await page.mouse.down();
  await page.mouse.up();
}

// Git for Windows checks a design out with its own line endings.
const source = (file: string) => readFileSync(join(designDir(app), file), "utf8").replace(/\r\n/g, "\n");
const FILES = ["src/billing/InvoicesPage.tsx", "src/components/Button.css"];

test("edits land on this button only, are listed, and undo one at a time or all at once", async ({ page }) => {
  const before = FILES.map(source);
  await open(page);
  await page.keyboard.press("e");
  const bar = page.getByTestId("editor-your-edits");
  await expect(bar).toContainText("No changes yet");
  await pick(page, "New invoice");
  await expect(page.getByTestId("editor-inspector-name")).toHaveText("Button");
  await expect(page.getByTestId("editor-applies-here")).toHaveAttribute("aria-checked", "true");
  await expect(page.getByTestId("editor-applies-all")).toHaveText(/^All \d+ uses$/, { timeout: 15_000 });

  // Two clicks in a row, the second before the first is saved: both land.
  await page.getByTestId("editor-design-corners-full").click();
  await page.getByTestId("editor-design-weight-700").click();
  await expect(page.getByTestId("editor-your-edits-count")).toHaveText("2 changes", { timeout: 30_000 });
  expect(source(FILES[0]!)).toContain('<Button className="button-new-invoice">New invoice</Button>');
  expect(source(FILES[1]!)).toContain(".btn.button-new-invoice {\n  border-radius: var(--radius-pill);\n  font-weight: 700;\n}");
  const radius = (name: string) =>
    page
      .frameLocator(`[data-frame="s1"] iframe.ed-app`)
      .getByRole("button", { name })
      .evaluate((el) => getComputedStyle(el).borderRadius);
  await expect.poll(() => radius("New invoice"), { timeout: 15_000 }).toBe("999px");
  expect(await radius("Export")).not.toBe("999px");

  // Code: the file of the picked use, its changed line marked.
  await page.getByTestId("editor-inspector-tab-code").click();
  await expect(page.locator('[data-testid="editor-code-lines"] [data-add]')).toContainText("button-new-invoice", { timeout: 15_000 });
  await page.getByTestId("editor-inspector-tab-design").click();

  await page.getByTestId("editor-your-edits-count").click();
  const rows = page.getByTestId("editor-your-edit");
  await expect(rows).toHaveText([/Corners.*to Full/, /Weight.*to Bold/]);
  const axe = await new AxeBuilder({ page }).include('[data-testid="editor-your-edits"]').include('[data-testid="editor-inspector"]').analyze();
  expect(axe.violations.map((v) => v.id)).toEqual([]);
  await page.getByRole("button", { name: "Undo Corners" }).click();
  await expect(page.getByTestId("editor-your-edits-count")).toHaveText("1 change", { timeout: 30_000 });
  expect(source(FILES[1]!)).toContain(".btn.button-new-invoice {\n  font-weight: 700;\n}");
  await page.getByTestId("editor-your-edits-undo-all").click();
  await expect(bar).toContainText("No changes yet", { timeout: 30_000 });
  expect(FILES.map(source)).toEqual(before);
});

test("a part every page shows is asked about before a hand edit or a message changes it", async ({ page }) => {
  test.setTimeout(240_000);
  const header = ["src/layout/PageHeader.tsx", "src/layout/PageHeader.css"];
  const before = header.map(source);
  await open(page);
  await page.keyboard.press("e");
  await pick(page, "Invoices", "heading", "PageHeader");
  await page.getByTestId("composer-input").fill("Make this warmer");
  await page.getByTestId("composer-input").press("Enter");
  const card = page.getByTestId("run-approval");
  await expect(card).toContainText("Page header is used in 4 places, on 4 pages.", { timeout: 120_000 });
  expect(header.map(source)).toEqual(before);
  await page.getByTestId("run-skip").click();
  await expect(card).toHaveCount(0);

  await page.getByTestId("editor-design-weight-600").click();
  await expect(page.getByTestId("editor-reach")).toContainText("Page header is used in 4 places, on 4 pages.", { timeout: 15_000 });
  expect(header.map(source)).toEqual(before);
  await page.getByTestId("editor-reach-all").click();
  await expect(page.getByTestId("editor-your-edits-count")).toHaveText("1 change", { timeout: 30_000 });
  await page.getByTestId("editor-your-edits-undo-all").click();
  await expect(page.getByTestId("editor-your-edits")).toContainText("No changes yet", { timeout: 30_000 });
  expect(header.map(source)).toEqual(before);
});

test("a comment is pinned, answered, sent to the chat once, and resolved", async ({ page }) => {
  await open(page);
  await page.getByTestId("composer-input").fill("Before that:");
  await page.getByTestId("composer-tool-comment").click();
  await pick(page, "New invoice");
  await expect(page.getByTestId("comment-inline")).toContainText("On Button");
  await page.keyboard.type("Too loud");
  await page.getByTestId("comment-inline-post").click();
  await expect(page.getByTestId("comment-pin")).toHaveCount(1);
  await page.getByTestId("comment-pin").click();
  const reply = page.getByTestId("comment-thread").getByRole("textbox", { name: "Reply" });
  await reply.fill("Fine by me");
  await reply.press("Enter");
  await expect(page.getByTestId("comments-reply")).toContainText("Fine by me");

  // What was typed stays; the comment and its reply follow it.
  await page.getByTestId("comments-send").click();
  await expect(page.getByTestId("composer-input")).toHaveValue(/^Before that:\s+Comment on Invoices, Button \(src\/.*\): Too loud\n.*Fine by me$/);
  await expect(page.getByTestId("comments-send")).toHaveCount(0);
  await page.getByTestId("thread-resolve").click();
  await expect(page.getByTestId("comments-resolved")).toHaveText(/1/);
  await expect(page.getByTestId("comment-pin")).toHaveCount(0);
});

test("a comment that saves slowly leaves the next one's words alone", async ({ page }) => {
  await open(page);
  let save = () => {};
  const held = new Promise<void>((r) => (save = r));
  await page.route("**/api/session/notes", async (route) => {
    if (route.request().method() === "POST") await held;
    await route.continue();
  });
  await page.getByTestId("composer-tool-comment").click();
  await pick(page, "New invoice");
  await page.getByTestId("comment-inline").getByRole("textbox").fill("First");
  await page.getByTestId("comment-inline-post").click();
  await pick(page, "Invoices", "heading", "PageHeader");
  const field = page.getByTestId("comment-inline").getByRole("textbox");
  await field.fill("Second");
  save();
  await expect(page.getByTestId("comment-pin")).toHaveCount(1);
  await expect(field).toHaveValue("Second");
});
