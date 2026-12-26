// Playwright project `library` (derived from this file, see e2e/projects.mjs): the project's own design system, on a
// copy of examples/ledgerly with the fake agent: the real parts drawn live, one part with its kinds, a color changed on
// every page before it is saved and undone after, what is repeated made into one component, a component asked for, and
// what adding a well-known library would do. Nothing here installs anything.
import type { ChildProcess } from "node:child_process";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { fakeHold, type FakeHold } from "./fake-hold";
import { designDir, killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";
let hold: FakeHold | undefined;
const read = (file: string) => readFileSync(join(designDir(app), file), "utf8");
const diff = () => execFileSync("git", ["diff", "--", "src"], { cwd: designDir(app), encoding: "utf8" });
const changed = () =>
  diff()
    .split("\n")
    .filter((l) => /^[+-] /.test(l))
    .map((l) => l.replace(/^([+-])\s+/, "$1 ").trimEnd());

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-library-");
  seedWorkspace(app, {
    schemaVersion: 2,
    screens: [{ id: "s1", route: "/invoices", label: "Invoices", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 }],
    sections: [],
    flows: [],
  });
  hold = fakeHold(app);
  hold.release();
  const started = await startInspa(app, hold.env);
  inspa = started.child;
  baseUrl = started.url;
});
test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  hold?.remove();
  if (app) await removeDir(app);
});

const stage = (page: Page) => page.getByTestId("library-stage");
const undo = (page: Page) =>
  page.evaluate(() => fetch("/api/session/undo", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }).then((r) => r.status));

async function open(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(baseUrl);
  await expect(page.getByTestId("editor-frame")).toHaveCount(1, { timeout: 30_000 });
  await page.keyboard.press("ControlOrMeta+2");
  await expect(stage(page)).toBeVisible({ timeout: 30_000 });
}

test("shows the project's real parts, and one with every kind it comes in", async ({ page }) => {
  const errors: string[] = [];
  page.on("console", (m) => m.type() === "error" && /TypeError/.test(m.text()) && errors.push(m.text()));
  page.on("pageerror", (e) => errors.push(String(e)));
  await open(page);
  const button = page.locator('[data-testid="library-part"][data-name="Button"]');
  await expect(button.locator(".ed-pv")).toHaveAttribute("data-status", "drawn", { timeout: 30_000 });

  await button.click();
  const one = page.getByTestId("library-component");
  await expect(one).toContainText("Every kind and state");
  await expect(one.locator('.ed-pv[data-status="drawing"]')).toHaveCount(0, { timeout: 30_000 });
  expect(await one.locator('.ed-pv[data-status="drawn"]').count()).toBeGreaterThan(4);
  const aside = page.getByTestId("library-part-aside");
  await expect(aside).not.toContainText(".tsx");
  await aside.getByRole("tab", { name: "Code" }).click();
  await expect(aside).toContainText("src/components/Button.tsx");
  await aside.getByRole("tab", { name: "Component" }).click();

  await page.getByRole("button", { name: "Write notes" }).click();
  await page.getByRole("textbox", { name: "When to use it, a line each" }).fill("One main button per page.");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByTestId("library-notes")).toContainText("One main button per page.");
  expect(errors).toEqual([]);
});

test("the library stays beside the chat: a message is about the open component, and Frames brings the pages back", async ({ page }) => {
  await open(page);
  await expect(page.getByTestId("rail-library")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("editor-panel")).toHaveAttribute("data-panel", "chat");
  await page.locator('[data-testid="library-part"][data-name="Button"]').click();
  await expect(page.getByTestId("composer-chip-component-Button")).toBeVisible();
  const sent = page.waitForRequest((r) => r.method() === "POST" && (r.postData() ?? "").includes("Make it rounder"));
  await page.getByTestId("composer-input").fill("Make it rounder");
  await page.keyboard.press("Enter");
  expect((await sent).postData()).toContain("component Button");
  await expect(page.getByTestId("chat-entry").last()).toHaveAttribute("data-status", /landed|done/, { timeout: 60_000 });
  await expect(page.getByTestId("library-component")).toBeVisible();
  // History opens in the panel, over nothing.
  await page.getByTestId("rail-history").click();
  await expect(page.getByTestId("editor-panel")).toHaveAttribute("data-panel", "history");
  await expect(page.getByTestId("library-component")).toBeVisible();
  await page.keyboard.press("ControlOrMeta+1");
  await expect(stage(page)).toHaveCount(0);
  await expect(page.getByTestId("editor-panel")).toHaveAttribute("data-panel", "history");
  await expect.poll(() => undo(page)).toBe(200);
});

