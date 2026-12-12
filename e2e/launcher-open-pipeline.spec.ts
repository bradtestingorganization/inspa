// The open-project pipeline (#1484): one click runs every set-up step a project needs, back to back, on real
// fixture projects, against the real launcher (`inspa desktop`, started through launcher-helpers.ts).
//   - a fresh clone from "GitHub" (no node_modules, no .env.local, a dev script that needs one setting): install, the
//     settings, the app, the editor, as one sequence with "Step n of 3", from the keyboard; a click on it in Recent
//     projects is then one click to the editor, with no step drawn
//   - an install that fails keeps the designer on that step with the reason and Retry; nothing else was started
//   - an app that crashes after the install stays on its step; the install is not run again; a skipped setting is
//     filled in from there; Cancel leaves nothing running and no card on the home
//   - a project that is already set up opens in one click; Cancel while its editor is starting stops the editor too
// Nothing reaches the network: the package manager is a fake `npm` first on the launcher's PATH (the pattern of
// launcher-install.spec.ts), "GitHub" is a server on this computer that hands out one bare repository through
// git's own http-backend (the pattern of launcher-open-repo.spec.ts), and the app is a few lines of node.
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { installClock, stillAfter } from "./clock.js";
import { isWindows, removeDir } from "./helpers.js";
import { startLauncher, type E2eLauncher } from "./launcher-helpers.js";
import { fakeSecret } from "./test-secrets.ts";

test.skip(isWindows, "the fake package manager is a script with a shebang line");

// `npm install` does what the project's fake-install.json says; `npm run dev -- --port N` runs the project's dev.mjs.
const FAKE_NPM = `#!${process.execPath}
const fs = require("node:fs");
const argv = process.argv.slice(2);
if (argv.includes("--version")) { console.log("10.9.9"); process.exit(0); }
if (argv[0] === "run") {
  const kid = require("node:child_process").spawn(process.execPath, ["dev.mjs", ...argv.slice(argv.indexOf("--") + 1)], { stdio: "inherit" });
  kid.on("exit", (code) => process.exit(code ?? 1));
  return;
}
const plan = JSON.parse(fs.readFileSync("fake-install.json", "utf8"));
fs.appendFileSync("install-pids.txt", process.pid + "\\n");
(async () => {
  for (const line of plan.lines || []) { console.log(line); if (plan.pause) await new Promise((r) => setTimeout(r, plan.pause)); }
  if (!plan.exit) fs.mkdirSync("node_modules", { recursive: true });
  process.exit(plan.exit || 0);
})();
`;
// The app: it needs node_modules and API_URL from .env.local, crashes when `crash.flag` is there, and otherwise serves one page.
const DEV = `import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
appendFileSync("dev-pids.txt", process.pid + "\\n");
const env = existsSync(".env.local") ? readFileSync(".env.local", "utf8") : "";
if (!/^API_URL=.+/m.test(env)) { console.error("Error: Missing environment variable: API_URL"); process.exit(1); }
if (existsSync("crash.flag")) { console.error("TypeError: start is not a function"); process.exit(1); }
const port = Number(process.argv[process.argv.indexOf("--port") + 1]);
createServer((req, res) => { res.writeHead(200, { "content-type": "text/html" }); res.end("<!doctype html><title>Fixture</title><h1>Fixture app</h1>"); }).listen(port, "localhost");
`;
const tgz = (name: string) => `npm http fetch GET 200 https://registry.npmjs.org/${name}/-/${name}-1.0.0.tgz 12ms`;
const INSTALLS = { lines: ["npm info using npm@10.9.9", tgz("is-odd"), tgz("is-number"), tgz("kind-of"), "added 3 packages in 2s"], pause: 250 };
const OFFLINE = {
  lines: [
    "npm error code ENOTFOUND",
    "npm error network request to https://registry.npmjs.org/is-odd failed, reason: getaddrinfo ENOTFOUND registry.npmjs.org",
  ],
  exit: 1,
};
const T_INSTALL = "Installing what this project needs";
const T_ENV = "This project needs a few settings";
const T_APP = "Starting your app";
const TOKEN = fakeSecret("github-oauth", `${"e2ePipeline".repeat(2)}0123456789`);

let launcher: E2eLauncher;
let github: Server;
let tmp = "";

