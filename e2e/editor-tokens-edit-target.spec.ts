// Playwright project `editor-tokens-edit-target` (derived from this file, see e2e/projects.mjs): the Design system sheet
// says where a token edit lands before the edit (TK-2 line 7, #1534; master doc › PM-Specs-TK, TK-4 #1693), on #1529's
// tokens-json fixture (src/tokens.css is built from tokens/tokens.json), with the fake agent:
// - a token built from the JSON source says "Edits go to tokens/tokens.json. src/tokens.css is generated from it.";
// - Keep on a dark edit writes the source (and the built line), and the sheet shows the write's notice;
// - a token only the built file declares, with no source, shows the engine's reason; its fields, picker and alias row
//   are disabled, and nothing is written;
// - polish shots of the sheet in light and dark at 1280 and 1024.
import type { ChildProcess } from "node:child_process";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { killTree, makeDemoCopy, product, removeDir, seedWorkspace, startInspa } from "./helpers";

const WORKSPACE = {
  schemaVersion: 2,
  screens: [{ id: "s2", route: "/settings", label: "Settings", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 }],
  sections: [],
  flows: [],
};
const NEW = "#5c7cfa";

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-tokens-edit-target-", join(product, "e2e", "fixtures", "tokens-json"));
  seedWorkspace(app, WORKSPACE);
  const started = await startInspa(app);
  inspa = started.child;
  baseUrl = started.url;
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
});

const git = (...args: string[]) => execFileSync("git", args, { cwd: app, stdio: "pipe" }).toString();

async function openSheet(page: Page, width = 1440, scheme: "light" | "dark" = "light") {
  await page.setViewportSize({ width, height: 900 });
  await page.emulateMedia({ colorScheme: scheme });
  await page.addInitScript(() => {
    try {
      localStorage.setItem("inspa.editor.welcomed", "1");
    } catch {
      // Storage blocked: the toast just shows.
    }
  });
  await page.goto(baseUrl);
  await expect(page.getByTestId("editor-frame")).toHaveCount(1, { timeout: 30_000 });
  await page.getByTestId("editor-mark").click();
  await page.getByTestId("editor-menu-system").click();
  const sheet = page.getByTestId("system-sheet");
  await expect(sheet).toBeVisible();
  return sheet;
}

async function pick(page: Page, name: string) {
  const sheet = page.getByTestId("system-sheet");
  await sheet.getByLabel("Find a token").fill(name);
  await sheet.getByTestId("system-token").first().click();
  const detail = sheet.getByTestId("system-token-detail");
  await expect(detail.locator(".ed-sys-title")).toHaveText(name, { timeout: 20_000 });
  return detail;
}

test("a token built from tokens.json says where its edit goes, and Keep writes there and says the built file is generated", async ({ page }, info) => {
  test.setTimeout(180_000);
  await openSheet(page);
  const detail = await pick(page, "--color-brand-500");
  await expect(detail.getByTestId("system-token-where")).toHaveText("Edits go to tokens/tokens.json. src/tokens.css is generated from it.");
  await expect(detail.getByTestId("system-token-refused")).toHaveCount(0);
  await page.screenshot({ path: info.outputPath("edit-target-generated.png") });

  await detail.getByLabel("--color-brand-500 Dark", { exact: true }).fill(NEW);
  await detail.getByTestId("system-token-keep").click();
  await expect
    .poll(() => git("diff", "--numstat").trim().split("\n").sort(), { timeout: 20_000 })
    .toEqual(["1\t1\tsrc/tokens.css", "1\t1\ttokens/tokens.json"]);
  await expect(detail.getByTestId("system-token-notice")).toHaveText(
    "Saved to tokens/tokens.json. src/tokens.css is generated; run your token build to regenerate it.",
    { timeout: 20_000 },
  );
  await page.screenshot({ path: info.outputPath("edit-target-notice.png") });
  git("checkout", "--", ".");
});

test("a token only the built file declares is refused before the edit, with the reason naming the file", async ({ page }, info) => {
  test.setTimeout(240_000);
  // Hand-added to the build output, with no source: the engine refuses it (TK-4).
  const css = join(app, "src", "tokens.css");
  writeFileSync(css, readFileSync(css, "utf8").replace("  --radius-card: 0.75rem;\n", "  --radius-card: 0.75rem;\n  --shadow-card: none;\n"));
  git("commit", "-qam", "built-only token");

  await openSheet(page);
  const detail = await pick(page, "--shadow-card");
  await expect(detail.getByTestId("system-token-refused")).toContainText("src/tokens.css is generated");
  await expect(detail.getByTestId("system-token-refused")).toContainText("--shadow-card");
  await expect(detail.getByLabel("--shadow-card Value", { exact: true })).toBeDisabled();
  await expect(detail.getByTestId("system-token-alias")).toBeDisabled();
  await expect(detail.getByTestId("system-token-keep")).toBeDisabled();
  expect(git("status", "--porcelain")).toBe("");
  await page.screenshot({ path: info.outputPath("edit-target-refused.png") });

  // Polish: the generated and refused states, light and dark, at 1280 and 1024.
  for (const scheme of ["light", "dark"] as const) {
    for (const width of [1280, 1024]) {
      await openSheet(page, width, scheme);
      for (const name of ["--color-brand-500", "--shadow-card"]) {
        const d = await pick(page, name);
        await expect(d.getByTestId(name === "--shadow-card" ? "system-token-refused" : "system-token-where")).toBeVisible();
        await page.screenshot({ path: info.outputPath(`edit-target-${name.slice(2)}-${scheme}-${width}.png`) });
      }
    }
  }
});