test("a component goes on a page the way it was set, by clicking the place, and undo takes it off", async ({ page }) => {
  await open(page);
  const button = page.locator('[data-testid="library-part"][data-name="Button"]');
  await expect(button).toBeVisible({ timeout: 30_000 });
  await button.click();
  const aside = page.getByTestId("library-part-aside");
  await aside.getByRole("textbox", { name: "Label" }).fill("Set in the library");
  await expect(page.getByTestId("library-component")).toContainText(">Set in the library</Button>");
  await page.getByTestId("library-put").click();
  await expect(page.getByTestId("library-placing")).toContainText("Click where Button goes");
  const frame = page.getByTestId("editor-frame");
  const box = (await frame.boundingBox())!;
  const to = { x: box.x + Math.min(box.width, 600) / 2, y: box.y + Math.min(box.height, 300) / 2 };
  await page.mouse.move(to.x - 40, to.y - 40);
  await page.mouse.move(to.x, to.y, { steps: 4 });
  await expect(page.getByTestId("library-ghost")).toBeVisible();
  await expect(page.locator(".ed-ld > [data-on]").first()).toBeVisible({ timeout: 15_000 });
  await page.mouse.click(to.x, to.y);
  await expect(page.getByTestId("library-note")).toContainText("Button is on the page", { timeout: 60_000 });
  await expect(page.getByTestId("library-placing")).toHaveCount(0);
  const shown = page.frameLocator('[data-testid="editor-frame"] iframe.ed-app').getByText("Set in the library");
  await expect(shown.first()).toBeVisible({ timeout: 60_000 });
  expect(await undo(page)).toBe(200);
  await expect(shown).toHaveCount(0, { timeout: 60_000 });
});

test("a color changes on the page before it is saved, saving writes one line, and undo puts it back", async ({ page }) => {
  await open(page);
  await page.locator('[data-testid="library-color"][data-name="--color-accent"]').click();
  const link = page.locator('[data-frame="s1"] iframe').first().contentFrame().locator(".sidebar__link--active").first();
  await expect(link).toHaveCSS("background-color", "rgb(43, 89, 255)", { timeout: 60_000 });

  const panel = page.getByTestId("library-style");
  const value = panel.getByTestId("library-value");
  await value.fill("nonsense");
  // One ring, around the whole field.
  await expect(page.getByTestId("editor-focus-ring")).toBeHidden();
  await expect(panel.getByRole("button", { name: "Save" })).toBeDisabled();
  await value.fill("#0f766e");
  await expect(link).toHaveCSS("background-color", "rgb(15, 118, 110)");
  expect(changed()).toEqual([]);
  await panel.getByRole("button", { name: "Save" }).click();
  await expect(page.getByTestId("library-said")).toContainText("One line changed", { timeout: 30_000 });
  expect(changed()).toEqual(["- --color-accent: #2b59ff;", "+ --color-accent: #0f766e;"]);
  await expect(value).toHaveValue("#0f766e");
  await expect(link).toHaveCSS("background-color", "rgb(15, 118, 110)");
  await panel.getByRole("button", { name: "Undo" }).click();
  await expect.poll(changed).toEqual([]);
  await expect(page.getByTestId("library-said")).toContainText("back to how it was");

  // Dark is its own line, and says it shows after it is saved.
  await panel
    .getByRole("radio", { name: "Dark" })
    .or(panel.getByRole("button", { name: "Dark" }))
    .click();
  await value.fill("#99f6e4");
  await expect(panel).toContainText("shows after you save it");
  await panel.getByRole("button", { name: "Save" }).click();
  await expect.poll(changed, { timeout: 30_000 }).toEqual(["- --color-accent: #5b7cff;", "+ --color-accent: #99f6e4;"]);
  await expect.poll(() => undo(page)).toBe(200);
  await expect.poll(changed).toEqual([]);
});

