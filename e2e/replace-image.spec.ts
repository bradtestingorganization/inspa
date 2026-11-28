// Playwright project `replace-image` (derived from this file, see e2e/projects.mjs): Replace image (#410): an <img> added to a temp copy → pick a repo asset → import + canvas → Undo; upload a PNG → src/assets/ → Undo; starts `inspa` itself
//
// E2E for Replace image (#410, v3 criterion 7), with the fake agent: select an <img> on the canvas →
// Inspector → Replace image… → the picker says where its src comes from →
//   1. pick another repo asset → the import in the source points at it, the canvas shows it after
//      hot reload, History has the step, Undo restores the old src;
//   2. upload a small PNG → it lands in src/assets/ and the source uses it → Undo removes both.
// No agent call either way.
//
// The demo has no <img>, so each test's throwaway copy of examples/ledgerly (see edit-loop.spec.ts
// for why it lives under examples/) gets one first: a logo above the sidebar brand, imported from
// src/assets/logo.svg, plus a second asset (mark.svg) to pick, committed as the copy's baseline.
// The shipped demo stays untouched, so no other spec's selectors move.
import type { ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { APP_FRAME, expectInApp, git, killTree, makeDemoCopy, panelTab, readText, removeDir, selectInApp, startInspa } from "./helpers";

const LOGO = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><circle cx="8" cy="8" r="7" fill="#2563eb"/></svg>';
const MARK = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect x="1" y="1" width="14" height="14" fill="#16a34a"/></svg>';
// A 1x1 PNG: the upload fixture.
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
// Vite's dev server inlines a small SVG import as a data: URL (and serves a PNG by its path), so the
// canvas is checked by what the src holds: each SVG's colour, or the PNG's file name.
const SHOWS_LOGO = /2563eb/;
const SHOWS_MARK = /16a34a/;
const SHOWS_PNG = /badge\.png$|^data:image\/png/;
const IMPORT = 'import logoUrl from "../assets/logo.svg";';
const BRAND = '      <div className="sidebar__brand">Ledgerly</div>';
const IMG = '      <img className="sidebar__logo" src={logoUrl} alt="Ledgerly logo" width={24} height={24} />';

let app = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";
let file = "";
let original = "";
let line = 0;

/** The demo copy plus one imported <img> and two SVGs, committed so git status starts clean. */
function addImage(dir: string): void {
  const assets = join(dir, "src", "assets");
  mkdirSync(assets, { recursive: true });
  writeFileSync(join(assets, "logo.svg"), LOGO);
  writeFileSync(join(assets, "mark.svg"), MARK);
  const sidebar = join(dir, "src", "layout", "Sidebar.tsx");
  const code = readFileSync(sidebar, "utf8");
  expect(code).toContain(BRAND);
  writeFileSync(sidebar, code.replace('import "./Sidebar.css";', `import "./Sidebar.css";\n${IMPORT}`).replace(BRAND, `${IMG}\n${BRAND}`));
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "add a logo image", "--no-gpg-sign");
}

// A fresh copy and server per test: each one (and each --repeat-each run) starts from one clean History.
test.beforeEach(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-replace-image-");
  addImage(app);
  file = join(app, "src", "layout", "Sidebar.tsx");
  original = readFileSync(file, "utf8");
  line = original.split("\n").indexOf(IMG) + 1;
  expect(line).toBeGreaterThan(0);
  const started = await startInspa(app);
  inspa = started.child;
  inspaUrl = new URL("/?view=editor", started.url).toString();
});