const git = (cwd: string, env: NodeJS.ProcessEnv, ...args: string[]) => {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, ...env } });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")} failed in ${cwd}: ${r.stderr}`);
};

/** The files of a project as its repository has them: never installed, no .env.local. */
function writeProject(dir: string, name: string): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "vite.config.js"), "export default {};\n");
  writeFileSync(join(dir, ".gitignore"), "node_modules\n.env.local\n.inspa\n*.txt\nfake-install.json\ncrash.flag\n");
  writeFileSync(join(dir, ".env.example"), "# Where the API lives\nAPI_URL=\n");
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({ name, private: true, type: "module", scripts: { dev: "node dev.mjs" }, dependencies: { "is-odd": "^1.0.0" } }),
  );
  writeFileSync(
    join(dir, "package-lock.json"),
    JSON.stringify({ lockfileVersion: 3, packages: { "": { name }, "node_modules/is-odd": {}, "node_modules/is-number": {}, "node_modules/kind-of": {} } }),
  );
  // What the fake npm does on install is part of the fixture, so a clone has it too.
  writeFileSync(join(dir, "dev.mjs"), DEV);
}

/** A project folder on this computer (a git repository with one commit), in the state `o` describes. */
function fixture(name: string, o: { plan?: object; env?: boolean; installed?: boolean; crash?: boolean } = {}): string {
  const dir = join(tmp, name);
  writeProject(dir, name);
  for (const args of [
    ["init", "-q", "-b", "main"],
    ["add", "-A"],
    ["commit", "-q", "-m", "baseline", "--no-gpg-sign"],
  ])
    git(dir, launcher.gitEnv, ...args);
  writeFileSync(join(dir, "fake-install.json"), JSON.stringify(o.plan ?? INSTALLS));
  if (o.env) writeFileSync(join(dir, ".env.local"), "API_URL=http://localhost:1\n");
  if (o.installed) mkdirSync(join(dir, "node_modules"));
  if (o.crash) writeFileSync(join(dir, "crash.flag"), "");
  return dir;
}

const lines = (dir: string, file: string) => (existsSync(join(dir, file)) ? readFileSync(join(dir, file), "utf8").split("\n").filter(Boolean) : []);
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
};
/** The dev scripts of `dir` that still run. */
const devRunning = (dir: string) => lines(dir, "dev-pids.txt").map(Number).filter(alive);

interface Server_ {
  path: string;
  state: string;
  editorUrl: string | null;
}
const api = async <T>(path: string): Promise<T> =>
  (await fetch(new URL(path, launcher.url), { headers: { "X-Inspa-Token": launcher.token } })).json() as Promise<T>;
const servers = async () => (await api<{ servers: Server_[] }>("/api/launcher/devserver")).servers;
const openProjects = async () => (await api<{ projects: Array<{ path: string }> }>("/api/launcher/health")).projects.map((p) => p.path);

/**
 * The home's next look at what runs (its `GET /api/launcher/devserver`, every 2 s while it shows), answered: the paths
 * it was told about. Waiting for the home's own polls instead of wall time.
 */
async function homePoll(page: Page): Promise<string[]> {
  const res = await page.waitForResponse((r) => {
    const url = new URL(r.url());
    return r.request().method() === "GET" && url.pathname === "/api/launcher/devserver" && url.search === "";
  });
  return ((await res.json()) as { servers: Server_[] }).servers.map((s) => s.path);
}

/** Type a folder into the home's path field and open it: keyboard only. */
async function openFolder(page: Page, dir: string): Promise<void> {
  const field = page.getByLabel("Folder path");
  await field.focus();
  await page.keyboard.insertText(dir);
  await page.keyboard.press("Enter");
}

