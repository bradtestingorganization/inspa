// "Choose an app" in the desktop launcher (#1608), against the real launcher (`inspa desktop`) and two fixture
// monorepos made here: manifests only, each app's dev script a few lines of node that answer on the port they are given.
//   - opening a folder that holds two apps (and a shared package) shows the list: name, place, framework; nothing starts
//   - the list reads in light and in dark
//   - keyboard only: the arrow keys reach a row, Enter opens it; its app starts (not the other one) and its editor opens
//   - the recent projects list has the app's folder, and one click reopens it without asking
//   - "Change app" on the home goes back to the list, with the app chosen last first and marked "Last used"
//   - the choice is remembered in the launcher's config dir, and opening the folder again marks it
//   - a workspace with one app never shows the list: its app's folder is what is set up, started and listed as recent
//   - a workspace whose own folder is an app too: "the folder itself" opens to its editor and is remembered; it is then a
//     recent project that reopens in one click, and "Change app" is the way back to its list
//   - a workspace that was never installed and needs a setting: the choice comes first; the install then runs once, at the
//     top of the workspace, and the setting is asked for and written in the chosen app (the package manager is a fake `npm`)
//   - an editor that fails to start leaves nothing running: the app the launcher had started is stopped, and the page says so
// The launcher comes from e2e/launcher-helpers.ts: its own config dir, so nobody's remembered choices are touched.
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { isWindows, removeDir } from "./helpers.js";
import { startLauncher, type E2eLauncher } from "./launcher-helpers.js";

let launcher: E2eLauncher | undefined;
let url = "";
let shop = "";
let solo = "";
let site = "";
let broken = "";

/** A dev server in a few lines: answers one page on the port the launcher gives it (`--port N`). */
const DEV = (name: string) => `import { createServer } from "node:http";
const port = Number(process.argv[process.argv.indexOf("--port") + 1]);
import { writeFileSync } from "node:fs";
createServer((req, res) => {
  res.writeHead(200, { "content-type": "text/html" });
  res.end('<!doctype html><html><head><title>${name}</title></head><body><div id="root"><h1>${name} app</h1></div></body></html>');
}).listen(port, "localhost", () => writeFileSync("port.txt", String(port)));
`;