test("what is repeated by hand becomes one component in every place, and undo puts the page back", async ({ page }) => {
  test.setTimeout(120_000);
  await open(page);
  await page.getByTestId("library-repeats").click();
  await expect(page.getByTestId("library-repeat")).toBeVisible();
  await page.getByTestId("library-repeat-aside").getByRole("textbox", { name: "Name" }).fill("Summary label");
  await page.getByRole("button", { name: "Make component" }).click();
  await expect(page.getByTestId("library-component")).toBeVisible({ timeout: 60_000 });
  expect(read("src/components/SummaryLabel.tsx")).toContain("export function SummaryLabel");
  expect(diff()).toContain("+            <SummaryLabel");
  await expect.poll(() => undo(page)).toBe(200);
  await expect.poll(changed).toEqual([]);
});

test("picking part of a page for a component goes on in a narrow window, where Edit folds the library away", async ({ page }) => {
  await open(page);
  await page.setViewportSize({ width: 1100, height: 760 });
  await page.getByTestId("library-new").click();
  await page.getByRole("menuitem", { name: /Component from a page/ }).click();
  await expect(page.getByTestId("editor-inspector")).toBeVisible();
  await expect(page.getByTestId("library-making")).toContainText("Pick the part of a page");
  await page.getByTestId("library-making").getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByTestId("library-making")).toHaveCount(0);
});

test("a component asked for shows beside the chat once it is written", async ({ page }) => {
  test.setTimeout(120_000);
  await open(page);
  await page.getByTestId("library-new").click();
  // All of it can be seen and pressed.
  const whole = (el: Element) => {
    const r = el.getBoundingClientRect();
    return !!document.elementFromPoint(r.right - 12, r.top + r.height / 2)?.closest(".ed-lib-pop");
  };
  await expect.poll(() => page.getByRole("menu", { name: "Add to your library" }).evaluate(whole)).toBe(true);
  await page.getByRole("menuitem", { name: /Ask for/ }).click();
  await page.getByRole("textbox", { name: "What should it do?" }).fill("A card for a number that went up or down");
  hold!.hold();
  await page.getByRole("button", { name: "Ask Claude" }).click();
  await expect(page.getByTestId("library-new-screen")).toContainText("Claude is on it");
  // The fake agent makes no component, so this writes what one would while it works, in the design the message starts.
  await expect.poll(() => designDir(app), { timeout: 60_000 }).not.toBe(app);
  await expect(page.getByTestId("chat-entry").last()).toHaveAttribute("data-status", "working", { timeout: 60_000 });
  mkdirSync(join(designDir(app), "src/components"), { recursive: true });
  writeFileSync(
    join(designDir(app), "src/components/Trend.tsx"),
    'export function Trend({ kind = "up" }: { kind?: "up" | "down" }) {\n  return <strong>{kind === "up" ? "Up 12%" : "Down 8%"}</strong>;\n}\n',
  );
  hold!.release();
  const made = page.getByTestId("library-new-screen");
  await expect(made).toContainText("New, not used yet", { timeout: 60_000 });
  await expect(made.locator('.ed-pv[data-status="drawn"]')).toHaveCount(2, { timeout: 30_000 });
  await made.getByRole("button", { name: "Add to library" }).click();
  await expect(page.getByTestId("library-component")).toBeVisible();
});

test("adding a library says what it does first, and what can't be added says why", async ({ page }) => {
  await open(page);
  await page.getByTestId("library-new").click();
  await page.getByRole("menuitem", { name: /Add a library/ }).click();
  const dialog = page.getByTestId("library-add-dialog");
  await expect(dialog.locator('[data-testid^="library-add-"][aria-pressed]')).toHaveCount(8, { timeout: 30_000 });
  await dialog.getByTestId("library-add-mantine").click();
  await expect(dialog).toContainText("Installs @mantine/core");
  await expect(dialog.getByRole("button", { name: "Add Mantine" })).toBeEnabled();
  // Ledgerly has no Tailwind, which shadcn/ui is drawn with.
  await dialog.getByTestId("library-add-shadcn").click();
  await expect(dialog).toContainText("Tailwind");
  await expect(dialog.getByRole("button", { name: "Add shadcn/ui" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  expect(read("package.json")).not.toContain("mantine");
});
