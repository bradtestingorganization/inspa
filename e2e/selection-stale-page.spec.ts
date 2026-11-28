// Playwright project `selection-stale-page` (derived from this file, see e2e/projects.mjs): #1754, build plugin: an edit from a page that is behind its file is refused; after the page catches up, or when it catches up while an edit is on its way, the edit lands on the selected element and never on the element now at its old place; starts `inspa` itself
//
// E2E for #1754 (and QA on PR #1781). With the build plugin the page's stamps are exact for the text it last ran,
// and a page can be behind its files: a hot update that fails (here an import that does not resolve) leaves it as
// it was. The page proves its locations with selection tokens (the plugin's modules record the text they were
// compiled from and each stamp's mark), the UI sends them, and the server holds a location to its token.
// The selected element is the page title (`PageHeader.tsx:14:9`); the edit is ↓ + Enter (a top margin).
//   - the ticket's repro: a save the page cannot apply puts a `<span>` at 14:9; the title selected in the stale
//     page is refused, nothing is written;
//   - QA 1: then the page catches up (the import fixed: the title is at 15:9) and the title is selected again:
//     the edit lands on the title, not on the span at the old 14:9;
//   - QA 2: an agent saves the span above the title right before Enter: the edit lands on the title or is
//     refused, never on the span;
//   - held: the title deleted right before Enter is refused (the subtitle now at 14:9 is untouched); a change
//     below the title right before Enter lands on the title.
//
// Runs against a throwaway copy of examples/invoices (examples/.e2e-stale-page-<random>/, gitignored).
import type { ChildProcess } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { tool as getSelection } from "../packages/cli/src/mcp/tools/selection";
import { APP_FRAME, expectInApp, git, killTree, makeDemoCopy, openPanel, removeDir, seedWorkspace, startInspa } from "./helpers";

const FILE = "src/layout/PageHeader.tsx";
const MARGIN = 'style={{ margin: "var(--space-1) 0px 0px" }}';

let tmp = "";
let inspa: ChildProcess | undefined;
let url = "";
let original = "";
const file = () => join(tmp, FILE);
const read = () => readFileSync(file(), "utf8");

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  test.setTimeout(120_000);
  tmp = makeDemoCopy(".e2e-stale-page-");
  // Vite's error overlay would cover the page after a failed update; the page under it is what matters here.
  const config = join(tmp, "vite.config.ts");
  writeFileSync(config, readFileSync(config, "utf8").replace("export default defineConfig({", "export default defineConfig({\n  server: { hmr: { overlay: false } },"));
  git(tmp, "commit", "-qam", "no error overlay", "--no-gpg-sign");
  seedWorkspace(tmp);
  const started = await startInspa(tmp);
  inspa = started.child;
  url = new URL("/?view=editor", started.url).toString();
  original = read();
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (tmp) await removeDir(tmp);
});

const title = (page: Page) => page.frameLocator(APP_FRAME).locator("h1.page-header__title");

async function open(page: Page): Promise<void> {
  writeFileSync(file(), original);
  await page.goto(url);
  await expectInApp(page, () => expect(title(page)).toHaveAttribute("data-inspa-src", `${FILE}:14:9`, { timeout: 30_000 }));
}

async function select(page: Page, line: number): Promise<void> {
  await expect(async () => {
    await title(page).click();
    await expect(page.getByTestId("selection-chip")).toContainText(`PageHeader.tsx:${line}`, { timeout: 1000 });
  }).toPass({ timeout: 30_000 });
}

/** ↓ on the selected title: one change previewing. */
async function nudge(page: Page): Promise<void> {
  await title(page).click();
  await page.keyboard.press("ArrowDown");
  await expect(page.getByTestId("inspector-pending")).toHaveText("1 change previewing");
}

const editAnswer = (page: Page) => page.waitForResponse((res) => new URL(res.url()).pathname === "/api/edit" && res.request().method() === "POST");

/** The line of the file that has `needle`. */
const lineWith = (needle: string) => read().split("\n").find((line) => line.includes(needle)) ?? "";

const withSpan = (text: string) => text.replace(`        <h1 className`, `        <span className="kicker">New</span>\n        <h1 className`);
const badImport = (text: string) => text.replace(`import "./PageHeader.css";`, `import "./PageHeader.css"; import "./not-a-module";`);

