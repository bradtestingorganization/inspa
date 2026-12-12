// Cancel on the launcher's "Starting your app" step (#1570). The launcher runs the project's dev server itself:
//   - Cancel while the app is starting stops what the step started: the dev script, everything it spawned, and
//     whatever held the port; the home shows no "Starting your app…" card for it
//   - an app the step did not start (it was already starting when the folder was opened) is left running
//   - the launcher exiting during a start (Ctrl+C, or the desktop app closing it) leaves no process either
// Every check reads real process ids, before and after. The fixtures never finish starting: one dev script
// never listens (the ticket's), one takes the port without ever answering and has a child process of its own.
// Each launcher comes from e2e/launcher-helpers.ts: its own config folder and a fixed git identity, so nothing on
// this machine (recents, a signed-in account, a missing git name) changes what the test sees.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { isWindows, removeDir } from "./helpers.js";
import { startLauncher, type E2eLauncher } from "./launcher-helpers.js";

test.skip(isWindows, "reads process ids with POSIX signals and lsof");

type Launcher = E2eLauncher;
/** Fixed commit dates, so the fixture repositories are the same on every run. */
const GIT_DATES = { GIT_AUTHOR_DATE: "2026-01-01T00:00:00Z", GIT_COMMITTER_DATE: "2026-01-01T00:00:00Z" };

/** Starts, stays alive, never listens (the ticket's fixture). */
const NEVER_LISTENS = `setInterval(() => {}, 1000);\n`;
/** Takes the port and never answers on it, and starts a child process that outlives nothing it should not. */
const HOLDS_PORT = `
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { writeFileSync } from "node:fs";
const port = Number(process.argv[process.argv.indexOf("--port") + 1]);
const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
writeFileSync("child.pid", String(child.pid));
createServer(() => {}).listen(port, "localhost", () => writeFileSync("listening", String(port)));
`;

const made: string[] = [];
const launchers: Launcher[] = [];

