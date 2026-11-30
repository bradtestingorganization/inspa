// Playwright project `editor-export-menu` (derived from this file, see e2e/projects.mjs): Export ▾ in editor 2 on an
// HTML/CSS project (#315's share of #566; master doc › C07-HtmlCss: "Export ▾" beside Share; Decisions › "HTML/CSS
// projects": clean exports to a zip, Shopify sections and Webflow, shared sections as web components, no CMS; P2-5).
// A project made from templates/html-css, with the real inspa and the FakeAgent; examples/ledgerly for the repo case.
//   1. HTML/CSS project: Export ▾ sits in the people island before Share and lists exactly the targets
//      GET /api/static/export serves, in C07's order, then the no-CMS note and no Cloud line (no Cloud yet).
//   2. Each served target downloads <project>-<suffix>.zip from the real server (a zip: it starts with PK) and toasts
//      "Saved …"; Escape closes the menu and gives focus back to the button.
//   3. A repo project (examples/ledgerly) has no Export button.
//   4. Polish: light and dark, 1x and 2x, reduced motion, a video, no long task over 50 ms, rows at least 24 px.
// Screenshots go to test-results/editor-export-menu-shots and the video to editor-export-menu-video.
import type { ChildProcess } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path, { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

const ROOT = path.join(import.meta.dirname, "..");
const TEMPLATE = path.join(ROOT, "templates", "html-css");

let site = "";
let siteDir = "";
let repo = "";
let siteInspa: ChildProcess | undefined;
let repoInspa: ChildProcess | undefined;
let siteUrl = "";
let repoUrl = "";
let targets: string[] = [];

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  test.setTimeout(180_000);
  site = mkdtempSync(path.join(tmpdir(), "inspa-e2e-export-menu-"));
  siteDir = path.join(site, "juniper-tea");
  cpSync(TEMPLATE, siteDir, { recursive: true });
  const fill = (d: string) => {
    for (const entry of readdirSync(d)) {
      const abs = path.join(d, entry);
      if (statSync(abs).isDirectory()) fill(abs);
      else writeFileSync(abs, readFileSync(abs, "utf8").split("__PROJECT_NAME__").join("Juniper Tea"));
    }
  };
  fill(siteDir);
  const started = await startInspa(siteDir);
  siteInspa = started.child;
  siteUrl = started.url;
  const info = (await (await fetch(new URL("/api/static/export", siteUrl))).json()) as { static: boolean; targets: string[] };
  expect(info.static, "the template is an HTML/CSS project").toBe(true);
  targets = info.targets;
  repo = makeDemoCopy(".e2e-editor-export-menu-");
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

async function open(page: Page, url: string): Promise<void> {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL("/", url).toString());
  await expect(page.getByTestId("people-island")).toBeVisible({
    timeout: 30_000,
  });
  await expect(page.getByTestId("editor-share")).toBeVisible();
}

const ORDER = ["zip", "shopify", "webflow", "web-components"];
const LABEL: Record<string, string> = {
  zip: "Zip",
  shopify: "Shopify sections",
  webflow: "Webflow",
  "web-components": "Web components",
};
const SUFFIX: Record<string, string> = {
  zip: "site",
  shopify: "shopify",
  webflow: "webflow",
  "web-components": "web-components",
};

test("1. an HTML/CSS project's Export ▾ lists exactly the served targets, then the no-CMS note", async ({ page }) => {
  test.setTimeout(90_000);
  await open(page, siteUrl);
  const button = page.getByTestId("editor-export");
  await expect(button).toHaveText("Export ▾", { timeout: 15_000 });
  // C07: Export ▾ sits before Share in the people island.
  const order = await page
    .getByTestId("people-island")
    .locator("button")
    .evaluateAll((els) => els.map((e) => e.getAttribute("data-testid")));
  expect(order.indexOf("editor-export")).toBeLessThan(order.indexOf("editor-share"));
  await button.click();
  const pop = page.getByTestId("editor-export-pop");
  await expect(pop).toBeVisible();
  const items = pop.getByRole("menuitem");
  const expected = ORDER.filter((t) => targets.includes(t));
  expect(expected.length).toBeGreaterThan(0);
  await expect(items).toHaveText(expected.map((t) => LABEL[t]!));
  await expect(page.getByTestId("editor-export-note")).toHaveText("No CMS: inspa isn't a site builder.");
  await expect(pop).not.toContainText("Cloud");
});