/** A monorepo at a fresh folder: these apps under apps/, a shared package, one commit. */
function workspace(prefix: string, apps: string[], top: "none" | "app" | "server-only" = "none", fresh = false): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  const write = (file: string, text: string) => {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  };
  // "app": the top folder is an app itself (a page, a dev server of its own). "server-only": it has a dev script and
  // a vite config but is no app (no page, no React), so it is not on the list and nothing can open it.
  const own = top === "none" ? {} : { type: "module", scripts: { dev: "node dev.mjs" }, ...(top === "app" ? { dependencies: { react: "^19.0.0" } } : {}) };
  write("package.json", JSON.stringify({ name: "acme-shop", private: true, workspaces: ["apps/*", "packages/*"], ...own }));
  write(".gitignore", "node_modules\nport.txt\n.env.local\n.inspa\n");
  if (top !== "none") {
    write("vite.config.js", "export default {};\n");
    write("dev.mjs", DEV("site"));
  }
  if (top === "app") write("index.html", '<!doctype html><html><body><div id="root"></div></body></html>\n');
  write("packages/ui/package.json", JSON.stringify({ name: "@acme/ui", version: "1.0.0", dependencies: { react: "^19.0.0" } }));
  write("packages/ui/index.js", "export const Button = () => null;\n");
  // What an install at the top would have left: the one package the apps name, so the Install step has nothing to do.
  // `fresh`: as cloned instead. Nothing installed (there is a lockfile at the top), and each app names a setting it needs.
  if (fresh) write("package-lock.json", JSON.stringify({ lockfileVersion: 3, packages: { "": { name: "acme-shop" }, "node_modules/react": {} } }));
  // React 19.1: a supported stack, so the open goes straight to the editor (19.0 stops on the stack note, #1617).
  else write("node_modules/react/package.json", JSON.stringify({ name: "react", version: "19.1.0" }));
  for (const app of apps) {
    write(
      `apps/${app}/package.json`,
      JSON.stringify({ name: `@acme/${app}`, private: true, type: "module", scripts: { dev: "node dev.mjs" }, dependencies: { react: "^19.0.0" } }),
    );
    write(`apps/${app}/vite.config.js`, "export default {};\n");
    write(`apps/${app}/dev.mjs`, DEV(app));
    if (fresh) write(`apps/${app}/.env.example`, "# Where the API lives\nAPI_URL=\n");
  }
  for (const args of [
    ["init", "-q", "-b", "main"],
    ["add", "-A"],
    ["commit", "-q", "-m", "baseline", "--no-gpg-sign"],
  ]) {
    const r = spawnSync("git", args, { cwd: root, encoding: "utf8", env: { ...process.env, ...launcher!.gitEnv } });
    if (r.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${r.stderr}`);
  }
  return root;
}

test.beforeAll(async () => {
  launcher = await startLauncher();
  url = launcher.url;
  shop = workspace("inspa-choose-app-shop-", ["admin", "web"]);
  solo = workspace("inspa-choose-app-solo-", ["web"]);
  site = workspace("inspa-choose-app-site-", ["web"], "app");
  broken = workspace("inspa-choose-app-broken-", ["admin", "web"], "server-only");
});

const extra: Array<{ close(): Promise<void> }> = [];
const made: string[] = [];

test.afterAll(async () => {
  for (const other of extra) await other.close();
  await launcher?.close();
  for (const dir of [shop, solo, site, broken, ...made]) if (dir) await removeDir(dir);
});

interface Server {
  path: string;
  state: string;
  url: string | null;
  editorUrl: string | null;
}
const servers = async () => ((await (await fetch(new URL("/api/launcher/devserver", url))).json()) as { servers: Server[] }).servers;
const remembered = (): Record<string, string> => {
  const file = join(launcher!.configDir, "workspace-apps.json");
  return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as { workspaces: Record<string, string> }).workspaces : {};
};

async function openFolder(page: Page, folder: string): Promise<void> {
  const field = page.getByLabel("Folder path");
  await field.fill(folder);
  await field.press("Enter");
}

/** Wait until the page is on a project's editor (another origin than the launcher's), or fail with the launcher's own words. */
async function reachEditor(page: Page): Promise<string> {
  const alert = page.getByTestId("launcher-error");
  await Promise.race([
    page.waitForURL((to) => to.origin !== new URL(url).origin, { timeout: 150_000, waitUntil: "commit" }),
    alert.waitFor({ timeout: 150_000 }).then(
      async () => Promise.reject(new Error(`The launcher could not open the project: ${await alert.textContent()}`)),
      () => new Promise<never>(() => {}), // no alert: the navigation decides
    ),
  ]);
  return new URL(page.url()).origin;
}

const rows = (page: Page) => page.getByTestId("launcher-app");
const list = (page: Page) => page.getByRole("list", { name: "Apps in this folder" });

test("a folder with two apps asks which one; the choice is remembered, reopens from recents, and can be changed", async ({ page }) => {
  test.setTimeout(600_000);
  const web = join(shop, "apps", "web");
  const admin = join(shop, "apps", "admin");
  await page.goto(url);

  // 1. Open the workspace's folder: the list, and nothing started.
  await openFolder(page, shop);
  const heading = page.getByRole("heading", { name: "Choose an app" });
  await expect(heading).toBeVisible();
  await expect(page.getByTestId("launcher-choose-app")).toContainText("This folder holds 2 apps.");
  await expect(rows(page)).toHaveCount(2);
  const webRow = rows(page).filter({ hasText: "@acme/web" });
  await expect(webRow).toContainText("apps/web");
  await expect(webRow).toContainText("Vite");
  await expect(rows(page).filter({ hasText: "@acme/admin" })).toContainText("apps/admin");
  await expect(page.getByTestId("launcher-choose-app")).not.toContainText("@acme/ui"); // the shared package is not an app
  await expect(page.getByText("Last used")).toHaveCount(0);
  expect(await servers()).toEqual([]);
  expect(remembered()).toEqual({});

  // 2. Both themes: the ground changes and a row's name stands out from it in each.
  const colours = () =>
    page.evaluate(() => {
      const name = document.querySelector(".ipl-choose-app-name")!;
      return { ground: getComputedStyle(document.body).backgroundColor, text: getComputedStyle(name).color };
    });
  await page.emulateMedia({ colorScheme: "light" });
  const light = await colours();
  expect(light.text).not.toBe(light.ground);
  await page.emulateMedia({ colorScheme: "dark" });
  const dark = await colours();
  expect(dark.ground).not.toBe(light.ground);
  expect(dark.text).not.toBe(dark.ground);
  expect(dark.text).not.toBe(light.text);
  await expect(webRow).toBeVisible();
  await page.emulateMedia({ colorScheme: "light" });

  // 3. Keyboard only: the heading has focus; the arrow keys step into the list; Enter opens the row in focus.
  await expect(heading).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(list(page).getByRole("button").nth(0)).toBeFocused();
  for (let i = 0; i < 3 && !(await webRow.getByRole("button").evaluate((b) => b === document.activeElement)); i++) await page.keyboard.press("ArrowDown");
  await expect(webRow.getByRole("button")).toBeFocused();
  await page.keyboard.press("Enter");
  // The normal set-up steps run for the app: its dev server is started by the launcher, then its editor.
  const webEditor = await reachEditor(page);
  const running = await servers();
  expect(running.map((s) => s.path)).toEqual([web]);
  expect(running[0]!.state).toBe("running");
  expect(new URL(running[0]!.editorUrl!).origin).toBe(webEditor);
  expect(await (await fetch(running[0]!.url!)).text()).toContain("web app");
  expect(remembered()).toEqual({ [shop]: "apps/web" });

  // 4. Back on the launcher: the recent project is the app's folder, and one click reopens it without asking.
  await page.goto(url);
  const recents = page.getByTestId("launcher-recent");
  await expect(recents).toHaveCount(1);
  await expect(recents.first().getByRole("button").first()).toHaveAttribute("title", web);
  await recents.first().getByRole("button").first().click();
  expect(await reachEditor(page)).toBe(webEditor);
  expect((await servers()).map((s) => s.path)).toEqual([web]);

  // 5. Change app: back to the list, the app chosen last first and marked. Tab reaches the rows too.
  await page.goto(url);
  const change = page.getByRole("button", { name: "Change app for " + shop.split("/").pop()! });
  await expect(page.getByTestId("launcher-change-app")).toContainText("It opens @acme/web.");
  await change.click();
  await expect(heading).toBeVisible();
  await expect(rows(page).first()).toContainText("@acme/web");
  await expect(rows(page).first()).toContainText("Last used");
  await expect(page.getByText("Last used")).toHaveCount(1);
  await expect(heading).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(list(page).getByRole("button").nth(0)).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(rows(page).filter({ hasText: "@acme/admin" }).getByRole("button")).toBeFocused();
  await page.keyboard.press("Enter");
  const adminEditor = await reachEditor(page);
  expect(adminEditor).not.toBe(webEditor);
  expect((await servers()).map((s) => s.path)).toEqual(expect.arrayContaining([web, admin]));
  expect(remembered()).toEqual({ [shop]: "apps/admin" });

  // 6. Open the folder again: it asks (a workspace's folder always does), with the remembered app first. Cancel goes home.
  await page.goto(url);
  await expect(page.getByTestId("launcher-change-app")).toContainText("It opens @acme/admin.");
  await openFolder(page, shop);
  await expect(heading).toBeVisible();
  await expect(rows(page).first()).toContainText("@acme/admin");
  await expect(rows(page).first()).toContainText("Last used");
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByTestId("launcher-home")).toBeVisible();
  await expect(heading).toHaveCount(0);
  await expect(page.getByLabel("Folder path")).toHaveValue(shop);
});

test("a workspace with one app opens it directly: no list", async ({ page }) => {
  test.setTimeout(300_000);
  await page.goto(url);
  let asked = false;
  const watch = setInterval(() => {
    void page
      .getByRole("heading", { name: "Choose an app" })
      .count()
      .then(
        (n) => {
          if (n > 0) asked = true;
        },
        () => {},
      );
  }, 100);
  try {
    await openFolder(page, solo);
    await reachEditor(page);
  } finally {
    clearInterval(watch);
  }
  expect(asked).toBe(false);
  const mine = (await servers()).filter((s) => s.path.startsWith(solo));
  expect(mine.map((s) => s.path)).toEqual([join(solo, "apps", "web")]);
  expect(Object.keys(remembered())).not.toContain(solo);
  // The recent project is the app's folder, and no "Change app" line is offered for a folder with one app.
  await page.goto(url);
  await expect(page.getByTestId("launcher-recent").first().getByRole("button").first()).toHaveAttribute("title", join(solo, "apps", "web"));
  await expect(page.getByRole("button", { name: /^Change app for inspa-choose-app-solo-/ })).toHaveCount(0);
});

test("a workspace whose own folder is an app: the folder itself opens to its editor and is remembered", async ({ page }) => {
  test.setTimeout(300_000);
  await page.goto(url);
  await openFolder(page, site);
  const heading = page.getByRole("heading", { name: "Choose an app" });
  await expect(heading).toBeVisible();
  await expect(rows(page)).toHaveCount(2);
  const itself = rows(page).filter({ hasText: "the folder itself" });
  await expect(itself).toContainText("acme-shop");
  await expect(rows(page).filter({ hasText: "@acme/web" })).toContainText("apps/web");

  // Choose the folder itself: its own dev server starts, and its editor opens. Nobody is asked anything again.
  await itself.getByRole("button").click();
  const editor = await reachEditor(page);
  const mine = (await servers()).filter((s) => s.path.startsWith(site));
  expect(mine.map((s) => [s.path, s.state])).toEqual([[site, "running"]]);
  expect(new URL(mine[0]!.editorUrl!).origin).toBe(editor);
  expect(await (await fetch(mine[0]!.url!)).text()).toContain("site app");
  expect(remembered()[site]).toBe(".");
  expect(launcher!.output()).not.toContain("no terminal to ask");

  // Back on the launcher: it is a recent project like any other. One click reopens it, and the list is never drawn.
  await page.goto(url);
  await expect(page.getByTestId("launcher-recent").first().getByRole("button").first()).toHaveAttribute("title", site);
  await expect(page.getByTestId("launcher-change-app")).toContainText("It opens acme-shop.");
  await page.getByTestId("launcher-recent").first().getByRole("button").first().click();
  // Nothing else is pressed: had the list been shown, the page would still be on the launcher.
  await page.waitForURL((to) => to.origin !== new URL(url).origin, { timeout: 60_000, waitUntil: "commit" });
  expect(new URL(page.url()).origin).toBe(editor);
  expect((await servers()).filter((s) => s.path.startsWith(site)).map((s) => s.path)).toEqual([site]);

  // Change app is the way back to the list: the folder itself first and marked. Choosing the other app opens that one.
  await page.goto(url);
  await page.getByRole("button", { name: "Change app for " + site.split("/").pop()! }).click();
  await expect(heading).toBeVisible();
  await expect(rows(page).first()).toContainText("the folder itself");
  await expect(rows(page).first()).toContainText("Last used");
  await rows(page).filter({ hasText: "@acme/web" }).getByRole("button").click();
  expect(await reachEditor(page)).not.toBe(editor);
  expect(remembered()[site]).toBe("apps/web");
  // Typing the workspace's folder asks again now: the folder itself is no longer the app in use.
  await page.goto(url);
  await openFolder(page, site);
  await expect(heading).toBeVisible();
  await expect(rows(page).first()).toContainText("@acme/web");
});

test("an editor that fails to start leaves nothing running, and the page says the app was stopped", async ({ page }) => {
  test.setTimeout(300_000);
  // This folder can start a dev server but is no app, so its editor cannot start (it would have to ask which app).
  // The page never sends such a folder on by itself: here the look that would show the list is answered "nothing to choose".
  await page.route("**/api/launcher/apps", (route) =>
    route.request().method() === "POST" ? route.fulfill({ json: { chooseApp: null, root: null } }) : route.continue(),
  );
  await page.goto(url);
  await openFolder(page, broken);
  await expect(page.getByRole("heading", { name: "Starting your app" })).toBeVisible();
  const said = page.getByTestId("launcher-setup").getByRole("alert").filter({ hasText: "Inspa stopped the app it had started for this project." });
  await expect(said).toBeVisible({ timeout: 120_000 });
  expect(new URL(page.url()).origin).toBe(new URL(url).origin);

  // The app did start (it wrote the port it listened on); nothing answers there now, and the launcher lists no app for the folder.
  const port = Number(readFileSync(join(broken, "port.txt"), "utf8"));
  expect(port).toBeGreaterThan(0);
  await expect
    .poll(async () =>
      fetch(`http://localhost:${port}/`, { signal: AbortSignal.timeout(2000) }).then(
        () => true,
        () => false,
      ),
    )
    .toBe(false);
  expect((await servers()).filter((s) => s.path.startsWith(broken))).toEqual([]);
  if (process.platform !== "win32") expect(spawnSync("lsof", ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-t"], { encoding: "utf8" }).stdout.trim()).toBe("");
  // The home shows no card for it either.
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(page.locator(`[data-path="${broken}"]`)).toHaveCount(0);
});

