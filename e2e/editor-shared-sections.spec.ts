// Playwright project `editor-shared-sections` (derived from this file, see e2e/projects.mjs): Screens › Shared sections
// in editor 2 (#1413; master doc › C07-HtmlCss: "Shared sections" under the pages, a diamond, "3 pages" / "6 uses";
// Decisions › "HTML/CSS projects": shared sections as web components, P2-5). Real inspa, INSPA_AGENT=fake.
//   1. A project made from templates/html-css: Screens lists its 2 pages, then Shared sections with
//      site-header · 2 pages, site-footer · 2 pages and feature-card · N uses (the counts GET /api/sections serves).
//   2. A section row's click (or Enter) flies the camera to the first page frame that has it and selects the section
//      there (chip `<site-footer>`, the row reads selected). The group is in C07's order: site-header, site-footer, then
//      feature-card (repeated), then button (one page).
//   3. A press inside the header on pricing.html selects the section: chip `<site-header>`, inspector `<site-header>`,
//      "all pages", components/site-header.html, Used on 2 pages; composer chip site-header, "Describe a change to every page".
//      The first time a section is selected, C07's canvas note says so, once per project (gone after Got it and on
//      the next selection, and after a reload).
//   AC3. A spacing token set on the section in the inspector writes components/site-header.html and nothing else, both
//      page frames show it, and one ⌘Z puts the file back.
//   AC4. A composer run with the section selected changes only the partial.
//   4. A repo project (examples/ledgerly) has no Shared sections group.
//   5. Polish: the group and the selected section in light and dark (screenshots in test-results/editor-shared-sections-shots).
import { type ChildProcess, execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

const ROOT = path.join(import.meta.dirname, "..");
const TEMPLATE = path.join(ROOT, "templates", "html-css");
const SHOTS = path.join(ROOT, "test-results", "editor-shared-sections-shots");

let site = "";
let repo = "";
let siteInspa: ChildProcess | undefined;
let repoInspa: ChildProcess | undefined;
let siteUrl = "";
let repoUrl = "";
let served: Array<{ name: string; label: string; pages: string[] }> = [];

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  test.setTimeout(180_000);
  site = mkdtempSync(path.join(tmpdir(), "inspa-e2e-shared-sections-"));
  const siteDir = path.join(site, "juniper-tea");
  cpSync(TEMPLATE, siteDir, { recursive: true });
  const fill = (d: string) => {
    for (const entry of readdirSync(d)) {
      const abs = path.join(d, entry);
      if (statSync(abs).isDirectory()) fill(abs);
      else writeFileSync(abs, readFileSync(abs, "utf8").split("__PROJECT_NAME__").join("Juniper Tea"));
    }
  };
  fill(siteDir);
  // A project made from the template is a committed folder, as createStaticProject (packages/cli/src/static/project.ts) leaves it.
  const git = (...args: string[]) => execFileSync("git", args, { cwd: siteDir, stdio: "pipe" });
  git("init", "-q", "-b", "main");
  git("add", "-A");
  git("-c", "user.name=inspa", "-c", "user.email=inspa@localhost", "commit", "-q", "--no-gpg-sign", "-m", "Start Juniper Tea with inspa (HTML/CSS)");
  const started = await startInspa(siteDir);
  siteInspa = started.child;
  siteUrl = started.url;
  served = ((await (await fetch(new URL("/api/sections", siteUrl))).json()) as { sections: typeof served }).sections;
  repo = makeDemoCopy(".e2e-editor-shared-sections-");
  seedWorkspace(repo);
  const r = await startInspa(repo);
  repoInspa = r.child;
  repoUrl = r.url;
});

test.afterAll(async () => {
  if (siteInspa) await killTree(siteInspa);
  if (repoInspa) await killTree(repoInspa);
  if (site) await removeDir(site);
  if (repo) await removeDir(repo);
  expect(repo && existsSync(repo), `demo copy ${repo} should be removed`).toBeFalsy();
});

