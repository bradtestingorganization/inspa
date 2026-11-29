// Playwright project `add-label` (derived from this file, see e2e/projects.mjs): Add label (#505): an unlabeled icon button added to a temp copy → Missing label → Add label (suggested "Search") → aria-label in the JSX → the section shows the name → one History step → Undo; starts `inspa` itself
//
// E2E for Add label (#505), with the fake agent: select an icon-only button with no accessible
// name → Inspector → Accessibility says "Missing label" and offers Add label with "Search"
// suggested from its <SearchIcon /> → Apply writes aria-label="Search" into the JSX (no agent) →
// after hot reload the section shows the new name, History has one step, and Undo restores the code.
//
// The demo has no unlabeled icon button, so the throwaway copy of examples/ledgerly (see
// edit-loop.spec.ts for why it lives under examples/) gets one first, next to the sidebar brand,
// committed as the copy's baseline. The shipped demo stays untouched, so no other spec's selectors
// move (as replace-image.spec.ts does for its <img>).
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { APP_FRAME, expectInApp, git, killTree, makeDemoCopy, panelTab, readText, removeDir, startInspa } from "./helpers";

const BRAND = '      <div className="sidebar__brand">Ledgerly</div>';
const BUTTON = '      <button type="button" className="sidebar__search" style={{ padding: 8 }}>';
const ICON = `
function SearchIcon() {
  return (
    <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" style={{ pointerEvents: "none" }}>
      <circle cx="7" cy="7" r="5" fill="none" stroke="currentColor" strokeWidth="2" />
    </svg>
  );
}
`;

let app = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";
let file = "";
let original = "";
let line = 0;

/** The demo copy plus an icon-only button with no label, committed so git status starts clean. */
function addIconButton(dir: string): void {
  const sidebar = join(dir, "src", "layout", "Sidebar.tsx");
  const code = readFileSync(sidebar, "utf8");
  expect(code).toContain(BRAND);
  const button = `${BUTTON}\n        <SearchIcon />\n      </button>`;
  writeFileSync(sidebar, `${code.replace(BRAND, `${BRAND}\n${button}`)}${ICON}`);
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "add an unlabeled icon button", "--no-gpg-sign");
}

test.beforeEach(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-add-label-");
  addIconButton(app);
  file = join(app, "src", "layout", "Sidebar.tsx");
  original = readFileSync(file, "utf8");
  line = original.split("\n").indexOf(BUTTON) + 1;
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

test("Missing label → Add label (suggested) → aria-label in the code, the section shows the name, one History step, Undo", async ({ page }) => {
  test.setTimeout(180_000);
  const agentCalls: string[] = [];
  page.on("request", (req) => {
    if (/\/api\/(edit|variants)$/.test(req.url()) && req.method() === "POST") agentCalls.push(req.url());
  });
  const button = page.frameLocator(APP_FRAME).locator(".sidebar__search");
  const panel = page.getByRole("complementary", { name: "Inspector" });
  const section = panel.getByRole("region", { name: "Accessibility" });

  await test.step("select the icon button: Accessibility says Missing label and offers Add label", async () => {
    await page.goto(inspaUrl);
    await expectInApp(page, () => expect(button).toBeVisible({ timeout: 30_000 }));
    await expect(async () => {
      await button.click({ position: { x: 3, y: 3 } });
      await expect(page.getByTestId("selection-chip")).toContainText(`Sidebar.tsx:${line}`, { timeout: 1000 });
    }).toPass({ timeout: 30_000 });
    const inspectorTab = panelTab(page, "inspector");
    await expect(async () => {
      await inspectorTab.click();
      await expect(inspectorTab).toHaveAttribute("aria-selected", "true", { timeout: 1_000 });
    }).toPass({ timeout: 15_000 });
    await expect(section.getByTestId("a11y-name")).toContainText(/missing/i, { timeout: 15_000 });
    await expect(section.getByTestId("a11y-role")).toContainText("button");
    await section.getByTestId("add-label-open").click();
  });

  const form = section.getByTestId("add-label");
  await test.step("the form suggests Search and says which file will change", async () => {
    await expect(form.getByTestId("add-label-input")).toHaveValue("Search", { timeout: 15_000 });
    await expect(form.getByTestId("add-label-where")).toHaveText(`Changes src/layout/Sidebar.tsx:${line}`);
    expect(readText(file)).toBe(original);
  });

  await test.step("Apply → aria-label in the JSX, no agent, and the section shows the new name", async () => {
    await form.getByTestId("add-label-apply").click();
    await expect(page.locator('[role="status"][data-state]')).toHaveAttribute("data-state", "done", { timeout: 60_000 });
    const expected = original.replace(BUTTON, BUTTON.replace("style={{ padding: 8 }}>", 'style={{ padding: 8 }} aria-label="Search">'));
    await expect.poll(() => readText(file), { timeout: 30_000 }).toBe(expected);
    expect(git(app, "status", "--porcelain", "--untracked-files=all").trim()).toBe("M src/layout/Sidebar.tsx");
    expect(agentCalls).toEqual([]);
    await expectInApp(page, () => expect(button).toHaveAttribute("aria-label", "Search", { timeout: 20_000 }));
    await expect(section.getByTestId("a11y-name")).toContainText("Search", { timeout: 20_000 });
    await expect(section.getByTestId("a11y-name")).toContainText("from aria-label");
    await expect(section.getByTestId("add-label-open")).toHaveCount(0);
  });

  await test.step("History has the one step; Undo restores the code", async () => {
    const historyTab = panelTab(page, "history");
    await expect(async () => {
      await historyTab.click();
      await expect(historyTab).toHaveAttribute("aria-selected", "true", { timeout: 1_000 });
    }).toPass({ timeout: 15_000 });
    await expect(page.getByTestId("history-step-1")).toContainText('Added aria-label "Search" to <button>');
    await expect(page.getByTestId("history-step-2")).toHaveCount(0);
    const undo = page.getByRole("button", { name: "Undo", exact: true });
    await expect(undo).toBeEnabled({ timeout: 30_000 });
    await undo.click();
    await expect.poll(() => readText(file), { timeout: 60_000 }).toBe(original);
    expect(git(app, "status", "--porcelain", "--untracked-files=all")).toBe("");
  });
});