/** A project folder (a git repository with one commit) whose `npm run dev` is `node dev.mjs`. */
function project(launcher: Launcher, name: string, devScript: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), `inspa-cancel-${name}-`)));
  made.push(dir);
  writeFileSync(join(dir, "vite.config.js"), "export default {};\n");
  writeFileSync(join(dir, ".gitignore"), "*.pid\nlistening\n");
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name, private: true, type: "module", scripts: { dev: "node dev.mjs" } }));
  writeFileSync(join(dir, "dev.mjs"), `import { writeFileSync as pidFile } from "node:fs";\npidFile("dev.pid", String(process.pid));\n${devScript}`);
  // Git as the launcher sees it: the helper's fixed name and email, nothing from this machine.
  for (const args of [
    ["init", "-q", "-b", "main"],
    ["add", "-A"],
    ["commit", "-q", "-m", "baseline", "--no-gpg-sign"],
  ]) {
    const r = spawnSync("git", args, { cwd: dir, encoding: "utf8", env: { ...process.env, ...GIT_DATES, ...launcher.gitEnv } });
    if (r.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${r.stderr}`);
  }
  return dir;
}

/** A launcher of this test's own (the shared helper: its own config folder and git identity). */
async function ownLauncher(): Promise<Launcher> {
  const launcher = await startLauncher();
  launchers.push(launcher);
  return launcher;
}

test.afterAll(async () => {
  for (const launcher of launchers) await launcher.close();
  for (const dir of made) await removeDir(dir);
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** A process id the fixture wrote to `file`, once it is there. */
async function pidFrom(dir: string, file: string): Promise<number> {
  for (let i = 0; i < 600; i++) {
    if (existsSync(join(dir, file))) {
      const pid = Number(readFileSync(join(dir, file), "utf8"));
      if (pid > 0) return pid;
    }
    await sleep(50);
  }
  throw new Error(`${file} never appeared in ${dir}: the dev script did not start`);
}

/** Process ids listening on `port` (TCP). */
function listeners(port: string | number): string {
  return spawnSync("lsof", ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-t"], { encoding: "utf8" }).stdout.trim();
}

/** Those of `pids` that still run. */
function processesOf(pids: number[]): number[] {
  return pids.filter(alive);
}

/** The dev script's ancestors up to (not including) the launcher: `npm run dev`, and a shell if npm used one. */
function ancestors(pid: number, stop: number): number[] {
  const out: number[] = [];
  let at = pid;
  for (let i = 0; i < 8; i++) {
    const parent = Number(spawnSync("ps", ["-o", "ppid=", "-p", String(at)], { encoding: "utf8" }).stdout.trim());
    if (!parent || parent === stop || parent === 1) break;
    out.push(parent);
    at = parent;
  }
  return out;
}

interface View {
  path: string;
  state: string;
  url: string | null;
  editorUrl: string | null;
}

const servers = async (l: Launcher) => ((await (await fetch(new URL("/api/launcher/devserver", l.url))).json()) as { servers: View[] }).servers;
const post = (l: Launcher, route: string, dir: string) =>
  fetch(new URL(route, l.url), {
    method: "POST",
    headers: { "content-type": "application/json", "x-inspa-token": l.token },
    body: JSON.stringify({ path: dir }),
  });

/**
 * The home's next look at what runs (its `GET /api/launcher/devserver`, every 2 s while it shows), answered: the paths
 * it was told about. A signal instead of a wall-time wait: each call is one more of the home's own polls.
 */
async function homePoll(page: Page): Promise<string[]> {
  const res = await page.waitForResponse((r) => {
    const url = new URL(r.url());
    return r.request().method() === "GET" && url.pathname === "/api/launcher/devserver" && url.search === "";
  });
  return ((await res.json()) as { servers: View[] }).servers.map((s) => s.path);
}

async function openFolder(page: Page, folder: string): Promise<void> {
  const field = page.getByLabel("Folder path");
  await field.fill(folder);
  await field.press("Enter");
}

test("Cancel while the app is starting stops the dev server it started, and the home shows no card for it", async ({ page }) => {
  test.setTimeout(180_000);
  const launcher = await ownLauncher();
  for (const [name, script] of [
    ["never-listens", NEVER_LISTENS],
    ["holds-port", HOLDS_PORT],
  ] as const) {
    const dir = project(launcher, name, script);
    await page.goto(launcher.url);
    await openFolder(page, dir);
    await expect(page.getByRole("heading", { name: "Starting your app" })).toBeVisible();
    const setup = page.getByTestId("launcher-setup");
    await expect(setup.getByTestId("devserver-status")).toHaveText("Starting your app…");

    // Before: the dev script runs, under `npm run dev`, started by this launcher.
    const dev = await pidFrom(dir, "dev.pid");
    const tree = [dev, ...ancestors(dev, launcher.pid)];
    if (name === "holds-port") tree.push(await pidFrom(dir, "child.pid"));
    expect(tree.length).toBeGreaterThan(1);
    expect(processesOf(tree), `before Cancel, ${name}`).toEqual(tree);
    const mine = (await servers(launcher)).find((s) => s.path === dir)!;
    expect(mine.state).toBe("starting");
    const port = new URL(mine.url!).port;
    if (name === "holds-port") {
      await pidFrom(dir, "listening");
      expect(listeners(port)).toBe(String(dev));
    }

    await page.getByRole("button", { name: "Cancel" }).click();
    await expect(page.getByTestId("launcher-home")).toBeVisible();

    // After: every one of those processes is gone, nothing listens on the port, the launcher forgot it.
    await expect.poll(() => processesOf(tree), { message: `after Cancel, ${name}`, timeout: 10_000 }).toEqual([]);
    expect(listeners(port)).toBe("");
    await expect.poll(async () => (await servers(launcher)).map((s) => s.path), { timeout: 10_000 }).not.toContain(dir);
    // The home, across a few of its polls: never told about the project, no card for it, no "Starting your app…".
    for (let i = 0; i < 3; i++) {
      expect(await homePoll(page)).not.toContain(dir);
      await expect(page.locator(`[data-path="${dir}"]`)).toHaveCount(0);
      await expect(page.getByTestId("launcher-home")).not.toContainText("Starting your app…");
    }
    expect(alive(launcher.pid)).toBe(true);
  }
});

test("Cancel leaves an app the step did not start", async ({ page }) => {
  test.setTimeout(120_000);
  const launcher = await ownLauncher();
  const dir = project(launcher, "already-starting", HOLDS_PORT);
  // Started outside the step (the home's card does this with the same route).
  expect(((await (await post(launcher, "/api/launcher/devserver/start", dir)).json()) as View).state).toBe("starting");
  const dev = await pidFrom(dir, "dev.pid");
  const child = await pidFrom(dir, "child.pid");
  const port = await pidFrom(dir, "listening");

  // Every stop the page asks for: a Cancel that stopped this app would send one (the step's cancel, or a stop).
  const stops: string[] = [];
  page.on("request", (r) => {
    const route = new URL(r.url()).pathname;
    if (r.method() === "POST" && /^\/api\/launcher\/devserver\/(cancel|stop|restart)$/.test(route)) stops.push(`${route} ${r.postData() ?? ""}`);
  });
  await page.goto(launcher.url);
  await openFolder(page, dir);
  await expect(page.getByRole("heading", { name: "Starting your app" })).toBeVisible();
  await expect(page.getByTestId("launcher-setup").getByTestId("devserver-status")).toHaveText("Starting your app…");
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByTestId("launcher-home")).toBeVisible();

  // Still there two of the home's polls after Cancel (a cancel's stop is sent as the step closes, before the home's
  // first one), no stop was asked for, and the home says so.
  for (let i = 0; i < 2; i++) expect(await homePoll(page)).toContain(dir);
  expect(stops).toEqual([]);
  expect(processesOf([dev, child])).toEqual([dev, child]);
  expect(listeners(port)).toBe(String(dev));
  await expect(page.locator(`[data-path="${dir}"]`).getByTestId("devserver-status")).toHaveText("Starting your app…");

  // The card's own Stop does stop it.
  await page.locator(`[data-path="${dir}"]`).getByRole("button", { name: "Stop" }).click();
  await expect.poll(() => processesOf([dev, child]), { timeout: 10_000 }).toEqual([]);
  expect(listeners(port)).toBe("");
});

for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const) {
  test(`the launcher exiting during a start (${signal}) leaves no process`, async () => {
    test.setTimeout(120_000);
    const launcher = await ownLauncher();
    const dir = project(launcher, `exit-${signal.toLowerCase()}`, HOLDS_PORT);
    await post(launcher, "/api/launcher/devserver/start", dir);
    const dev = await pidFrom(dir, "dev.pid");
    const tree = [dev, await pidFrom(dir, "child.pid"), ...ancestors(dev, launcher.pid)];
    const port = await pidFrom(dir, "listening");
    expect(processesOf(tree)).toEqual(tree);
    expect(listeners(port)).toBe(String(dev));

    const launcherPid = launcher.pid;
    await launcher.signal(signal);
    await expect.poll(() => processesOf(tree), { message: `after ${signal}`, timeout: 10_000 }).toEqual([]);
    expect(listeners(port)).toBe("");
    expect(alive(launcherPid)).toBe(false);
  });
}