async function openScreens(page: Page, url: string, scheme: "light" | "dark" = "light"): Promise<void> {
  await page.emulateMedia({ colorScheme: scheme });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL("/?editor=2", url).toString());
  await expect(page.locator("[data-testid=editor-frame]").first()).toBeVisible({ timeout: 30_000 });
  await page.mouse.click(720, 880);
  await page.keyboard.press("ControlOrMeta+1");
  await expect(page.getByTestId("editor-panel")).toHaveAttribute("data-panel", "screens");
  await expect(page.getByTestId("screens-list")).toBeVisible();
}

test("an HTML/CSS site lists its pages, then its shared sections with C07's counts", async ({ page }) => {
  // The server's model, as the unit tests pin it: the header and footer are on both pages, the card is used 5 times.
  expect(served.map((s) => [s.name, s.label])).toEqual(
    expect.arrayContaining([
      ["site-header", "2 pages"],
      ["site-footer", "2 pages"],
    ]),
  );
  const card = served.find((s) => s.name === "feature-card");
  expect(card?.label).toMatch(/^\d+ uses$/);

  await openScreens(page, siteUrl);
  const panel = page.getByTestId("editor-panel");
  await expect(panel.getByTestId("screens-row")).toHaveCount(2);
  const group = panel.getByTestId("screens-sections");
  await expect(group).toBeVisible();
  await expect(group.locator(".v-gh")).toHaveText("Shared sections");
  const rows = group.getByTestId("screens-section");
  await expect(rows).toHaveCount(served.length);
  await expect(rows.filter({ hasText: "site-header" })).toContainText("2 pages");
  await expect(rows.filter({ hasText: "site-footer" })).toContainText("2 pages");
  await expect(rows.filter({ hasText: "feature-card" })).toContainText(card!.label);
  // C07's order: on most pages first, a once-per-page section before a repeated part, then the page's own order.
  await expect(rows).toHaveText([/site-header/, /site-footer/, /feature-card/, /button/]);
  // Sections come after the pages, in the same list.
  const order = await panel
    .locator("[data-testid=screens-row], [data-testid=screens-section]")
    .evaluateAll((els) => els.map((e) => e.getAttribute("data-testid")));
  expect(order.slice(0, 2)).toEqual(["screens-row", "screens-row"]);
  // No git words in the group.
  expect((await group.innerText()).toLowerCase()).not.toMatch(/\b(commit|branch|push|merge|diff|repo)\b/);

  mkdirSync(SHOTS, { recursive: true });
  await panel.screenshot({ path: path.join(SHOTS, "screens-shared-sections-light.png") });
});

test("a section row selects the first page that has it", async ({ page }) => {
  await openScreens(page, siteUrl);
  const panel = page.getByTestId("editor-panel");
  const footerOnly = served.find((s) => s.name === "site-footer")!;
  const row = panel.getByTestId("screens-section").filter({ hasText: "site-footer" });
  const target = await row.getAttribute("data-frame-id");
  expect(target, "the row knows its first page frame").toBeTruthy();
  // Select something else first, so the click is what selects the section's page.
  const other = panel
    .getByTestId("screens-row")
    .filter({ hasNot: page.locator(`[data-frame-id="${target}"]`) })
    .last();
  await other.click();
  await row.click();
  await expect(panel.locator(`[data-testid=screens-row][data-frame-id="${target}"]`)).toHaveAttribute("aria-selected", "true");
  // The section itself is selected on that page: the chip, the inspector and the row say so.
  await expect(page.getByTestId("editor-selbar-tag")).toHaveText("<site-footer>", { timeout: 20_000 });
  await expect(page.getByTestId("editor-inspector-name")).toHaveText("<site-footer>");
  await expect(page.getByTestId("editor-inspector-scope")).toHaveText("all pages");
  await expect(row).toHaveAttribute("aria-selected", "true");
  await expect(panel.getByTestId("screens-section").filter({ hasText: "site-header" })).toHaveAttribute("aria-selected", "false");
  // The first page in Screens order that includes it: the footer is on every page, so it is the first screen row.
  expect(footerOnly.pages.length).toBe(2);
  expect(target).toBe(await panel.getByTestId("screens-row").first().getAttribute("data-frame-id"));
  // From the keyboard: arrow down from the last page onto the sections, Enter goes to the section's page too.
  await other.click();
  await other.focus();
  await page.keyboard.press("ArrowDown");
  await expect(panel.getByTestId("screens-section").first()).toBeFocused();
  await page.keyboard.press("End");
  await expect(panel.getByTestId("screens-section").last()).toBeFocused();
  const lastTarget = await panel.getByTestId("screens-section").last().getAttribute("data-frame-id");
  await page.keyboard.press("Enter");
  await expect(panel.locator(`[data-testid=screens-row][data-frame-id="${lastTarget}"]`)).toHaveAttribute("aria-selected", "true");
  await expect(page.getByTestId("editor-selbar-tag")).toHaveText("<button>", { timeout: 20_000 });
});