/** Record, from now on, every heading of the set-up view, every wait sentence, and where focus went. */
async function watch(page: Page): Promise<void> {
  await page.evaluate(() => {
    const seen = { headings: [] as string[], waits: [] as string[], focus: [] as string[] };
    (window as unknown as { __seen: typeof seen }).__seen = seen;
    const push = (list: string[], text: string | null | undefined) => {
      if (text && list.at(-1) !== text) list.push(text);
    };
    const read = () => {
      push(seen.headings, document.querySelector("#ipl-setup-title")?.textContent);
      push(seen.waits, document.querySelector(".ipl-busy")?.textContent);
    };
    new MutationObserver(read).observe(document.body, { childList: true, subtree: true, characterData: true });
    document.addEventListener("focusin", (e) => {
      const el = e.target as HTMLElement;
      push(
        seen.focus,
        el.id === "ipl-setup-title"
          ? `heading: ${el.textContent}`
          : `${el.tagName.toLowerCase()}: ${el.getAttribute("aria-label") ?? el.textContent?.trim().slice(0, 40)}`,
      );
    });
    read();
  });
}
const seen = (page: Page) => page.evaluate(() => (window as unknown as { __seen: { headings: string[]; waits: string[]; focus: string[] } }).__seen);

/** The rows of the list of steps: `id:state`, with `*` on the current one. */
const rows = (page: Page) =>
  page
    .getByRole("list", { name: "Set-up steps" })
    .getByRole("listitem")
    .evaluateAll((items) => items.map((li) => `${li.getAttribute("data-step")}:${li.getAttribute("data-state")}${li.getAttribute("aria-current") ? "*" : ""}`));

async function reachEditor(page: Page): Promise<void> {
  const origin = new URL(launcher.url).origin;
  await page.waitForURL((to) => to.origin !== origin, { timeout: 120_000, waitUntil: "commit" });
}

/** Press Tab until `name` has focus, then Enter: the control is reached the way a keyboard user reaches it. */
async function tabTo(page: Page, name: string | RegExp): Promise<void> {
  const target = page.getByRole("button", { name });
  for (let i = 0; i < 40; i++) {
    if (await target.evaluate((el) => el === document.activeElement).catch(() => false)) return;
    await page.keyboard.press("Tab");
  }
  throw new Error(`Tab never reached the button ${String(name)}`);
}

/** A "GitHub" with one account and one repository (`ana/shop`, the fresh project), signed in as soon as it is asked. */
async function startGithub(): Promise<Server> {
  const gitRoot = join(tmp, "served");
  const gitEnv = { GIT_CONFIG_GLOBAL: join(tmp, "served-gitconfig"), GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0" };
  writeFileSync(gitEnv.GIT_CONFIG_GLOBAL, "[user]\n\tname = e2e\n\temail = e2e@example.com\n");
  const work = join(tmp, "upstream");
  writeProject(work, "shop");
  writeFileSync(join(work, "fake-install.json"), JSON.stringify(INSTALLS));
  for (const args of [
    ["init", "-q", "-b", "main"],
    ["add", "-A"],
    ["add", "-f", "fake-install.json"],
    ["commit", "-q", "-m", "first", "--no-gpg-sign"],
  ])
    git(work, gitEnv, ...args);
  mkdirSync(join(gitRoot, "ana"), { recursive: true });
  git(work, gitEnv, "clone", "-q", "--bare", work, join(gitRoot, "ana", "shop.git"));

  let base = "";
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", base);
    if (url.pathname.startsWith("/git/")) {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        const body = Buffer.concat(chunks);
        const cgi = spawn("git", ["http-backend"], {
          env: {
            ...process.env,
            ...gitEnv,
            GIT_PROJECT_ROOT: gitRoot,
            GIT_HTTP_EXPORT_ALL: "1",
            REQUEST_METHOD: req.method ?? "GET",
            PATH_INFO: url.pathname.replace(/^\/git/, ""),
            QUERY_STRING: url.search.slice(1),
            CONTENT_TYPE: req.headers["content-type"] ?? "",
            CONTENT_LENGTH: String(body.length),
            HTTP_CONTENT_ENCODING: String(req.headers["content-encoding"] ?? ""),
            GIT_PROTOCOL: String(req.headers["git-protocol"] ?? ""),
            REMOTE_ADDR: "127.0.0.1",
          },
          stdio: ["pipe", "pipe", "ignore"],
        });
        const out: Buffer[] = [];
        cgi.stdout.on("data", (c: Buffer) => out.push(c));
        cgi.on("close", () => {
          const all = Buffer.concat(out);
          const split = all.indexOf("\r\n\r\n");
          const headers: Record<string, string> = {};
          let status = 200;
          for (const line of all.subarray(0, Math.max(split, 0)).toString().split("\r\n")) {
            const at = line.indexOf(":");
            if (at < 0) continue;
            if (line.slice(0, at).toLowerCase() === "status") status = Number.parseInt(line.slice(at + 1), 10);
            else headers[line.slice(0, at).toLowerCase()] = line.slice(at + 1).trim();
          }
          if (res.destroyed) return;
          res.writeHead(status, headers);
          res.end(split < 0 ? undefined : all.subarray(split + 4));
        });
        cgi.stdin.on("error", () => {});
        cgi.stdin.end(body);
      });
      return;
    }
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    req.resume();
    const repo = {
      full_name: "ana/shop",
      private: false,
      pushed_at: "2026-11-10T00:00:00Z",
      description: "The shop",
      default_branch: "main",
      clone_url: `${base}/git/ana/shop.git`,
    };
    if (req.method === "POST" && url.pathname === "/api/login/device/code")
      return send(200, { device_code: "e2e-device", user_code: "E2E7-PIPE", verification_uri: `${base}/login/device`, expires_in: 900, interval: 1 });
    if (req.method === "POST" && url.pathname === "/api/login/oauth/access_token")
      return send(200, { access_token: TOKEN, token_type: "bearer", scope: "repo" });
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return send(401, { message: "Bad credentials" });
    if (url.pathname === "/api/user") return send(200, { login: "ana", avatar_url: null });
    if (url.pathname === "/api/user/repos") return send(200, Number(url.searchParams.get("page") ?? 1) === 1 ? [repo] : []);
    return url.pathname === "/api/repos/ana/shop" ? send(200, repo) : send(404, { message: "Not Found" });
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return server;
}