test("2. each served target saves <project>-<suffix>.zip from the real server, and Escape gives focus back", async ({ page }) => {
  test.setTimeout(120_000);
  await open(page, siteUrl);
  const button = page.getByTestId("editor-export");
  await expect(button).toBeVisible({ timeout: 15_000 });
  for (const t of ORDER.filter((x) => targets.includes(x))) {
    await button.click();
    const download = page.waitForEvent("download", { timeout: 60_000 });
    await page.getByTestId(`editor-export-${t}`).click();
    const file = await download;
    expect(file.suggestedFilename()).toMatch(new RegExp(`-${SUFFIX[t]}\\.zip$`));
    const saved = await file.path();
    expect(readFileSync(saved!).subarray(0, 2).toString()).toBe("PK");
    await expect(page.getByText(`Saved ${file.suggestedFilename()}`)).toBeVisible();
    await expect(page.getByTestId("editor-export-pop")).toHaveCount(0);
  }
  await button.click();
  await expect(page.getByTestId("editor-export-pop")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("editor-export-pop")).toHaveCount(0);
  await expect(button).toBeFocused();
});

test("3. a repo project has no Export button", async ({ page }) => {
  test.setTimeout(90_000);
  await open(page, repoUrl);
  await expect(page.getByTestId("editor-handoff")).toBeVisible();
  // Give the menu's GET time to answer before saying it isn't there.
  await page
    .waitForResponse((r) => r.url().includes("/api/static/export"), {
      timeout: 15_000,
    })
    .catch(() => undefined);
  await page.waitForTimeout(500);
  await expect(page.getByTestId("editor-export")).toHaveCount(0);
});

test("4. polish: Export ▾ in light and dark, at 1x and 2x, with reduced motion and no long tasks", async ({ browser }) => {
  test.setTimeout(150_000);
  const out = join("test-results", "editor-export-menu-shots");
  const runs = [
    {
      name: "light-1x",
      theme: "light",
      scale: 1,
      motion: "no-preference",
      video: true,
    },
    {
      name: "dark-2x",
      theme: "dark",
      scale: 2,
      motion: "no-preference",
      video: false,
    },
    {
      name: "light-reduced",
      theme: "light",
      scale: 1,
      motion: "reduce",
      video: false,
    },
  ] as const;
  for (const r of runs) {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      deviceScaleFactor: r.scale,
      reducedMotion: r.motion,
      ...(r.video
        ? {
            recordVideo: {
              dir: join("test-results", "editor-export-menu-video"),
              size: { width: 1440, height: 900 },
            },
          }
        : {}),
    });
    const page = await context.newPage();
    await open(page, siteUrl);
    await expect(page.getByTestId("editor-export")).toBeVisible({
      timeout: 15_000,
    });
    await page.evaluate((t) => document.documentElement.setAttribute("data-theme", t), r.theme);
    await page.evaluate(() => {
      const w = window as unknown as { __long: number[] };
      w.__long = [];
      new PerformanceObserver((l) => l.getEntries().forEach((e) => w.__long.push(e.duration))).observe({ type: "longtask", buffered: false });
    });
    await page.waitForTimeout(1500);
    await page.screenshot({ path: join(out, `before-${r.name}.png`) });
    const long: number[] = [];
    const measure = async (act: () => Promise<void>) => {
      await page.evaluate(() => {
        (window as unknown as { __long: number[] }).__long = [];
      });
      await act();
      await page.waitForTimeout(300);
      long.push(...(await page.evaluate(() => (window as unknown as { __long: number[] }).__long)));
    };
    await measure(async () => {
      await page.getByTestId("editor-export").hover();
      await page.getByTestId("editor-export").click();
      await expect(page.getByTestId("editor-export-pop")).toBeVisible();
    });
    await page.screenshot({ path: join(out, `menu-${r.name}.png`) });
    const first = ORDER.find((t) => targets.includes(t))!;
    await page.getByTestId(`editor-export-${first}`).hover();
    await page.screenshot({ path: join(out, `hover-${r.name}.png`) });
    for (const t of ORDER.filter((x) => targets.includes(x))) {
      const box = await page.getByTestId(`editor-export-${t}`).boundingBox();
      expect(box?.height ?? 0, t).toBeGreaterThanOrEqual(24);
    }
    test.info().annotations.push({
      type: "long tasks",
      description: `${r.name}: ${JSON.stringify(long.map(Math.round))}`,
    });
    if (!process.env.INSPA_E2E_SKIP_PERF)
      expect(
        long.filter((d) => d > 50),
        `long tasks opening Export (${r.name})`,
      ).toEqual([]);
    await context.close();
  }
});
