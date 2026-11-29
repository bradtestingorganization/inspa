// Playwright project `html-export` with `--project html-export`, else part of the shared `e2e` project (see
// e2e/projects.mjs): Export → Zip of an HTML/CSS project
// (#301, P2-5): a project made from templates/html-css is exported, the zip is unzipped, and every page opens from
// file:// with no failed request, its styles applied, every partial in place and no include runtime left; the zip
// holds nothing from .inspa/, inspa/, handoffs/ or components/. Starts no inspa and no server; exports with the built
// `packages/core/dist/html-export/export-cli.js` (the route and `inspa export --zip` are engine's to wire) and reads
// the zip with the system `unzip`.
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { expect, test } from "@playwright/test";

const ROOT = path.join(import.meta.dirname, "..");
const TEMPLATE = path.join(ROOT, "templates", "html-css");
const EXPORT_CLI = path.join(ROOT, "packages", "core", "dist", "html-export", "export-cli.js");
const hasUnzip = spawnSync("unzip", ["-v"], { stdio: "ignore" }).status === 0;

test.skip(!hasUnzip, "needs the system unzip");

let tmp = "";
let site = "";
let zipFile = "";

test.beforeAll(() => {
  tmp = mkdtempSync(path.join(tmpdir(), "inspa-e2e-html-export-"));
  const project = path.join(tmp, "juniper-tea");
  cpSync(TEMPLATE, project, { recursive: true });
  const fill = (d: string) => {
    for (const entry of readdirSync(d)) {
      const abs = path.join(d, entry);
      if (statSync(abs).isDirectory()) fill(abs);
      else writeFileSync(abs, readFileSync(abs, "utf8").split("__PROJECT_NAME__").join("Juniper Tea"));
    }
  };
  fill(project);
  // What a project inspa has worked on also holds, none of which may ship.
  for (const [rel, text] of [
    [".inspa/workspace.json", "{}"],
    ["inspa/canvas.json", "{}"],
    ["handoffs/2026-11-29-hero/HANDOFF.md", "# Hero"],
    ["inspa-handoff.json", "{}"],
  ] as const) {
    mkdirSync(path.dirname(path.join(project, rel)), { recursive: true });
    writeFileSync(path.join(project, rel), text);
  }
  zipFile = path.join(tmp, "juniper-tea.zip");
  const out = execFileSync(process.execPath, [EXPORT_CLI, project, zipFile]).toString();
  expect(out).not.toContain("warning:");
  site = path.join(tmp, "site");
  execFileSync("unzip", ["-q", zipFile, "-d", site]);
});

/** The entry names `unzip -Z1` lists, in the zip's order. */
const zipNames = (file: string) => execFileSync("unzip", ["-Z1", file]).toString().trim().split("\n");

test.afterAll(() => {
  if (tmp) rmSync(tmp, { recursive: true, force: true });
});

test("the zip holds the site and nothing of inspa's", () => {
  const names = zipNames(zipFile);
  expect(execFileSync("unzip", ["-tq", zipFile]).toString()).toMatch(/No errors detected/);
  expect(names).toEqual(["index.html", "pricing.html", "styles/base.css", "styles/components.css", "styles/tokens.css"]);
  for (const n of names) expect(n).not.toMatch(/^(\.inspa|inspa|handoffs|components)\/|inspa-handoff\.json/);
  // A second export of the same tree is the same bytes.
  const again = path.join(tmp, "again.zip");
  execFileSync(process.execPath, [EXPORT_CLI, path.join(tmp, "juniper-tea"), again]);
  expect(readFileSync(again).equals(readFileSync(zipFile))).toBe(true);
});

for (const page of ["index.html", "pricing.html"]) {
  test(`${page} opens from file:// with its styles and partials`, async ({ page: tab }) => {
    const failed: string[] = [];
    const errors: string[] = [];
    tab.on("requestfailed", (r) => failed.push(r.url()));
    tab.on("pageerror", (e) => errors.push(e.message));
    tab.on("console", (m) => {
      if (m.type() === "error") errors.push(m.text());
    });
    await tab.goto(pathToFileURL(path.join(site, page)).href);
    await expect(tab.locator(".site-header .brand")).toHaveText("Juniper Tea");
    await expect(tab.locator(".site-footer")).toBeVisible();
    expect(await tab.locator("html-include").count()).toBe(0);
    expect(await tab.locator("script").count()).toBe(0);
    // Styles applied: the body takes its font and background from tokens.css through base.css.
    const body = await tab.evaluate(() => {
      const s = getComputedStyle(document.body);
      const tokens = getComputedStyle(document.documentElement);
      return { margin: s.margin, bg: s.backgroundColor, subtle: tokens.getPropertyValue("--color-subtle").trim(), sheets: document.styleSheets.length };
    });
    expect(body.sheets).toBe(3);
    expect(body.margin).toBe("0px");
    expect(body.subtle).not.toBe("");
    expect(body.bg).not.toBe("rgba(0, 0, 0, 0)");
    expect(await tab.locator(".feature-card").count()).toBeGreaterThanOrEqual(2);
    expect(failed).toEqual([]);
    expect(errors).toEqual([]);
  });
}

test("links between pages work from file://", async ({ page }) => {
  await page.goto(pathToFileURL(path.join(site, "index.html")).href);
  await page.locator(".site-header nav a", { hasText: "Pricing" }).click();
  await expect(page).toHaveURL(/\/pricing\.html$/);
  await expect(page.locator("h1")).toHaveText("Pricing");
});