test.beforeAll(async () => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), "inspa-open-pipeline-")));
  mkdirSync(join(tmp, "bin"));
  writeFileSync(join(tmp, "bin", "npm"), FAKE_NPM);
  chmodSync(join(tmp, "bin", "npm"), 0o755);
  mkdirSync(join(tmp, "Inspa"));
  github = await startGithub();
  launcher = await startLauncher({
    env: {
      PATH: `${join(tmp, "bin")}${delimiter}${process.env.PATH ?? ""}`,
      INSPA_GITHUB_CLIENT_ID: "e2e-client-id",
      INSPA_GITHUB_API: `http://127.0.0.1:${(github.address() as AddressInfo).port}/api`,
      INSPA_PROJECTS_DIR: join(tmp, "Inspa"),
    },
  });
});

test.afterAll(async () => {
  await launcher?.close();
  github?.closeAllConnections();
  await new Promise<void>((ok) => (github ? github.close(() => ok()) : ok()));
  if (tmp) await removeDir(tmp);
});

test("a fresh clone from GitHub: install, settings, the app and the editor as one sequence from the keyboard; then one click from Recent projects", async ({
  page,
}) => {
  test.setTimeout(300_000);
  await page.goto(launcher.url);
  await watch(page);

  // Open a repo: sign in (the fake says yes at once), pick the project with the keyboard. The clone lands in the steps.
  const repoScreen = page.getByTestId("open-repo");
  await tabTo(page, "Open a repo");
  await page.keyboard.press("Enter");
  const search = repoScreen.getByRole("combobox", { name: "Search your projects on GitHub" });
  await expect(search).toBeFocused({ timeout: 30_000 });
  await expect(repoScreen.getByRole("option")).toHaveCount(1);
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");

  // Step 1 of 3: the install. The heading has focus and is described by the count; the list says what is to come.
  const project = join(tmp, "Inspa", "ana", "shop");
  const install = page.getByRole("heading", { name: T_INSTALL });
  await expect(install).toBeFocused({ timeout: 60_000 });
  await expect(page.getByTestId("launcher-setup")).toContainText(project);
  await expect(page.getByTestId("open-progress-count")).toHaveText("Step 1 of 3");
  await expect(install).toHaveAccessibleDescription("Step 1 of 3");
  expect(await rows(page)).toEqual(["install:running*", "env:pending", "devserver:pending"]);
  await expect(page.getByTestId("install-now")).toHaveText("Getting 3 packages");
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    await expect(page.getByRole("list", { name: "Set-up steps" })).toBeVisible();
    await page.screenshot({ path: test.info().outputPath(`pipeline-install-${colorScheme}.png`) });
  }

  // Step 2 of 3: the one setting, asked for only once the install has finished.
  const settings = page.getByRole("heading", { name: T_ENV });
  await expect(settings).toBeFocused({ timeout: 60_000 });
  expect(existsSync(join(project, "node_modules"))).toBe(true);
  await expect(page.getByTestId("open-progress-count")).toHaveText("Step 2 of 3");
  await expect.poll(() => rows(page)).toEqual(["install:done", "env:needs-you*", "devserver:pending"]);
  await expect(page.getByRole("list", { name: "Set-up steps" })).toContainText("Needs you");
  await page.screenshot({ path: test.info().outputPath("pipeline-settings-dark.png") });
  await page.emulateMedia({ colorScheme: "light" });
  await page.keyboard.press("Tab"); // from the heading into the form: the first control is the setting's field
  await expect(page.getByLabel("API_URL", { exact: true })).toBeFocused();
  await page.keyboard.insertText("http://localhost:1");
  await page.keyboard.press("Enter");

  // Step 3 of 3 starts the app and goes on to the editor by itself.
  await reachEditor(page);
  expect(readFileSync(join(project, ".env.local"), "utf8")).toContain("API_URL=http://localhost:1");
  expect(lines(project, "install-pids.txt").length).toBe(1);
  expect(devRunning(project).length).toBe(1);
  expect(await openProjects()).toContain(project);

  // Back on the launcher: the project is in Recent projects, and one press opens its editor with no step drawn.
  await page.goto(launcher.url);
  await watch(page);
  const recent = page.getByTestId("launcher-recent").first();
  await expect(recent).toContainText("shop");
  await tabTo(page, /^shop/);
  await page.keyboard.press("Enter");
  await reachEditor(page);
  expect(lines(project, "install-pids.txt").length).toBe(1);
  expect(lines(project, "dev-pids.txt").length).toBe(1); // the same app, not a second one
});

