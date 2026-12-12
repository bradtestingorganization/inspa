// The editor's Open a folder / Switch project, end to end through the launcher (#1087): the editor sends the tab to the
// launcher with `?open=<folder>` (shell/launcherLink.ts), and the launcher opens that folder fresh, as any open.
// Against the real launcher (`inspa desktop`, e2e/launcher-helpers.ts) on a cold start (its own empty config dir):
//   - `?open=` a folder that holds an app: the app is started and the tab lands on that project's editor
//   - `?open=` a folder with no app: the launcher stays, and says why in plain words; nothing is listed as recent
//   - Recent projects then lists every project opened before, newest first, and one more `?open=` puts it on top
//   - the second project's editor lists the first under Switch to (the daemon's `/api/home/recents`, #1296), and
//     picking it lands on the first project's editor, which puts it back on top of Recent projects
// Each app is a few lines of node that answer on the port the launcher gives it; nothing is installed.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { removeDir } from "./helpers.js";
import { startLauncher, type E2eLauncher } from "./launcher-helpers.js";

let launcher: E2eLauncher | undefined;
let tmp = "";

const DEV = (name: string) => `import { createServer } from "node:http";
const port = Number(process.argv[process.argv.indexOf("--port") + 1]);
createServer((req, res) => {
  res.writeHead(200, { "content-type": "text/html" });
  res.end('<!doctype html><html><head><title>${name}</title></head><body><div id="root"><h1>${name} app</h1></div></body></html>');
}).listen(port, "localhost");
`;

/** A Vite-shaped app in its own folder, as a person's project is: one commit, its one dependency already there. */
function app(name: string): string {
  const root = join(tmp, name);
  const write = (file: string, text: string) => {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  };
  write("package.json", JSON.stringify({ name, private: true, type: "module", scripts: { dev: "node dev.mjs" }, dependencies: { react: "^19.0.0" } }));
  write(".gitignore", "node_modules\n.env.local\n.inspa\n");
  write("vite.config.js", "export default {};\n");
  write("index.html", '<!doctype html><html><body><div id="root"></div></body></html>\n');
  write("dev.mjs", DEV(name));
  // React 19.1: a supported stack, so the open goes straight to the editor (19.0 stops on the stack note, #1617).
  write("node_modules/react/package.json", JSON.stringify({ name: "react", version: "19.1.0" }));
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
  tmp = realpathSync(mkdtempSync(join(tmpdir(), "inspa-open-intent-")));
  launcher = await startLauncher();
});

test.afterAll(async () => {
  await launcher?.close();
  if (tmp) await removeDir(tmp);
});

/** The launcher's address with the editor's intent to open `folder` (what launcherLink builds). */
const openLink = (folder: string) => {
  const u = new URL(launcher!.url);
  u.searchParams.set("open", folder);
  return u.toString();
};

/** Wait until the page is on a project's editor (another origin than the launcher's), or fail with the launcher's words. */
async function reachEditor(page: Page): Promise<string> {
  const origin = new URL(launcher!.url).origin;
  const alert = page.getByTestId("launcher-error");
  await Promise.race([
    page.waitForURL((to) => to.origin !== origin, { timeout: 150_000, waitUntil: "commit" }),
    alert.waitFor({ timeout: 150_000 }).then(
      async () => Promise.reject(new Error(`The launcher could not open the project: ${await alert.textContent()}`)),
      () => new Promise<never>(() => {}),
    ),
  ]);
  return new URL(page.url()).origin;
}

const recentPaths = (page: Page) =>
  page.getByTestId("launcher-recent").evaluateAll((rows) => rows.map((r) => r.querySelector("button")?.getAttribute("title")));

test("from a cold start, ?open= a folder opens its editor, a folder with no app says why, and Recent lists what was opened", async ({ page }) => {
  test.setTimeout(480_000);
  const ledgerly = app("ledgerly");
  const acme = app("acme-console");
  const empty = join(tmp, "notes");
  mkdirSync(empty);
  writeFileSync(join(empty, "README.md"), "# Notes\n");

  // 1. Cold start: nothing has been opened, so Recent projects is empty.
  await page.goto(launcher!.url);
  await expect(page.getByTestId("launcher-home")).toBeVisible();
  await expect(page.getByTestId("launcher-recent")).toHaveCount(0);

  // 2. The editor's Open a folder with a folder that holds an app: straight to that project's editor.
  await page.goto(openLink(ledgerly));
  const editor = await reachEditor(page);
  await expect(page.getByTestId("editor-project")).toContainText(/ledgerly/i, { timeout: 60_000 });
  expect(editor).not.toBe(new URL(launcher!.url).origin);

  // 3. A folder with no app: the launcher stays on its home and says why, naming the folder.
  await page.goto(openLink(empty));
  const alert = page.getByTestId("launcher-error");
  await expect(alert).toBeVisible({ timeout: 60_000 });
  await expect(alert).toContainText("doesn't look like an app Inspa can open");
  await expect(alert).toContainText(empty);
  await expect(page.getByTestId("launcher-home")).toBeVisible();
  expect(new URL(page.url()).origin).toBe(new URL(launcher!.url).origin);

  // 4. Recent projects lists the project opened before; the folder that is no app is not on it.
  await page.goto(launcher!.url);
  await expect.poll(() => recentPaths(page)).toEqual([ledgerly]);

  // 5. Another project through ?open= (Switch project): its editor, and it is now the newest recent project.
  await page.goto(openLink(acme));
  await reachEditor(page);
  await expect(page.getByTestId("editor-project")).toContainText(/acme.console/i, { timeout: 60_000 });
  await page.goto(launcher!.url);
  await expect.poll(() => recentPaths(page)).toEqual([acme, ledgerly]);

  // 6. Switch to (#1296): the second project's editor lists the first in its project popover, from the launcher's
  //    recent projects (`/api/home/recents` on the project daemon); itself and the folder that is no app are not there.
  await page.goto(openLink(acme));
  await reachEditor(page);
  await expect(page.getByTestId("editor-project")).toContainText(/acme.console/i, { timeout: 60_000 });
  const recents = await page.evaluate(async () => (await (await fetch("/api/home/recents")).json()) as { projects: Array<{ path: string }> });
  expect(
    recents.projects?.map((p) => p.path),
    JSON.stringify(recents),
  ).toEqual([acme, ledgerly]);
  // V3-05: the name opens the project menu; Open project… opens the project popover with Switch to.
  await page.getByTestId("editor-project").click();
  await page.getByTestId("project-menu-open").click();
  const pop = page.getByTestId("editor-project-pop");
  await expect(pop).toBeVisible();
  const switchTo = pop.locator("button.ed-li");
  await expect(switchTo).toHaveCount(1);
  await expect(switchTo).toContainText("ledgerly");
  await expect(pop).not.toContainText("No other projects yet.");

  // 7. Picking it goes through the launcher to the first project's editor, now the newest recent project.
  const acmeOrigin = new URL(page.url()).origin;
  await switchTo.click();
  await page.waitForURL((to) => to.origin !== acmeOrigin && to.origin !== new URL(launcher!.url).origin, { timeout: 150_000, waitUntil: "commit" });
  await expect(page.getByTestId("editor-project")).toContainText(/ledgerly/i, { timeout: 60_000 });
  await page.goto(launcher!.url);
  await expect.poll(() => recentPaths(page)).toEqual([ledgerly, acme]);
});