test("a workspace that was never installed: the choice first, then one install at the top and the setting in the chosen app", async ({ page }) => {
  test.skip(isWindows, "the fake package manager is a script with a shebang line");
  test.setTimeout(300_000);
  // `npm install` records where it ran and leaves a node_modules there; `npm run dev -- --port N` runs the folder's dev.mjs.
  const bin = realpathSync(mkdtempSync(join(tmpdir(), "inspa-choose-app-bin-")));
  made.push(bin);
  const log = join(bin, "installs.txt");
  writeFileSync(
    join(bin, "npm"),
    `#!${process.execPath}
const fs = require("node:fs");
const argv = process.argv.slice(2);
if (argv.includes("--version")) { console.log("10.9.9"); process.exit(0); }
if (argv[0] === "run") {
  const kid = require("node:child_process").spawn(process.execPath, ["dev.mjs", ...argv.slice(argv.indexOf("--") + 1)], { stdio: "inherit" });
  kid.on("exit", (code) => process.exit(code ?? 1));
  return;
}
fs.appendFileSync(${JSON.stringify(log)}, process.cwd() + "\\n");
console.log("added 1 package in 1s");
fs.mkdirSync("node_modules/react", { recursive: true });
fs.writeFileSync("node_modules/react/package.json", JSON.stringify({ name: "react", version: "19.1.0" }));
`,
  );
  chmodSync(join(bin, "npm"), 0o755);
  const own = await startLauncher({ env: { PATH: `${bin}${delimiter}${process.env.PATH ?? ""}` } });
  extra.push(own);
  const fresh = workspace("inspa-choose-app-fresh-", ["admin", "web"], "none", true);
  made.push(fresh);
  const web = join(fresh, "apps", "web");
  const installs = () => (existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean) : []);
  const envFiles = () => [fresh, web, join(fresh, "apps", "admin")].filter((dir) => existsSync(join(dir, ".env.local")));

  await page.goto(own.url);
  await openFolder(page, fresh);
  // The choice is the first thing asked: nothing has been installed and no setting asked for or written.
  const steps = page.getByRole("list", { name: "Set-up steps" }).getByRole("listitem");
  await expect(page.getByRole("heading", { name: "Choose an app" })).toBeVisible();
  await expect(rows(page)).toHaveCount(2);
  if ((await steps.count()) > 0) await expect(steps.first()).toHaveAttribute("data-step", "choose-app");
  expect(installs()).toEqual([]);
  expect(envFiles()).toEqual([]);

  // Choose web. The set-up steps now run for it: the install, then its setting.
  await rows(page).filter({ hasText: "@acme/web" }).getByRole("button").click();
  const settings = page.getByRole("heading", { name: "This project needs a few settings" });
  await expect(settings).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId("launcher-setup")).toContainText(web);
  // One install, at the top of the workspace (where the lockfile is), not in the app's folder.
  expect(installs()).toEqual([fresh]);
  expect(existsSync(join(fresh, "node_modules"))).toBe(true);
  expect(existsSync(join(web, "node_modules"))).toBe(false);
  await page.getByLabel("API_URL", { exact: true }).fill("http://localhost:1");
  await page.keyboard.press("Enter");

  // The app starts in the chosen app's folder and its editor opens; the setting was written there and nowhere else.
  await page.waitForURL((to) => to.origin !== new URL(own.url).origin, { timeout: 150_000, waitUntil: "commit" });
  expect(envFiles()).toEqual([web]);
  expect(readFileSync(join(web, ".env.local"), "utf8")).toContain("API_URL=http://localhost:1");
  expect(existsSync(join(web, "port.txt"))).toBe(true);
  expect(existsSync(join(fresh, "apps", "admin", "port.txt"))).toBe(false);
  expect(installs()).toEqual([fresh]);
  const running = ((await (await fetch(new URL("/api/launcher/devserver", own.url))).json()) as { servers: Server[] }).servers;
  expect(running.map((s) => [s.path, s.state])).toEqual([[web, "running"]]);
});