test("the sequence has no gaps: no 'Opening' between two steps, no sentence that only flashes, focus on each step's heading", async ({ page }) => {
  test.setTimeout(300_000);
  const project = fixture("gaps");
  await page.goto(launcher.url);
  await watch(page);
  await openFolder(page, project);
  await expect(page.getByRole("heading", { name: T_ENV })).toBeFocused({ timeout: 60_000 });
  // Skipped: the app then crashes for the missing setting, on its own step, which offers the way back.
  await tabTo(page, "Skip for now");
  await page.keyboard.press("Enter");
  const card = page.getByTestId("launcher-setup").getByTestId("devserver-card");
  await expect(card).toHaveAttribute("data-state", "crashed", { timeout: 60_000 });
  await expect(page.getByRole("heading", { name: T_APP })).toBeVisible();
  await expect(card.getByRole("alert")).toContainText("needs a setting");
  await expect.poll(() => rows(page)).toEqual(["install:done", "env:done", "devserver:failed*"]);
  await expect(page.getByRole("list", { name: "Set-up steps" })).toContainText("Did not work");
  expect(await openProjects()).not.toContain(project); // never a half-open project

  const before = await seen(page);
  expect(before.headings).toEqual([`Opening gaps`, T_INSTALL, T_ENV, T_APP]);
  expect(before.waits).toEqual([]);
  expect(before.focus.filter((f) => f.startsWith("heading:"))).toEqual([
    `heading: Opening gaps`,
    `heading: ${T_INSTALL}`,
    `heading: ${T_ENV}`,
    `heading: ${T_APP}`,
  ]);

  // Fill in the settings: back to that step only. The install is not run again.
  await tabTo(page, "Fill in the settings");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: T_ENV })).toBeFocused({ timeout: 30_000 });
  expect(await rows(page)).toEqual(["env:needs-you*", "devserver:pending"]);
  await expect(page.getByTestId("open-progress-count")).toHaveText("Step 1 of 2");
  await page.keyboard.press("Tab");
  await page.keyboard.insertText("http://localhost:1");
  await page.keyboard.press("Enter");
  await reachEditor(page);
  expect(lines(project, "install-pids.txt").length).toBe(1);
  expect(devRunning(project).length).toBe(1);
});

