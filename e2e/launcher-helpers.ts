// The one way an e2e spec starts the desktop launcher (`inspa desktop`) (#1557).
//
//     const launcher = await startLauncher();          // in beforeAll
//     await page.goto(launcher.url);
//     await launcher.close();                           // in afterAll: quits it and removes its folder
//
// Every launcher gets a folder of its own (`launcher.home`, removed by `close()`), so a spec's result does not depend
// on the machine and a spec leaves nothing on it:
//   - `INSPA_CONFIG_DIR` is `<home>/config`: recent projects, the GitHub sign-in and every other file the launcher
//     keeps go there, never into the config folder of whoever runs the spec;
//   - git reads `<home>/gitconfig` as the user's config (`GIT_CONFIG_GLOBAL`) and no system config
//     (`GIT_CONFIG_NOSYSTEM`): a fixed name and email, whatever the machine has or lacks. The projects the launcher
//     opens are its children and inherit this. `identity: false` leaves that file out: a machine with no name and email.
// `launcher.gitEnv` is that git environment, for a spec that runs git itself and must see what the launcher sees.
// `stop()` then `start()` is quitting the app and opening it again: same folder, so what it stored is still there.
// `launcher.output()` is everything it has printed, for a spec that checks what reaches the log.
// `launcher.pid` and `launcher.token` are the running launcher's process id and its `X-Inspa-Token` (for a spec
// that calls its routes without a page); `launcher.signal("SIGHUP")` sends it a signal and waits for it to exit,
// for a spec that checks what the launcher leaves behind when it goes (#1570).
//
// e2e/launcher-helpers.test.mjs fails when a spec starts `inspa desktop` any other way.
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Locator, Page } from "@playwright/test";
import { cliBin, isWindows, killTree, product, removeDir } from "./helpers.js";

/**
 * How `stop()` quits the launcher (#491): resolve only when nothing it started still runs, so a `start()` after it
 * can reopen the same projects. The launcher's own stop closes its server, then its dev servers and clones, then gives
 * each project session up to 10 s and 2 s more after a SIGKILL (packages/cli/src/launcher/session.ts), so it gets 20 s
 * before its group is SIGKILLed; it usually exits long before. The sessions lead process groups of their own, out of
 * reach of that SIGKILL, so they are waited for too: a session orphaned that way stops itself through its stdin
 * lifeline (forced at 15 s, owned.ts) while it still holds its project's `.inspa/lock`, and a reopen hit that lock.
 */
const STOP = { graceMs: 20_000, descendants: true, descendantsMs: 20_000 } as const;

export const E2E_GIT_NAME = "Inspa E2E";
export const E2E_GIT_EMAIL = "e2e@inspa.invalid";

export interface LauncherOptions {
  /** Extra environment for the launcher (and the projects it opens); `undefined` removes a variable. */
  env?: Record<string, string | undefined>;
  /** Run plain `inspa` in this project folder, as in a terminal, instead of `inspa desktop`. */
  project?: string;
  /** Give git a name and email (default true). False is a machine that has none. */
  identity?: boolean;
  /**
   * Run a built desktop bundle's runtime instead of this repo's Node and CLI (#1530): `node` and `cli` the way the
   * Tauri shell finds them (apps/desktop/src-tauri/src/launcher.rs, `Runtime::locate`), and `bin` its
   * `INSPA_BUNDLED_BIN`. See {@link desktopBundleRuntime}.
   */
  runtime?: { node: string; cli: string; bin?: string };
}

/**
 * The runtime of a built desktop bundle's resources folder (`apps/desktop/src-tauri/resources`, written by
 * apps/desktop/scripts/bundle-runtime.mjs), laid out as the Tauri shell reads it: `runtime/bin/node` (Windows:
 * `runtime/node.exe`) and `app/node_modules/inspa/bin/inspa.js`.
 */
export function desktopBundleRuntime(resources: string): { node: string; cli: string; bin: string } {
  const bin = isWindows ? join(resources, "runtime") : join(resources, "runtime", "bin");
  return { node: join(bin, isWindows ? "node.exe" : "node"), cli: join(resources, "app", "node_modules", "inspa", "bin", "inspa.js"), bin };
}

export interface E2eLauncher {
  /** The launcher's page, e.g. `http://127.0.0.1:51234/`. Changes when it is started again. */
  url: string;
  /** The running launcher's process id. Changes when it is started again. */
  pid: number;
  /** Its token, sent as `X-Inspa-Token` by code that is not its page. Changes when it is started again. */
  token: string;
  /** This launcher's own folder; `close()` removes it. */
  home: string;
  /** Its `INSPA_CONFIG_DIR`. */
  configDir: string;
  /** The git environment it runs with (`GIT_CONFIG_GLOBAL`, `GIT_CONFIG_NOSYSTEM`). */
  gitEnv: { GIT_CONFIG_GLOBAL: string; GIT_CONFIG_NOSYSTEM: string };
  /** Everything the launcher and the projects it started have printed so far (stdout and stderr), over every start. */
  output(): string;
  /** Send the launcher a signal (the way a terminal or the desktop app ends it) and resolve once it has exited. */
  signal(signal: NodeJS.Signals): Promise<void>;
  /** Quit the launcher and every project it opened; resolves once none of them runs. Its folder stays, for `start()`. */
  stop(): Promise<void>;
  /** Start it again on the same folder; resolves with the new URL. */
  start(): Promise<string>;
  /** Quit it and remove its folder. */
  close(): Promise<void>;
}