test.afterEach(async () => {
  if (inspa) await killTree(inspa);
  inspa = undefined;
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

/** Select the logo on the canvas, open Replace image… from the Inspector; returns the picker. */
async function openPicker(page: Page) {
  const logo = page.frameLocator(APP_FRAME).getByRole("img", { name: "Ledgerly logo" });
  await page.goto(inspaUrl);
  await expectInApp(page, () => expect(logo).toBeVisible({ timeout: 30_000 }));
  await expect(logo).toHaveAttribute("src", SHOWS_LOGO);
  await selectInApp(page, logo, `Sidebar.tsx:${line}`);
  const inspectorTab = panelTab(page, "inspector");
  await expect(async () => {
    await inspectorTab.click();
    await expect(inspectorTab).toHaveAttribute("aria-selected", "true", { timeout: 1_000 });
  }).toPass({ timeout: 15_000 });
  await page.getByTestId("inspector-replace-image").click();
  const picker = page.getByTestId("replace-image");
  await expect(picker).toBeVisible();
  await expect(picker.getByTestId("replace-image-current")).toContainText("<img> shows ../assets/logo.svg", { timeout: 15_000 });
  return { picker, logo };
}

async function openHistory(page: Page): Promise<void> {
  // Under load a late re-render can swallow the first click, so retry it (as swap.spec.ts does).
  const historyTab = panelTab(page, "history");
  await expect(async () => {
    await historyTab.click();
    await expect(historyTab).toHaveAttribute("aria-selected", "true", { timeout: 1_000 });
  }).toPass({ timeout: 15_000 });
}

function trackAgentCalls(page: Page): string[] {
  const calls: string[] = [];
  page.on("request", (req) => {
    if (/\/api\/(edit|variants)$/.test(req.url()) && req.method() === "POST") calls.push(req.url());
  });
  return calls;
}

test("pick a repo asset → the import and the canvas show it, one History step → Undo restores the old src", async ({ page }) => {
  test.setTimeout(180_000);
  const agentCalls = trackAgentCalls(page);
  const status = page.locator('[role="status"][data-state]');
  const { picker, logo } = await test.step("select the logo → Inspector → Replace image…", () => openPicker(page));

  await test.step("the picker lists both repo images; the current one is disabled", async () => {
    const choices = picker.getByTestId("replace-image-choice");
    await expect(choices.filter({ hasText: "current" })).toBeDisabled({ timeout: 15_000 });
    await expect(choices.filter({ hasText: "current" })).toHaveAttribute("title", "It already shows src/assets/logo.svg");
    await expect(choices.filter({ hasText: "mark.svg" })).toBeEnabled();
    expect(readText(file)).toBe(original);
  });

  await test.step("pick mark.svg → the import points at it, no agent, and hot reload shows it", async () => {
    await picker.getByTestId("replace-image-choice").filter({ hasText: "mark.svg" }).click();
    await expect(status).toHaveAttribute("data-state", "done", { timeout: 60_000 });
    await expect(picker).toBeHidden();
    await expect.poll(() => readText(file), { timeout: 30_000 }).toBe(original.replace(IMPORT, 'import logoUrl from "../assets/mark.svg";'));
    expect(git(app, "status", "--porcelain", "--untracked-files=all").trim()).toBe("M src/layout/Sidebar.tsx");
    expect(agentCalls).toEqual([]);
    await expectInApp(page, () => expect(logo).toHaveAttribute("src", SHOWS_MARK, { timeout: 20_000 }));
  });

  await test.step("History has the step; Undo restores the old src in code and on the canvas", async () => {
    await openHistory(page);
    await expect(page.getByTestId("history-step-1")).toContainText("Replaced image logo.svg → mark.svg");
    await expect(page.getByTestId("history-step-2")).toHaveCount(0);
    const undo = page.getByRole("button", { name: "Undo", exact: true });
    await expect(undo).toBeEnabled({ timeout: 30_000 });
    await undo.click();
    await expect.poll(() => readText(file), { timeout: 60_000 }).toBe(original);
    expect(git(app, "status", "--porcelain", "--untracked-files=all")).toBe("");
    await expectInApp(page, () => expect(logo).toHaveAttribute("src", SHOWS_LOGO, { timeout: 20_000 }));
  });
});

test("upload a PNG → it lands in src/assets/ and the source uses it → Undo removes both", async ({ page }) => {
  test.setTimeout(180_000);
  const agentCalls = trackAgentCalls(page);
  const status = page.locator('[role="status"][data-state]');
  const badge = join(app, "src", "assets", "badge.png");
  expect(existsSync(badge)).toBe(false);
  const { picker, logo } = await test.step("select the logo → Inspector → Replace image…", () => openPicker(page));

  await test.step("Upload… a PNG → src/assets/badge.png is written and the import points at it", async () => {
    await expect(picker.getByTestId("replace-image-upload")).toBeEnabled();
    await picker.getByTestId("replace-image-file").setInputFiles({ name: "Badge.png", mimeType: "image/png", buffer: PNG });
    await expect(status).toHaveAttribute("data-state", "done", { timeout: 60_000 });
    await expect.poll(() => existsSync(badge), { timeout: 30_000 }).toBe(true);
    expect(readFileSync(badge).equals(PNG)).toBe(true);
    expect(readText(file)).toBe(original.replace(IMPORT, 'import logoUrl from "../assets/badge.png";'));
    const changed = git(app, "status", "--porcelain", "--untracked-files=all").split("\n").map((l) => l.trim()).sort();
    expect(changed).toEqual(["?? src/assets/badge.png", "M src/layout/Sidebar.tsx"]);
    expect(agentCalls).toEqual([]);
    await expectInApp(page, () => expect(logo).toHaveAttribute("src", SHOWS_PNG, { timeout: 20_000 }));
  });

  await test.step("History has one step; Undo removes the file and restores the src", async () => {
    await openHistory(page);
    await expect(page.getByTestId("history-step-1")).toContainText("Replaced image logo.svg → badge.png");
    await expect(page.getByTestId("history-step-2")).toHaveCount(0);
    const undo = page.getByRole("button", { name: "Undo", exact: true });
    await expect(undo).toBeEnabled({ timeout: 30_000 });
    await undo.click();
    await expect.poll(() => readText(file), { timeout: 60_000 }).toBe(original);
    await expect.poll(() => existsSync(badge), { timeout: 30_000 }).toBe(false);
    expect(git(app, "status", "--porcelain", "--untracked-files=all")).toBe("");
    await expectInApp(page, () => expect(logo).toHaveAttribute("src", SHOWS_LOGO, { timeout: 20_000 }));
  });
});