/** A link in the site header of the frame `frameId`, in page px. */
async function headerLinkRect(page: Page, frameId: string) {
  const sel = `[data-frame="${frameId}"] iframe.ed-app`;
  const f = await page.locator(sel).evaluate((el: HTMLIFrameElement) => {
    const r = el.getBoundingClientRect();
    return { x: r.left, y: r.top, k: r.width / el.offsetWidth };
  });
  const r = await page
    .frameLocator(sel)
    .locator(".site-header nav a")
    .last()
    .evaluate((el) => {
      const b = el.getBoundingClientRect();
      return { x: b.left, y: b.top, width: b.width, height: b.height };
    });
  return { x: f.x + r.x * f.k, y: f.y + r.y * f.k, width: r.width * f.k, height: r.height * f.k };
}

test("a press inside the header on pricing.html selects the section: the chip reads <site-header>", async ({ page }) => {
  await openScreens(page, siteUrl);
  const panel = page.getByTestId("editor-panel");
  const pricing = panel.getByTestId("screens-row").filter({ hasText: "Pricing" });
  const id = (await pricing.getAttribute("data-frame-id"))!;
  await pricing.click();
  await page.keyboard.press("ControlOrMeta+1");
  await expect(page.locator(`[data-frame="${id}"] iframe.ed-app`)).toBeVisible();
  await expect(page.frameLocator(`[data-frame="${id}"] iframe.ed-app`).locator(".site-header nav a").last()).toBeVisible({ timeout: 20_000 });
  await expect
    .poll(
      async () => {
        const a = await headerLinkRect(page, id);
        await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
        return page
          .getByTestId("editor-hover")
          .getAttribute("data-name")
          .catch(() => null);
      },
      { timeout: 20_000 },
    )
    .not.toBeNull();
  const a = await headerLinkRect(page, id);
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.up();
  await expect(page.getByTestId("editor-selbar-tag")).toHaveText("<site-header>");
  // C07's canvas note, the first time a section is selected in this project.
  await expect(page.getByTestId("editor-section-note")).toContainText("<site-header> is a shared section. Edit it once, it changes on all 2 pages.");
  // The inspector: `<site-header>`, the scope "all pages", the partial's path, and Used on lists both pages.
  await expect(page.getByTestId("editor-inspector-name")).toHaveText("<site-header>");
  await expect(page.getByTestId("editor-inspector-scope")).toHaveText("all pages");
  await expect(page.getByTestId("editor-inspector-src")).toHaveText("components/site-header.html");
  await expect(page.getByTestId("editor-inspector-usedon")).toContainText("2 pages");
  // The composer: the target chip is the section and the placeholder asks for a change to every page.
  await expect(page.getByTestId("composer-target")).toContainText("site-header");
  await expect(page.getByTestId("composer-input")).toHaveAttribute("placeholder", "Describe a change to every page");
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: path.join(SHOTS, "site-header-selected-light.png") });
  await page.emulateMedia({ colorScheme: "dark" });
  await page.screenshot({ path: path.join(SHOTS, "site-header-selected-dark.png") });
  await page.emulateMedia({ colorScheme: "light" });
  // Once per project: Got it closes it, and selecting the section again (or after a reload) doesn't bring it back.
  await page.getByTestId("editor-section-note-ok").click();
  await expect(page.getByTestId("editor-section-note")).toHaveCount(0);
  // Select the page's own markup (its last card, clear of the selection bar), then the header again.
  const sel = `[data-frame="${id}"] iframe.ed-app`;
  const f = await page.locator(sel).evaluate((el: HTMLIFrameElement) => {
    const r = el.getBoundingClientRect();
    return { x: r.left, y: r.top, k: r.width / el.offsetWidth };
  });
  const h = await page
    .frameLocator(sel)
    .locator("main .grid > *")
    .last()
    .evaluate((el) => {
      const b = el.getBoundingClientRect();
      return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
    });
  await expect
    .poll(
      async () => {
        await page.mouse.move(f.x + h.x * f.k, f.y + h.y * f.k);
        await page.mouse.down();
        await page.mouse.up();
        return page
          .getByTestId("editor-selbar-tag")
          .textContent({ timeout: 1000 })
          .catch(() => null);
      },
      { timeout: 20_000 },
    )
    .not.toBe("<site-header>");
  await selectHeader(page, id);
  await expect(page.getByTestId("editor-section-note")).toHaveCount(0);
});