test("an install that fails keeps the designer on that step with the reason and Retry; Cancel leaves nothing and returns focus", async ({ page }) => {
  test.setTimeout(300_000);
  const project = fixture("offline", { plan: OFFLINE });
  // The page clock, so "it stays there" fast-forwards the page's timers instead of waiting on wall time (e2e/clock.ts).
  await installClock(page);
  await page.goto(launcher.url);
  await watch(page);
  await openFolder(page, project);

  const failure = page.getByTestId("install-failure");
  await expect(failure).toContainText("could not reach the package registry", { timeout: 60_000 });
  await expect(page.getByRole("heading", { name: T_INSTALL })).toBeVisible();
  await expect(page.getByRole("button", { name: "Retry" })).toBeFocused();
  await expect.poll(() => rows(page)).toEqual(["install:failed*", "env:pending", "devserver:pending"]);
  await expect(page.getByTestId("open-progress-count")).toHaveText("Step 1 of 3");
  for (const colorScheme of ["dark", "light"] as const) {
    await page.emulateMedia({ colorScheme });
    await expect(failure).toBeVisible();
    await page.screenshot({ path: test.info().outputPath(`pipeline-install-failed-${colorScheme}.png`) });
  }
  // It stays there: no later step was started, nothing is open, no app runs. Every request the page makes from here is
  // recorded; 1.5 s of the page's timers later it has asked for nothing and shows the same step.
  const asked: string[] = [];
  const record = (r: { method(): string; url(): string }) => asked.push(`${r.method()} ${new URL(r.url()).pathname}`);
  page.on("request", record);
  await stillAfter(page, 1_500, async () => {
    expect((await seen(page)).headings).toEqual([`Opening offline`, T_INSTALL]);
    await expect(failure).toBeVisible({ timeout: 1_000 });
  });
  page.off("request", record);
  expect(asked.filter((a) => a.startsWith("POST"))).toEqual([]);
  expect(lines(project, "dev-pids.txt")).toEqual([]);
  expect((await servers()).map((s) => s.path)).not.toContain(project);
  expect(await openProjects()).not.toContain(project);

  // The connection is back: Retry (it has focus) goes on to the next step.
  writeFileSync(join(project, "fake-install.json"), JSON.stringify(INSTALLS));
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: T_ENV })).toBeFocused({ timeout: 60_000 });
  await expect.poll(() => rows(page)).toEqual(["install:done", "env:needs-you*", "devserver:pending"]);

  // Cancel, from the keyboard: the home, focus back in the field the folder was typed in, and not a failure.
  await tabTo(page, "Cancel");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("launcher-home")).toBeVisible();
  await expect(page.getByLabel("Folder path")).toBeFocused();
  await expect(page.getByLabel("Folder path")).toHaveValue(project);
  await expect(page.getByTestId("launcher-error")).toHaveCount(0);
  expect(existsSync(join(project, ".env.local"))).toBe(false);
  expect(lines(project, "install-pids.txt").map(Number).filter(alive)).toEqual([]);
});

