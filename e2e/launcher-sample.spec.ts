// ON-5 (#1393), part 2: Try it on a sample app. The launcher home has a row under Open a project that opens the sample
// through the shell's own open (set-up steps, then the editor):
//   - the row is drawn when the launcher names a sample, with light and dark screenshots for the polish pass;
//   - one click asks the launcher for the person's own copy and lands on the canvas with the sample's screen.
// The launcher's sample route (GET/POST /api/launcher/sample) is engine's #1640 and isn't on main yet, so the page's
// calls to it are answered here: GET names Ledgerly, POST answers a copy of examples/ledgerly made the way every e2e
// copy is (makeDemoCopy: its own git repo, node_modules resolving from the repo). Everything after the POST is the real
// launcher: set-up steps, the dev server, the editor. When #1640 lands, drop the `page.route` and open the real copy
// (and assert AC1's 10 s on it).
import { expect, test, type Page } from "@playwright/test";
import { expectInApp, makeDemoCopy, removeDir, seedWorkspace } from "./helpers.js";
import { startLauncher, type E2eLauncher } from "./launcher-helpers.js";

const SCREEN = "[data-frame] iframe";

let launcher: E2eLauncher;
let copy = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  copy = makeDemoCopy(".e2e-launcher-sample-");
  seedWorkspace(copy);
  launcher = await startLauncher();
});

test.afterAll(async () => {
  await launcher?.close();
  if (copy) await removeDir(copy);
});

/** Answers the page's calls to the sample route the way #1640 will, and counts the copies asked for. */
async function stubSample(page: Page): Promise<{ posts: () => number }> {
  let posts = 0;
  await page.route("**/api/launcher/sample", async (route) => {
    if (route.request().method() === "POST") {
      posts++;
      await route.fulfill({ json: { path: copy, name: "Ledgerly" } });
    } else await route.fulfill({ json: { sample: { name: "Ledgerly" } } });
  });
  return { posts: () => posts };
}

for (const scheme of ["light", "dark"] as const) {
  test(`the row sits under Open a project (${scheme})`, async ({ page }, info) => {
    await page.emulateMedia({ colorScheme: scheme });
    await stubSample(page);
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
  await stubSample(page);
  await page.goto(launcher.url);
  const row = page.getByTestId("launcher-sample");
  await expect(row.getByRole("button", { name: "Open Ledgerly" })).toBeVisible();
  await row.screenshot({ path: info.outputPath("launcher-sample-row-2x-reduced.png") });
  await context.close();
});

test("one click opens the sample from the launcher to the canvas", async ({ page }) => {
  test.setTimeout(180_000);
  const sample = await stubSample(page);
  await page.goto(launcher.url);
  const started = Date.now();
  const button = page.getByRole("button", { name: "Open Ledgerly" });
  await button.focus();
  await page.keyboard.press("Enter");
  await page.waitForURL((url) => !url.href.startsWith(launcher.url), { timeout: 120_000 });
  expect(sample.posts()).toBe(1);
  await expectInApp(
    page,
    () => expect(page.frameLocator(SCREEN).first().getByText("Ledgerly", { exact: true }).first()).toBeVisible({ timeout: 10_000 }),
    120_000,
    SCREEN,
  );
  test.info().annotations.push({ type: "launcher to canvas", description: `${Date.now() - started} ms (installed copy)` });
});