test("dark: the group reads the same", async ({ page }) => {
  await openScreens(page, siteUrl, "dark");
  const panel = page.getByTestId("editor-panel");
  await expect(panel.getByTestId("screens-sections")).toBeVisible();
  mkdirSync(SHOTS, { recursive: true });
  await panel.screenshot({ path: path.join(SHOTS, "screens-shared-sections-dark.png") });
});

test("a React project (Ledgerly) shows no Shared sections group", async ({ page }) => {
  expect(((await (await fetch(new URL("/api/sections", repoUrl))).json()) as { sections: unknown[] }).sections).toEqual([]);
  await openScreens(page, repoUrl);
  await expect(page.getByTestId("screens-row").first()).toBeVisible();
  await expect(page.getByTestId("screens-sections")).toHaveCount(0);
});

/** Every file of the site, by path: what an edit wrote. */
function siteFiles(): Map<string, string> {
  const root = path.join(site, "juniper-tea");
  const out = new Map<string, string>();
  const walk = (d: string) => {
    for (const entry of readdirSync(d)) {
      if (entry === "node_modules" || entry === ".inspa" || entry === ".git") continue;
      const abs = path.join(d, entry);
      if (statSync(abs).isDirectory()) walk(abs);
      else out.set(path.relative(root, abs), readFileSync(abs, "utf8"));
    }
  };
  walk(root);
  return out;
}

function changedFiles(before: Map<string, string>, after: Map<string, string>): string[] {
  const keys = new Set([...before.keys(), ...after.keys()]);
  return [...keys].filter((k) => before.get(k) !== after.get(k)).sort();
}

/** A press inside the header of the frame `id`, until the selection is the section. */
async function selectHeader(page: Page, id: string): Promise<void> {
  await expect(page.frameLocator(`[data-frame="${id}"] iframe.ed-app`).locator(".site-header nav a").last()).toBeVisible({ timeout: 20_000 });
  await expect
    .poll(
      async () => {
        const a = await headerLinkRect(page, id);
        await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
        if ((await page.getByTestId("editor-hover").count()) === 0) return null;
        await page.mouse.down();
        await page.mouse.up();
        return page
          .getByTestId("editor-selbar-tag")
          .textContent({ timeout: 1000 })
          .catch(() => null);
      },
      { timeout: 30_000 },
    )
    .toBe("<site-header>");
}

