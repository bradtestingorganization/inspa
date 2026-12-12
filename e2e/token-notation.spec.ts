// Playwright project `token-notation` (derived from this file, see e2e/projects.mjs): TK-5 (#1692, master doc ›
// PM-Specs-TK). A colour token edited in the editor is written back in the notation and precision the tokens file
// already uses. ledgerly's tokens.css gets an oklch accent, an out-of-sRGB oklch success colour and an hsl danger
// colour; the Library panel's token value field (the editor's token editor until TK-2 #1534 lands the inspector's
// Edit token) is given what a colour picker sends, hex or rgb():
//   1. A hex edit of the oklch token writes oklch with the same three decimals; only that line changes.
//   2. An rgb() edit of the hsl token writes hsl, same syntax.
//   3. The out-of-sRGB oklch token given its clamped hex (all an sRGB picker can show) stays byte-identical.
import type { ChildProcess } from "node:child_process";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

const WORKSPACE = {
  schemaVersion: 2,
  screens: [{ id: "s1", route: "/invoices", label: "Invoices", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 }],
  sections: [],
  flows: [],
};

const ACCENT = "oklch(0.546 0.245 262.881)";
const SUCCESS = "oklch(0.7 0.35 150)";
const DANGER = "hsl(4 77% 40%)";

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";
let seeded = "";

const tokensFile = () => join(app, "src/tokens.css");

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-token-notation-");
  const css = readFileSync(tokensFile(), "utf8");
  seeded = css
    .replace("--color-accent: #2b59ff;", `--color-accent: ${ACCENT};`)
    .replace("--color-success: #127a46;", `--color-success: ${SUCCESS};`)
    .replace("--color-danger: #b42318;", `--color-danger: ${DANGER};`);
  expect(seeded.split("\n").filter((l, i) => l !== css.split("\n")[i])).toHaveLength(3);
  writeFileSync(tokensFile(), seeded);
  execFileSync("git", ["commit", "-q", "-am", "oklch and hsl tokens", "--no-gpg-sign"], { cwd: app });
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

if (process.env.INSPA_POLISH_DIR) test.use({ video: "on" });

const panel = (page: Page) => page.getByTestId("editor-panel");

async function openTokens(page: Page) {
  await page.route("**/api/drafts/file", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ repoLinked: true }) }),
  );
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL("/", baseUrl).toString());
  await expect(page.getByTestId("editor")).toBeVisible({ timeout: 30_000 });
  await page.keyboard.press("ControlOrMeta+4");
  await expect(panel(page)).toHaveAttribute("data-panel", "library");
  await panel(page).getByTestId("library-tab-tokens").click();
  await expect(panel(page).getByTestId("library-tokens")).toBeVisible({ timeout: 15_000 });
}

/** Opens `name`'s detail, puts `value` in its value field (base mode) and keeps it; the server's answer. */
async function keep(page: Page, name: string, value: string): Promise<{ previous?: string; value?: string }> {
  const row = panel(page).locator(`[data-testid="library-token"][data-name="${name}"]`);
  await row.scrollIntoViewIfNeeded();
  if ((await row.getAttribute("aria-expanded")) !== "true") await row.click();
  const detail = panel(page).getByTestId("library-token-detail");
  await expect(detail).toBeVisible();
  const mode = detail.getByTestId("library-token-mode");
  if (await mode.count()) await mode.selectOption("base");
  await detail.getByTestId("library-token-value").fill(value);
  const answer = page.waitForResponse((r) => r.url().includes("/api/tokens/value") && r.request().method() === "POST");
  await detail.getByTestId("library-token-keep").click();
  const res = await answer;
  expect(res.ok(), await res.text()).toBe(true);
  return (await res.json()) as { previous?: string; value?: string };
}

/** The lines of tokens.css that differ from `before` (same line count). */
function changedSince(before: string): string[] {
  const after = readFileSync(tokensFile(), "utf8").split("\n");
  const was = before.split("\n");
  expect(after).toHaveLength(was.length);
  return after.filter((l, i) => l !== was[i]);
}

test("TK-5: picker edits keep oklch and hsl; an out-of-sRGB oklch no-op stays byte-identical", async ({ page }) => {
  test.setTimeout(120_000);
  await openTokens(page);

  // 1. A picker hex on the oklch accent: oklch, three decimals, only that line.
  await keep(page, "--color-accent", "#ff3366");
  await expect.poll(() => changedSince(seeded), { timeout: 15_000 }).toEqual(["  --color-accent: oklch(0.656 0.235 13.34);"]);
  const afterAccent = readFileSync(tokensFile(), "utf8");

  // 2. rgb() (what an eyedropper reads off a computed style) on the hsl danger colour: hsl, same syntax.
  await keep(page, "--color-danger", "rgb(255, 51, 102)");
  await expect.poll(() => changedSince(afterAccent), { timeout: 15_000 }).toEqual(["  --color-danger: hsl(345 100% 60%);"]);
  const afterDanger = readFileSync(tokensFile(), "utf8");

  // 3. The P3 green given its clamped sRGB hex: nothing changes on disk.
  // The server answers that the value is unchanged (so no History step) …
  expect(await keep(page, "--color-success", "#00d100")).toMatchObject({ previous: SUCCESS, value: SUCCESS });
  // … and the file is byte-for-byte what it was.
  expect(readFileSync(tokensFile(), "utf8")).toBe(afterDanger);
  expect(readFileSync(tokensFile(), "utf8")).toContain(`--color-success: ${SUCCESS};`);
});