test("the ticket's repro, then QA 1: refused in the stale page; once it caught up, the title selected again gets the edit, not the span", async ({ page }) => {
  test.setTimeout(180_000);
  await open(page);
  await select(page, 14);
  await openPanel(page, "inspector");

  const broken = badImport(withSpan(original));
  writeFileSync(file(), broken);
  await page.waitForTimeout(3000); // the hot update is tried and fails
  await expect(title(page)).toHaveAttribute("data-inspa-src", `${FILE}:14:9`);
  await page.keyboard.press("Escape");
  await select(page, 14);
  await expect
    .poll(async () => ((await getSelection.run({}, { root: tmp })).content[0] as { text: string }).text, { timeout: 10_000 })
    .toMatch(/"previewBehind": true/);
  const refused = editAnswer(page);
  await nudge(page);
  await page.keyboard.press("Enter");
  expect((await refused).status()).toBe(409);
  await page.waitForTimeout(1000);
  expect(read()).toBe(broken);

  // The import is fixed: the page applies the update and the title is at 15:9.
  writeFileSync(file(), withSpan(original));
  await expect(title(page)).toHaveAttribute("data-inspa-src", `${FILE}:15:9`, { timeout: 30_000 });
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await select(page, 15);
  const answer = editAnswer(page);
  await nudge(page);
  await page.keyboard.press("Enter");
  expect((await answer).status()).toBe(200);
  await expect.poll(() => lineWith("page-header__title"), { timeout: 60_000 }).toContain(MARGIN);
  expect(lineWith('className="kicker"')).not.toContain(MARGIN);
});

test("QA 2: a line saved above the title right before Enter: the edit lands on the title or is refused, never on the span", async ({ page }) => {
  test.setTimeout(180_000);
  await open(page);
  await select(page, 14);
  await openPanel(page, "inspector");
  await nudge(page);
  const first = editAnswer(page);
  writeFileSync(file(), withSpan(original));
  await page.keyboard.press("Enter");
  await first;
  await page.waitForTimeout(6000); // a retry, if any, has gone and been answered
  expect(lineWith('className="kicker"')).not.toContain(MARGIN);
  const onTitle = lineWith("page-header__title").includes(MARGIN);
  expect(onTitle || read() === withSpan(original)).toBe(true);
});

test("held: the title deleted right before Enter is refused; the subtitle now at its place is untouched", async ({ page }) => {
  test.setTimeout(180_000);
  await open(page);
  await select(page, 14);
  await openPanel(page, "inspector");
  await nudge(page);
  const deleted = original.replace(`        <h1 className="page-header__title">{title}</h1>\n`, "");
  expect(deleted.split("\n")[13]).toContain("<p ");
  const answer = editAnswer(page);
  writeFileSync(file(), deleted);
  await page.keyboard.press("Enter");
  expect((await answer).status()).toBe(409);
  await page.waitForTimeout(6000);
  expect(read()).toBe(deleted);
});

test("held: a change below the title right before Enter: the edit lands on the title", async ({ page }) => {
  test.setTimeout(180_000);
  await open(page);
  await select(page, 14);
  await openPanel(page, "inspector");
  await nudge(page);
  writeFileSync(file(), `${original}// a line at the end\n`);
  await page.keyboard.press("Enter");
  await expect.poll(() => lineWith("page-header__title"), { timeout: 60_000 }).toContain(MARGIN);
  expect(read().split("\n").filter((line) => line.includes(MARGIN))).toHaveLength(1);
});

test("#1783: nudges refused because the file moved under them leave nothing behind: the next one steps from what the page shows", async ({ page }) => {
  test.setTimeout(180_000);
  await open(page);
  await select(page, 14);
  await openPanel(page, "inspector");
  let text = original;
  for (let round = 1; round <= 3; round++) {
    await nudge(page);
    // An agent saves a line above the title; the page shows it (the title moves down) before Enter, whose
    // change is still the one made for the old place: refused, and dropped.
    text = `// agent ${round}\n${text}`;
    writeFileSync(file(), text);
    await expect(title(page)).toHaveAttribute("data-inspa-src", `${FILE}:${14 + round}:9`, { timeout: 30_000 });
    await expect(page.getByTestId("selection-chip")).toContainText(`PageHeader.tsx:${14 + round}`, { timeout: 30_000 });
    const answer = editAnswer(page);
    await page.keyboard.press("Enter");
    expect((await answer).status(), `round ${round}`).toBe(409);
    await expect(page.getByTestId("inspector-pending")).toHaveText("No changes");
    // Nothing of the dropped change is left on the element.
    await expect.poll(() => title(page).evaluate((el) => getComputedStyle(el).marginTop), { timeout: 10_000 }).toBe("0px");
  }
  // The page shows the file as it is: one ↓ is one step.
  const answer = editAnswer(page);
  await nudge(page);
  await page.keyboard.press("Enter");
  expect((await answer).status()).toBe(200);
  await expect.poll(() => lineWith("page-header__title"), { timeout: 60_000 }).toContain(MARGIN);
});
