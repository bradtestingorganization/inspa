// Recent projects on the launcher's home (#1483), against the real launcher (`inspa desktop`) and two copies of examples/ledgerly:
//   - opening a project puts it on the list; after the launcher is quit and started again both are there, newest first
//   - one click on a row opens that project's editor again
//   - a project whose folder was deleted is still listed, marked "Folder not found", and goes only with Remove from list
//   - the store (recents.json in the config dir) is readable by the user only and holds no more than the five fields
// The launcher gets its own config dir, so the list of whoever runs the spec is never touched.
import { existsSync, readFileSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { APP_FRAME, isWindows, makeDemoCopy, removeDir } from "./helpers.js";
import { startLauncher, type E2eLauncher } from "./launcher-helpers.js";

let launcher: E2eLauncher | undefined;
let first = "";
let second = "";

/** Start the launcher, or start it again on the same config dir (quit and reopen the app). */
async function startAgain(): Promise<string> {
  if (!launcher) launcher = await startLauncher();
  else await launcher.start();
  return launcher.url;
}

/** Quit the launcher and every project it opened. Its config dir stays. */
async function stopLauncher(): Promise<void> {
  await launcher?.stop();
}

/** Wait until the page is on a project's editor (another origin than the launcher's), or fail with the launcher's own words. */
async function reachEditor(page: Page, launcherUrl: string): Promise<void> {
  const alert = page.getByRole("alert");
  await Promise.race([
    page.waitForURL((to) => to.origin !== new URL(launcherUrl).origin, { timeout: 150_000, waitUntil: "commit" }),
    alert.waitFor({ timeout: 150_000 }).then(
      async () => Promise.reject(new Error(`The launcher could not open the project: ${await alert.textContent()}`)),
      () => new Promise<never>(() => {}), // no alert: the navigation decides
    ),
  ]);
  await expect(page.locator(`[data-testid="canvas-home"], ${APP_FRAME}`).first()).toBeVisible({ timeout: 60_000 });
}

const rows = (page: Page) => page.getByTestId("launcher-recent");

test.beforeAll(() => {
  first = makeDemoCopy(".e2e-recents-a-"); // dot names: not matched by the `examples/*` npm workspace glob
  second = makeDemoCopy(".e2e-recents-b-");
});

test.afterAll(async () => {
  await launcher?.close();
  for (const dir of [first, second]) if (dir) await removeDir(dir);
});

test("recent projects survive a restart, reopen in one click, and a deleted folder is marked, not dropped", async ({ page }) => {
  test.setTimeout(600_000);
  let url = await startAgain();

  // Nothing opened yet: no list.
  await page.goto(url);
  await expect(page.getByTestId("launcher-open")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Recent projects" })).toHaveCount(0);

  // Open the two projects, one after the other.
  for (const project of [first, second]) {
    await page.goto(url);
    await page.getByLabel("Folder path").fill(project);
    await page.keyboard.press("Enter");
    await reachEditor(page, url);
  }

  // Quit the launcher and start it again: both are listed, the one opened last on top.
  await stopLauncher();
  url = await startAgain();
  await page.goto(url);
  await expect(page.getByRole("heading", { name: "Recent projects" })).toBeVisible();
  await expect(rows(page)).toHaveCount(2);
  await expect(rows(page).nth(0)).toContainText(basename(second));
  await expect(rows(page).nth(1)).toContainText(basename(first));
  await expect(rows(page).nth(0)).toContainText(/just now|minutes? ago/);

  // The store: user-only, and only the five fields.
  const file = join(launcher!.configDir, "recents.json");
  if (!isWindows) expect(statSync(file).mode & 0o777).toBe(0o600);
  const stored = JSON.parse(readFileSync(file, "utf8")) as { projects: Array<Record<string, unknown>> };
  expect(stored.projects).toHaveLength(2);
  for (const entry of stored.projects) expect(Object.keys(entry).filter((k) => !["path", "name", "repo", "lastOpened", "framework"].includes(k))).toEqual([]);

  // One click reopens the older one, and that moves it to the top.
  await rows(page).nth(1).getByRole("button", { name: new RegExp(`^${basename(first).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`) }).click();
  await reachEditor(page, url);
  await page.goto(url);
  await expect(rows(page).nth(0)).toContainText(basename(first));

  // Delete the other project's folder (with the launcher quit, so nothing of it is running): it stays, marked.
  await stopLauncher();
  await removeDir(second);
  url = await startAgain();
  await page.goto(url);
  await expect(rows(page)).toHaveCount(2);
  const gone = rows(page).nth(1);
  await expect(gone).toContainText(basename(second));
  await expect(gone).toContainText("Folder not found");
  await expect(gone).toHaveAttribute("data-missing", "true");
  await expect(gone.getByRole("button", { name: /^Locate / })).toBeVisible();
  await page.reload();
  await expect(rows(page)).toHaveCount(2); // looking at it again does not drop it

  // Remove from list forgets the missing one and nothing else; the other project's files are untouched.
  await gone.getByRole("button", { name: /^Remove .* from list$/ }).click();
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page).nth(0)).toContainText(basename(first));
  await rows(page).nth(0).getByRole("button", { name: /^Remove .* from list$/ }).click();
  await expect(page.getByRole("heading", { name: "Recent projects" })).toHaveCount(0);
  expect(existsSync(join(first, "package.json"))).toBe(true);
  await page.reload();
  await expect(page.getByTestId("launcher-open")).toBeVisible();
  await expect(rows(page)).toHaveCount(0);
});