/** Start `inspa desktop` on a fresh folder of its own and resolve once it prints its URL. */
export async function startLauncher(opts: LauncherOptions = {}): Promise<E2eLauncher> {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "inspa-launcher-e2e-")));
  const configDir = join(home, "config");
  mkdirSync(configDir);
  const gitEnv = { GIT_CONFIG_GLOBAL: join(home, "gitconfig"), GIT_CONFIG_NOSYSTEM: "1" };
  if (opts.identity !== false) writeFileSync(gitEnv.GIT_CONFIG_GLOBAL, `[user]\n\tname = ${E2E_GIT_NAME}\n\temail = ${E2E_GIT_EMAIL}\n`);
  let child: ChildProcess | undefined;
  let printed = "";

  const launcher: E2eLauncher = {
    url: "",
    pid: 0,
    token: "",
    home,
    configDir,
    gitEnv,
    output: () => printed,
    async signal(signal) {
      const running = child;
      if (!running || running.pid === undefined || running.exitCode !== null || running.signalCode !== null) return;
      const exited = new Promise<void>((resolve) => running.once("exit", () => resolve()));
      process.kill(running.pid, signal);
      await exited;
    },
    async stop() {
      if (child) await killTree(child, STOP);
      child = undefined;
    },
    async start() {
      await launcher.stop();
      let log = "";
      const started = spawn(
        opts.runtime?.node ?? process.execPath,
        [opts.runtime?.cli ?? cliBin, ...(opts.project ? [] : ["desktop", "--json"]), "--port", "0", "--no-open"],
        {
          cwd: opts.project ?? product,
          // The fake agent and no screenshot browser, for the launcher and the projects it opens. A git identity given
          // through the environment would win over the config file, so none is passed on.
          env: {
            ...process.env,
            GIT_AUTHOR_NAME: undefined,
            GIT_AUTHOR_EMAIL: undefined,
            GIT_COMMITTER_NAME: undefined,
            GIT_COMMITTER_EMAIL: undefined,
            INSPA_AGENT: "fake",
            NO_COLOR: "1",
            FORCE_COLOR: "0",
            INSPA_SKIP_BROWSER_CHECK: "1",
            ...(opts.runtime?.bin ? { INSPA_BUNDLED_BIN: opts.runtime.bin } : {}),
            ...opts.env,
            ...gitEnv,
            INSPA_CONFIG_DIR: configDir,
          },
          stdio: ["ignore", "pipe", "pipe"],
          detached: !isWindows,
          windowsHide: true,
        },
      );
      child = started;
      const told = await new Promise<{ url: string; token?: string; pid?: number }>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`inspa desktop did not start in 60s:\n${log}`)), 60_000);
        const onData = (buf: Buffer) => {
          log += buf.toString();
          printed += buf.toString();
          // Plain `inspa` prints the address in a sentence; `inspa desktop --json` a line of JSON.
          const line = opts.project
            ? log.match(/http:\/\/\S+(?=\s)/)?.[0].replace(/.*/, (url) => JSON.stringify({ url }))
            : log.split("\n").find((l) => l.startsWith("{") && l.includes('"url"'));
          if (!line) return;
          clearTimeout(timer);
          resolve(JSON.parse(line) as { url: string; token?: string; pid?: number });
        };
        started.stdout!.on("data", onData);
        started.stderr!.on("data", onData);
        started.once("exit", (code) => {
          clearTimeout(timer);
          reject(new Error(`inspa desktop exited (code ${code}) before starting:\n${log}`));
        });
      });
      launcher.url = told.url;
      launcher.token = told.token ?? "";
      launcher.pid = told.pid ?? started.pid ?? 0;
      return launcher.url;
    },
    async close() {
      await launcher.stop();
      await removeDir(home);
    },
  };
  try {
    await launcher.start();
  } catch (e) {
    await launcher.close();
    throw e;
  }
  return launcher;
}

/** Home › Open a project, with the folder typed. */
export async function openFolder(page: Page, folder: string): Promise<void> {
  await page.getByRole("button", { name: "Open a project" }).click();
  await page.getByLabel("Its folder").fill(folder);
  await page.keyboard.press("Enter");
}

/** The canvas in the tab in front of Inspa's window, once there is one. */
export const tabInFront = (page: Page): Locator => page.locator('[data-testid="tab-frame"][data-active]');

/**
 * Wait for a project's canvas to open in a tab, then load that canvas as the page itself: an editor works the same
 * alone, and a spec about the canvas then drives one page. Tabs themselves are e2e/tabs.spec.ts.
 */
export async function toCanvas(page: Page, timeout = 180_000): Promise<string> {
  const src = await tabInFront(page).getAttribute("src", { timeout });
  const url = new URL(src!);
  url.searchParams.delete("tab");
  await page.goto(url.toString(), { waitUntil: "commit" });
  return url.toString();
}

/** The step the opening dialog is on. */
export const currentStep = (page: Page): Locator => page.getByTestId("launcher-setup").locator('li[aria-current="step"]');