test("edit once, everywhere: an inspector edit writes the partial once, both pages show it, one undo reverts it", async ({ page }) => {
  await openScreens(page, siteUrl);
  const panel = page.getByTestId("editor-panel");
  const pricing = panel.getByTestId("screens-row").filter({ hasText: "Pricing" });
  test.setTimeout(150_000);
  const id = (await pricing.getAttribute("data-frame-id"))!;
  const homeId = (await panel.getByTestId("screens-row").filter({ hasText: "Home" }).getAttribute("data-frame-id"))!;
  await pricing.click();
  await page.keyboard.press("ControlOrMeta+1");
  await selectHeader(page, id);
  const before = siteFiles();

  // AC3: a spacing token on the section, in the inspector.
  const head = page.getByTestId("editor-design-spacing-head");
  await expect(head).toBeVisible({ timeout: 15_000 });
  if ((await head.getAttribute("aria-expanded")) !== "true") await head.click();
  const padX = page.getByTestId("editor-field-pad-x").locator("input");
  await padX.focus();
  // The inspector's change is an edit job (POST /api/edit, NDJSON to `done`): the file is written early, then the
  // check pass renders it. Until `done` the daemon refuses ⌘Z as busy (409, "An edit is still running"), so the undo
  // below waits for the job's stream to end, not for the file (#1700: on a loaded runner ⌘Z came 90 ms before `done`).
  const edited = page.waitForResponse((r) => r.url().endsWith("/api/edit") && r.request().method() === "POST");
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("Enter");
  // The partial is the only file written, and the token is in it.
  await expect.poll(() => changedFiles(before, siteFiles()), { timeout: 30_000 }).toEqual(["components/site-header.html"]);
  expect(siteFiles().get("components/site-header.html")).toContain("var(--space-1)");
  // Both page frames show it: each page pulls the partial in, so the one write reaches every frame (Home is
  // brought on screen from Screens, so it is a live frame).
  await expect(page.frameLocator(`[data-frame="${id}"] iframe.ed-app`).locator(".site-header[data-inspa-edit]")).toHaveCount(1, { timeout: 20_000 });
  await page.keyboard.press("ControlOrMeta+1");
  await panel.locator(`[data-testid=screens-row][data-frame-id="${homeId}"]`).click();
  await page.keyboard.press("ControlOrMeta+1");
  await expect(page.frameLocator(`[data-frame="${homeId}"] iframe.ed-app`).locator(".site-header[data-inspa-edit]")).toHaveCount(1, { timeout: 30_000 });
  // One step, one undo: ⌘Z puts the partial back, and nothing else ever changed. The step exists once the edit job is
  // done (the daemon frees the project before it sends `done`); History then shows that one step.
  expect(await (await edited).finished()).toBeNull();
  await expect(page.getByTestId("editor-steps")).toHaveAttribute("aria-label", /^History, 1 step\b/, { timeout: 15_000 });
  await page.mouse.click(720, 700);
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(() => changedFiles(before, siteFiles()), { timeout: 30_000 }).toEqual([]);
});

test("a run with the section selected edits only the partial", async ({ page }) => {
  test.setTimeout(120_000);
  await openScreens(page, siteUrl);
  const panel = page.getByTestId("editor-panel");
  const pricing = panel.getByTestId("screens-row").filter({ hasText: "Pricing" });
  const id = (await pricing.getAttribute("data-frame-id"))!;
  await pricing.click();
  await page.keyboard.press("ControlOrMeta+1");
  await selectHeader(page, id);
  const before = siteFiles();
  await expect(page.getByTestId("composer-input")).toHaveAttribute("placeholder", "Describe a change to every page");
  await page.getByTestId("composer-input").fill("Make the header calmer");
  await page.keyboard.press("Enter");
  await expect.poll(() => changedFiles(before, siteFiles()), { timeout: 45_000 }).toEqual(["components/site-header.html"]);
});
