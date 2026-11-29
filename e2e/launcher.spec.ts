// The desktop launcher's page (#1465): `inspa desktop` serves it at `/` with no project chosen.
//   - the home shows one action, Open a folder, and its path field has focus: the whole flow is done from the keyboard
//   - a folder that is not a project says why in plain words and stays on the launcher, with the path still there
//   - opening a copy of examples/ledgerly lands on that project's editor (fake agent)
//   - the page follows the OS theme (Ink tokens, light and dark)
// The spec starts the launcher (launcher-helpers.ts: its own config dir and git config) and stops it, with every project it opened, at the end.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { APP_FRAME, isWindows, makeDemoCopy, removeDir } from "./helpers.js";
import { startLauncher, type E2eLauncher } from "./launcher-helpers.js";

let launcher: E2eLauncher | undefined;
let url = "";
let project = "";
let notAProject = "";

test.beforeAll(async () => {
  project = makeDemoCopy(".e2e-launcher-") // a dot name: not matched by the `examples/*` npm workspace glob;
  notAProject = mkdtempSync(join(tmpdir(), "inspa-launcher-notes-"));
  launcher = await startLauncher();
  url = launcher.url;
});

test.afterAll(async () => {
  await launcher?.close();
  if (project) await removeDir(project);
  if (notAProject) await removeDir(notAProject);
});

test("the launcher home opens a folder from the keyboard, and says why a folder is not a project", async ({ page }) => {
  test.setTimeout(180_000);
  await page.goto(url);
  await expect(page).toHaveTitle("Inspa");
  await expect(page.getByTestId("launcher-open")).toBeVisible();
  await expect(page.getByRole("button", { name: "Open a folder" })).toBeVisible();

  // Light and dark come from the tokens: the ground changes with the OS theme.
  const ground = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  await page.emulateMedia({ colorScheme: "light" });
  const light = await ground();
  await page.emulateMedia({ colorScheme: "dark" });
  expect(await ground()).not.toBe(light);
  await page.emulateMedia({ colorScheme: "light" });

  // Keyboard only from here: the field has focus on load, Enter submits.
  const field = page.getByLabel("Folder path");
  await expect(field).toBeFocused();
  await page.keyboard.type(notAProject);
  await page.keyboard.press("Enter");
  const error = page.getByRole("alert");
  await expect(error).toContainText("doesn't look like an app Inspa can open");
  await expect(error).toContainText(notAProject);
  expect(new URL(page.url()).origin).toBe(new URL(url).origin);
  await expect(field).toHaveValue(notAProject);
  await expect(field).toBeFocused();

  // Tab reaches the button, and back; then a real project.
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Open a folder" })).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press(isWindows || process.platform === "linux" ? "Control+A" : "Meta+A");
  await page.keyboard.type(project);
  await page.keyboard.press("Enter");
  // The set-up view: "Opening <folder>", or the heading of a set-up step the project needs (steps/ adds them).
  await expect(page.getByTestId("launcher-setup").getByRole("heading").first()).toBeVisible();

  // The project's own server answers on another port. If the open fails instead, fail now with the launcher's own words.
  // ("commit": the editor holds the app in a frame, so its own `load` is not what this waits for.)
  const alert = page.getByRole("alert");
  await Promise.race([
    page.waitForURL((to) => to.origin !== new URL(url).origin, { timeout: 150_000, waitUntil: "commit" }),
    alert.waitFor({ timeout: 150_000 }).then(
      async () => Promise.reject(new Error(`The launcher could not open ${project}: ${await alert.textContent()}`)),
      () => new Promise<never>(() => {}), // no alert: the navigation decides
    ),
  ]);
  await expect(page.locator(`[data-testid="canvas-home"], ${APP_FRAME}`).first()).toBeVisible({ timeout: 60_000 });
  const health = (await (await fetch(new URL("/api/launcher/health", url))).json()) as { projects: Array<{ editorUrl: string }> };
  expect(health.projects.map((p) => new URL(p.editorUrl).origin)).toContain(new URL(page.url()).origin);
});

// #249: the theme a viewer pinned in Settings > Appearance (the per-browser `inspa:chrome-theme` key) holds on the
// launcher too, from its first frame: launcher.html loads public/appearance-boot.js in its <head>, under its CSP.
test("a pinned Dark theme paints the launcher dark from the first frame, on a light OS", async ({ page }) => {
  const DARK_PAPER = "rgb(33, 31, 28)";
  await page.emulateMedia({ colorScheme: "light" });
  await page.addInitScript(() => {
    localStorage.setItem("inspa:chrome-theme", "dark");
    const w = window as unknown as { __bgFrames: string[] };
    w.__bgFrames = [];
    let n = 0;
    const sample = () => {
      if (document.body) w.__bgFrames.push(getComputedStyle(document.body).backgroundColor);
      if (++n < 30) requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  });
  const blocked: string[] = [];
  page.on("console", (m) => m.text().includes("Content Security Policy") && blocked.push(m.text()));
  await page.goto(url);
  await expect(page.getByTestId("launcher-open")).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  const frames = await page.evaluate(() => (window as unknown as { __bgFrames: string[] }).__bgFrames);
  expect(frames.length).toBeGreaterThan(0);
  expect(new Set(frames), "every frame is the dark --paper").toEqual(new Set([DARK_PAPER]));
  expect(blocked, "the CSP blocks nothing").toEqual([]);
});
