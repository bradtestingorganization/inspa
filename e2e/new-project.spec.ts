// A new project, from Home to its first page: it opens on an empty canvas with the chat ready, and nothing is made until
// the person makes it. A ready-made page becomes `/`, in the project itself (no design is made for it); undo empties the canvas again and redo brings the
// page back; a page asked for in the chat gets its route too. The project is still empty when it is opened later.
// No network: a fake `npm install` links the packages this repo has; anything else goes to the real npm.
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { isWindows, product, removeDir } from "./helpers.js";
import { currentStep, startLauncher, type E2eLauncher } from "./launcher-helpers.js";

const REAL_NPM = join(process.execPath, "..", "npm");
const FAKE_NPM = `#!${process.execPath}
const fs = require("node:fs"), path = require("node:path"), args = process.argv.slice(2);
if (args[0] !== "install" && args[0] !== "ci") {
  const r = require("node:child_process").spawn(process.execPath, [fs.realpathSync(${JSON.stringify(REAL_NPM)}), ...args], { stdio: "inherit" });
  for (const s of ["SIGTERM", "SIGINT"]) process.on(s, () => r.kill(s));
  r.on("exit", (code) => process.exit(code ?? 1));
} else if (fs.existsSync(path.join(__dirname, "offline"))) {
  console.log("npm error code ENOTFOUND\\nnpm error network request to https://registry.npmjs.org/react failed, reason: getaddrinfo ENOTFOUND registry.npmjs.org");
  process.exit(1);
} else {
  const from = ${JSON.stringify(join(product, "node_modules"))};
  fs.mkdirSync("node_modules", { recursive: true });
  for (const d of fs.readdirSync(from)) if (!d.startsWith(".") || d === ".bin") try { fs.symlinkSync(path.join(from, d), path.join("node_modules", d)); } catch {}
  console.log("added 20 packages in 1s");
}
`;

let launcher: E2eLauncher;
let tmp = "";

test.skip(isWindows, "the fake package manager is a script with a shebang line");
test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), "inspa-new-project-e2e-")));
  mkdirSync(join(tmp, "bin"));
  writeFileSync(join(tmp, "bin", "npm"), FAKE_NPM);
  chmodSync(join(tmp, "bin", "npm"), 0o755);
  mkdirSync(join(tmp, "projects"));
  launcher = await startLauncher({
    env: { PATH: `${join(tmp, "bin")}${delimiter}${process.env.PATH ?? ""}`, INSPA_PROJECTS_DIR: join(tmp, "projects") },
  });
});

test.afterAll(async () => {
  await launcher?.close();
  if (tmp) await removeDir(tmp);
});

const onCanvas = (page: Page) => page.waitForURL((to) => to.origin !== new URL(launcher.url).origin, { timeout: 120_000 });
const card = (page: Page) => page.getByTestId("editor-canvas-empty");
const frames = (page: Page) => page.getByTestId("editor-frame");
const home = (page: Page) => page.frameLocator('[data-testid="editor-frame"][aria-label$=", /"] iframe.ed-app');

test("a new project says what is wrong with its folder, and what to do when its packages can't be fetched", async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto(launcher.url);
  await page.getByRole("button", { name: "New project" }).click();
  const dialog = page.getByTestId("new-project");
  const folder = dialog.getByLabel("Folder", { exact: true });
  await dialog.getByLabel("Name", { exact: true }).fill("Client  portal");
  await expect(folder).toHaveValue(join(tmp, "projects", "client-portal"));
  mkdirSync(join(tmp, "taken"));
  writeFileSync(join(tmp, "taken", "notes.txt"), "mine");
  await folder.fill(join(tmp, "taken"));
  await dialog.getByRole("button", { name: "Create project" }).click();
  await expect(dialog.getByRole("alert")).toContainText("There is already something in");
  await folder.fill("client-portal");
  await dialog.getByRole("button", { name: "Create project" }).click();
  await expect(dialog.getByRole("alert")).toContainText("full path");
  await folder.fill(join(tmp, "taken", "notes.txt", "portal"));
  await dialog.getByRole("button", { name: "Create project" }).click();
  await expect(dialog.getByRole("alert")).toContainText("Choose another folder");

  writeFileSync(join(tmp, "bin", "offline"), "");
  await folder.fill(join(tmp, "projects", "client-portal"));
  await dialog.getByRole("button", { name: "Create project" }).click();
  await expect(currentStep(page).getByRole("alert")).toContainText(/internet/i, { timeout: 30_000 });
  // Coming back later: the project is on Home, and opening it goes on with the install.
  await page
    .getByTestId("launcher-setup")
    .getByRole("button", { name: /Cancel|Back to Home/ })
    .click();
  await expect(page.getByTestId("home-project").first()).toContainText("client-portal");
});

