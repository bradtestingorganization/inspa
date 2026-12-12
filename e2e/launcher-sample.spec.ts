// ON-5 (#1393, #1640): Try it on a sample app. The launcher home has a row under Open a project that opens the sample
// through the shell's own open (set-up steps, then the editor):
//   - the row is drawn when the launcher names a sample, with light and dark screenshots for the polish pass;
//   - one click asks the launcher for the person's own copy and lands on the canvas with the sample's screen.
// The launcher's sample route (GET/POST /api/launcher/sample, #1640) is the real one: GET finds examples/ledgerly in
// this repo, POST copies it into the launcher's projects folder (INSPA_PROJECTS_DIR). That folder is under examples/,
// like every e2e demo copy, so the copy's packages resolve from the repo and the install step has nothing to do. The
// page's POST goes through to the route; the test only gives the copy it answers a saved one-screen canvas
// (seedWorkspace) before the page opens it, as every spec about something other than the first run does.
import { mkdtempSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { expectInApp, product, removeDir, seedWorkspace } from "./helpers.js";
import { startLauncher, type E2eLauncher } from "./launcher-helpers.js";

const SCREEN = "[data-frame] iframe";

let launcher: E2eLauncher;
let projects = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  projects = mkdtempSync(join(product, "examples", ".e2e-launcher-sample-"));
  launcher = await startLauncher({ env: { INSPA_PROJECTS_DIR: projects, INSPA_DESKTOP_SAMPLE: undefined } });
});

test.afterAll(async () => {
  await launcher?.close();
  if (projects) await removeDir(projects);
});

/** Lets the page's POST through to the real route, seeds the copy it answers, and counts the copies asked for. */
async function seedSample(page: Page): Promise<{ posts: () => number; path: () => string }> {
  let posts = 0;
  let made = "";
  await page.route("**/api/launcher/sample", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    posts++;
    const response = await route.fetch();
    const body = (await response.json()) as { path?: string };
    if (body.path) {
      made = body.path;
      seedWorkspace(body.path);
    }
    await route.fulfill({ response });
  });
  return { posts: () => posts, path: () => made };
}

for (const scheme of ["light", "dark"] as const) {
  test(`the row sits under Open a project (${scheme})`, async ({ page }, info) => {
    await page.emulateMedia({ colorScheme: scheme });
    await page.goto(launcher.url);
    const row = page.getByTestId("launcher-sample");
    await expect(row).toBeVisible();
    await expect(row.getByText("Try it on a sample app")).toBeVisible();
    await expect(row.getByRole("button", { name: "Open Ledgerly" })).toBeEnabled();
    // Under Open a project, above the rest of the home.
    const open = await page.getByTestId("launcher-open").boundingBox();
    const box = await row.boundingBox();
    expect(box!.y).toBeGreaterThan(open!.y + open!.height - 1);
    await page.screenshot({ path: info.outputPath(`launcher-sample-${scheme}.png`), fullPage: true });
    await row.getByRole("button", { name: "Open Ledgerly" }).hover();
    await row.screenshot({ path: info.outputPath(`launcher-sample-row-${scheme}-hover.png`) });
    // Reached from the keyboard: Tab from Open a folder lands on it, with the focus ring.
    await page.getByRole("button", { name: "Open a folder" }).focus();
    await page.keyboard.press("Tab");
    await expect(row.getByRole("button", { name: "Open Ledgerly" })).toBeFocused();
    await row.screenshot({ path: info.outputPath(`launcher-sample-row-${scheme}-focus.png`) });
  });
}

test("the row at 2x, with reduced motion", async ({ browser }, info) => {
  const context = await browser.newContext({ deviceScaleFactor: 2, reducedMotion: "reduce", viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  await page.goto(launcher.url);
  const row = page.getByTestId("launcher-sample");
  await expect(row.getByRole("button", { name: "Open Ledgerly" })).toBeVisible();
  await row.screenshot({ path: info.outputPath("launcher-sample-row-2x-reduced.png") });
  await context.close();
});

test("one click opens the sample from the launcher to the canvas", async ({ page }) => {
  test.setTimeout(180_000);
  const sample = await seedSample(page);
  await page.goto(launcher.url);
  const started = Date.now();
  const button = page.getByRole("button", { name: "Open Ledgerly" });
  await button.focus();
  await page.keyboard.press("Enter");
  await page.waitForURL((url) => !url.href.startsWith(launcher.url), { timeout: 120_000 });
  expect(sample.posts()).toBe(1);
  // The person's own copy, in the projects folder: the only folder there.
  expect(sample.path()).toBe(join(projects, "ledgerly"));
  expect(readdirSync(projects)).toEqual(["ledgerly"]);
  await expectInApp(
    page,
    () => expect(page.frameLocator(SCREEN).first().getByText("Ledgerly", { exact: true }).first()).toBeVisible({ timeout: 10_000 }),
    120_000,
    SCREEN,
  );
  test.info().annotations.push({ type: "launcher to canvas", description: `${Date.now() - started} ms (copy made by the route)` });
});