test("an app that crashes after the install stays on its step; Restart does not install again; Cancel leaves nothing and no card", async ({ page }) => {
  test.setTimeout(300_000);
  const project = fixture("crashes", { env: true, crash: true });
  await page.goto(launcher.url);
  await watch(page);
  await openFolder(page, project);

  const setup = page.getByTestId("launcher-setup");
  const card = setup.getByTestId("devserver-card");
  await expect(card).toHaveAttribute("data-state", "crashed", { timeout: 60_000 });
  await expect(page.getByRole("heading", { name: T_APP })).toBeVisible();
  await expect(card.getByRole("alert")).toHaveText("Your app stopped by itself.");
  expect(await rows(page)).toEqual(["install:done", "devserver:failed*"]);
  await expect(page.getByTestId("open-progress-count")).toHaveText("Step 2 of 2");
  // The settings were there: nothing offers to fill them in.
  await expect(page.getByTestId("devserver-settings")).toHaveCount(0);
  await page.screenshot({ path: test.info().outputPath("pipeline-app-crashed.png") });

  // Restart, still broken: the same step, and the install is not run a second time.
  await tabTo(page, "Restart");
  await page.keyboard.press("Enter");
  await expect.poll(() => lines(project, "dev-pids.txt").length, { timeout: 30_000 }).toBe(2);
  await expect(card).toHaveAttribute("data-state", "crashed", { timeout: 60_000 });
  expect(lines(project, "install-pids.txt").length).toBe(1);
  expect((await seen(page)).headings).toEqual([`Opening crashes`, T_INSTALL, T_APP]);
  expect(await openProjects()).not.toContain(project);

  // Cancel: the home, and at no moment a card for the app that was given up.
  await page.evaluate((dir) => {
    const w = window as unknown as { __cards: number };
    w.__cards = 0;
    new MutationObserver(() => {
      if (document.querySelector(`[data-testid="launcher-home"] [data-path="${dir}"]`)) w.__cards++;
    }).observe(document.body, { childList: true, subtree: true });
  }, project);
  await tabTo(page, "Cancel");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("launcher-home")).toBeVisible();
  await expect(page.getByLabel("Folder path")).toBeFocused();
  await expect.poll(async () => (await servers()).map((s) => s.path), { timeout: 15_000 }).not.toContain(project);
  // Past the home's next two looks at what runs (the first one's answer is drawn by the second): never told about it.
  for (let i = 0; i < 2; i++) expect(await homePoll(page)).not.toContain(project);
  expect(await page.evaluate(() => (window as unknown as { __cards: number }).__cards)).toBe(0);
  expect(devRunning(project)).toEqual([]);

  // Fixed by an engineer: opening it again starts at the app (the install is done) and reaches the editor.
  spawnSync("rm", [join(project, "crash.flag")]);
  await watch(page);
  await page.getByLabel("Folder path").fill("");
  await openFolder(page, project);
  await reachEditor(page);
  expect(lines(project, "install-pids.txt").length).toBe(1);
});

test("a project that is already set up opens in one click; Cancel while its editor is starting stops the editor and the app", async ({ page }) => {
  test.setTimeout(300_000);
  const project = fixture("ready", { env: true, installed: true });
  await page.goto(launcher.url);
  await watch(page);

  // Cancel in the moment the editor is being started on the app that just came up.
  const asked = page.waitForRequest((r) => r.url().includes("/api/launcher/devserver/session"), { timeout: 60_000 });
  await openFolder(page, project);
  await asked;
  await page.getByRole("button", { name: "Cancel" }).press("Enter");
  await expect(page.getByTestId("launcher-home")).toBeVisible();
  await expect(page.getByLabel("Folder path")).toBeFocused();
  // Nothing is left: no editor session, no app, no card. Not now, and not a little later.
  await expect.poll(async () => [await openProjects(), (await servers()).map((s) => s.path)].flat(), { timeout: 20_000 }).not.toContain(project);
  await expect.poll(() => devRunning(project), { timeout: 15_000 }).toEqual([]);
  // A little later: two more of the home's looks at what runs, neither told about it.
  for (let i = 0; i < 2; i++) expect(await homePoll(page)).not.toContain(project);
  expect(await openProjects()).not.toContain(project);
  expect((await servers()).map((s) => s.path)).not.toContain(project);
  await expect(page.locator(`[data-path="${project}"]`)).toHaveCount(0);
  await expect(page.getByTestId("launcher-error")).toHaveCount(0);

  // One click (Enter in the field that still holds the folder): the only step is the app, then the editor.
  await watch(page);
  await page.keyboard.press("Enter");
  await reachEditor(page);
  expect(lines(project, "install-pids.txt")).toEqual([]); // nothing was installed
  expect(devRunning(project).length).toBe(1);

  // And once it runs, opening it again draws no step at all.
  await page.goto(launcher.url);
  await watch(page);
  await page.evaluate(() => {
    // Kept across the navigation that follows, to read what the launcher page showed before it left.
    window.addEventListener("pagehide", () => sessionStorage.setItem("seen", JSON.stringify((window as unknown as { __seen: unknown }).__seen)));
  });
  await openFolder(page, project);
  await reachEditor(page);
  await page.goto(launcher.url);
  const last = JSON.parse((await page.evaluate(() => sessionStorage.getItem("seen"))) ?? "{}") as { headings: string[]; waits: string[] };
  expect(last.headings).toEqual([`Opening ready`]);
  expect(last.waits).toEqual([]);
  expect(lines(project, "dev-pids.txt").length).toBe(2); // the cancelled start and this one: no third
});