test("it opens empty with the chat ready; a ready-made page becomes /; undo and redo; and it is still there later", async ({ page }) => {
  test.setTimeout(170_000);
  rmSync(join(tmp, "bin", "offline"), { force: true });
  await page.addInitScript(() => localStorage.setItem("inspa.editor.welcomed", "1"));
  await page.goto(launcher.url);
  await page.getByTestId("home-project").first().getByTestId("home-original").click();
  await onCanvas(page);
  await expect(card(page)).toHaveAttribute("data-card", "first-page", { timeout: 60_000 });
  await expect(frames(page)).toHaveCount(0);
  await expect(page.getByTestId("composer-input")).toBeFocused();
  await expect(page.getByTestId("chat-body")).toContainText("Describe your first page");
  await expect(page.getByTestId("composer-input")).toHaveAttribute("placeholder", "Describe your first page");
  // The keys are in the message box already, so Describe it lights it up; typing puts that out.
  await expect(page.getByTestId("composer")).not.toHaveAttribute("data-asked");
  await card(page).getByRole("button", { name: "Describe it" }).click();
  await expect(page.getByTestId("composer")).toHaveAttribute("data-asked");
  await expect(card(page).getByRole("button", { name: "Type it in the chat" })).toBeVisible();
  await page.keyboard.type("A");
  await expect(page.getByTestId("composer")).not.toHaveAttribute("data-asked");
  await page.keyboard.press("Backspace");
  // The Library covers the canvas, and an empty canvas has no minimap.
  await page.getByTestId("rail-library").click();
  await expect(card(page)).toBeHidden();
  await page.getByTestId("rail-frames").click();
  await expect(card(page)).toBeVisible();
  await page.getByTestId("editor-canvas").click({ position: { x: 700, y: 60 } });
  await page.keyboard.press("m");
  await expect(page.getByTestId("editor-minimap")).toHaveCount(0);

  await page.getByTestId("first-page-dashboard").click();
  await expect(home(page).getByRole("heading", { name: "Dashboard" })).toBeVisible({ timeout: 90_000 });
  await expect(card(page)).toHaveCount(0);
  await expect(frames(page)).toHaveCount(1);
  // The page is in the project itself, not in a design beside an empty original.
  const dir = join(tmp, "projects", "client-portal");
  expect(existsSync(join(dir, "src/pages"))).toBe(true);
  expect(existsSync(join(dir, ".inspa/worktrees/designs"))).toBe(false);
  await expect(page.getByTestId("editor-session")).toHaveText("Main");

  await page.getByTestId("editor-canvas").click({ position: { x: 700, y: 60 } });
  await page.keyboard.press("ControlOrMeta+z");
  await expect(card(page)).toHaveAttribute("data-card", "first-page", { timeout: 30_000 });
  await expect(frames(page)).toHaveCount(0);
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await expect(home(page).getByRole("heading", { name: "Dashboard" })).toBeVisible({ timeout: 60_000 });
  await page.reload();
  await expect(home(page).getByRole("heading", { name: "Dashboard" })).toBeVisible({ timeout: 60_000 });
});

test("the first page can be asked for in the chat, and gets its route", async ({ page }) => {
  test.setTimeout(170_000);
  await page.addInitScript(() => localStorage.setItem("inspa.editor.welcomed", "1"));
  await page.goto(launcher.url);
  await page.getByRole("button", { name: "New project" }).click();
  await page.getByTestId("new-project").getByLabel("Name", { exact: true }).fill("Bakery");
  await page.getByTestId("new-project").getByRole("button", { name: "Create project" }).click();
  await onCanvas(page);
  await expect(page.getByTestId("composer-input")).toBeFocused({ timeout: 60_000 });
  await page.keyboard.type("A page for a small bakery");
  await page.keyboard.press("Enter");
  await expect(home(page).getByRole("heading", { name: "A page for a small bakery" })).toBeVisible({ timeout: 90_000 });
  await expect(card(page)).toHaveCount(0);
  expect(readFileSync(join(tmp, "projects", "bakery", "src/App.tsx"), "utf8")).toContain("<Route ");
  expect(existsSync(join(tmp, "projects", "bakery", ".inspa/worktrees/designs"))).toBe(false);
});
