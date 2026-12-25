import { spawn } from "node:child_process";
import { openNote, renderOpenNote } from "./support-note.js";
import { acquireProjectLock, EditHistory, getFreePort, ProjectLockedError, type DesignInfo, type ProjectLock } from "@inspa/core";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { totalmem } from "node:os";
import { dirname, join, resolve as resolvePath } from "node:path";
import { fileURLToPath } from "node:url";
import { doctor, doctorTimings, type DoctorOptions } from "./doctor.js";
import { askYesNo, runInit } from "./init.js";
import { runCheck } from "./check.js";
import { runLogin, runLogout, runWhoami, type CloudDeps } from "./cloud-auth.js";
import { runRemovedProjectHosting } from "./no-project-hosting.js";
import { clearsCrashOnFileChange, openApp, readCaFile, type OpenedApp } from "./app-proxy.js";
import { nodeDetectFs, portArgs } from "./detect/index.js";
import { parseArgs, UsageError, type CliOptions } from "./args.js";
import { onExitSignal } from "./attach/cleanup.js";
import { frameUpdatesFor, hasNodeModules } from "./attach/frame-updates.js";
import { createLocalFrame } from "./attach/local-frame.js";
import { ConnectError, planDevServer, type ConnectDeps, type ConnectedDevServer, type DevServerPlan } from "./attach/connect.js";
import { findViteConfig, type DevServer } from "./devserver.js";
import { listenToViteHmr } from "./vite-hmr-listener.js";
import { createVariantsApi } from "./api.js";
import { createSessionState, type SessionState } from "./session-state.js";
import { publishStepEvents } from "./session-events.js";
import { createEventBus } from "./event-bus.js";
import { configSignInRoutes, createFrameStatus, probeTcp } from "./frame-status.js";
import { createFrameStatusApi } from "./frame-status-api.js";
import { createFrameStatesApi } from "./frame-states-api.js";
import { createStateThumbs } from "./frame-state-thumbs.js";
import { createAppControlApi } from "./app-control-api.js";
import { closeCheckRenderBrowser } from "./check-render.js";
import { createAgentAsksApi } from "./agent-asks-api.js";
import { createDesignsApi } from "./designs-api.js";
import { httpProbe } from "./attach/probe.js";
import { startDevServer } from "./attach/start.js";
import { Thread } from "./thread.js";
import { createBranchApi } from "./branch-api.js";
import { createDataApi, editAgentOf } from "./data-api.js";
import { createFixturesApi } from "./fixtures-api.js";
import { createContextApi } from "./context-api.js";
import { handleHomeApi } from "./home-api.js";
import { createDataFixtureApi } from "./data-fixture-api.js";
import { createDataStateApi } from "./data-state-api.js";
import { createSampleDataApi } from "./sample-data-api.js";
import { createHmrEvents } from "./hmr-events.js";
import { startInspaServer, type InspaServer } from "./server.js";
import { writeServerInfo } from "./selection-api.js";
import type { EditApiOptions } from "./edit-api.js";
import { startSetup, type SetupOptions } from "./setup.js";
import { isStaticProject } from "./static/project.js";
import { startStaticServer } from "./static/server.js";
import type { DesktopDeps } from "./launcher/index.js";
import { askLine, devStartFor, pickApp, PickError } from "./workspace/pick.js";

// Re-exports: one line per module, sorted by path. Insert new ones in sorted position.
export {
  ConnectError,
  planDevServer,
  type ConnectDeps,
  type ConnectedDevServer,
  type ConnectOptions,
  type DevServerPlan,
} from "./attach/connect.js";
export {
  chooseAppProxy,
  openApp,
  pluginConfigured,
  type AppProxyChoice,
  type OpenAppOptions,
  type OpenedApp,
} from "./app-proxy.js";
export {
  DEFAULT_PORT,
  parseArgs,
  UsageError,
  type CliOptions,
} from "./args.js";
export {
  CHECK_HELP,
  formatJson,
  formatMarkdown,
  formatText,
  parseCheckArgs,
  runCheck,
  runCheckReport,
  type CheckFinding,
  type CheckOptions,
  type CheckReport,
} from "./check.js";
export {
  configDir,
  credentialsPath,
  DEFAULT_CLOUD_URL,
  LOGIN_HELP,
  LOGOUT_HELP,
  parseCloudArgs,
  readCredentials,
  runLogin,
  runLogout,
  runWhoami,
  WHOAMI_HELP,
  type CloudArgs,
  type CloudDeps,
  type Credentials,
} from "./cloud-auth.js";
export { detectFramework, findNextConfig, findViteConfig, type DevServer, type Framework } from "./devserver.js";
export { doctor, formatResults, type DoctorOptions } from "./doctor.js";
export {
  createEditApi,
  parseEditRequest,
  NDJSON,
  type EditApiOptions,
} from "./edit-api.js";
export { readTokens, startInspaServer, type InspaServer } from "./server.js";
export {
  startSetup,
  type BrowserProbe,
  type Setup,
  type SetupInfo,
  type SetupOptions,
} from "./setup.js";

export const HELP = `Usage: inspa [options]
       inspa canvas [options]
       inspa init [--dry-run] [--yes] [--agent [claude|cursor|codex]] [--write-agents-md] [--remove]
       inspa doctor [--app <name|path>] [--json] [--deep] [--fail-on error|warn|never] | doctor --timings
       inspa mcp [--root <dir>] [--tools <a,b>]
       inspa where [--json]
       inspa check [--base <ref>] [--format text|json|markdown] [--fail-on error|warn|never]
       inspa login [--cloud <url>] | logout | whoami
       inspa desktop [--port <port>] [--no-open] [--json]
       inspa open <github pull request url> [--port <port>] [--no-open]
       inspa handoff "<title>" [--to owner/repo] [--draft-pr] [--dry-run]
       inspa export --zip [<out.zip>] [--web-components]
       inspa fixtures import <file.har> [--name <name>] [--origin <url>] | fixtures export-msw [--name <name>] [--out <file>]
       inspa eval [--agent fake|claude|openai|cursor] [--fake-mode <mode>] [--out <dir>] [--baseline <file>]  (inspa eval --help)
       inspa eval compare <runA> <runB> [--json]  (two eval runs side by side; exit 1 on a landed or typecheck regression)

Opens Inspa's Home, your projects, on http://127.0.0.1:4400 in your browser. Run it anywhere;
from your app's folder that project comes first in the list, one click from its canvas.
React apps (Vite, Next.js and other common setups are detected) and folders of HTML and CSS
(an index.html, no build step) open. In a monorepo, run it from an app's folder, or from
anywhere else in the repo to choose one of its apps (--app names it up front).
Opening a project attaches to your dev server when it is already running and leaves it running
on exit; otherwise it starts it with your project's own dev script and package manager, and
stops it on exit. --url names the dev server yourself.

Commands:
  canvas         Serve this folder's canvas alone, without Home: what Home runs for a project you open.
                 It takes the options below
  init           Optional fallback: add Inspa's build plugin to this project's build config,
                 for setups where Inspa can't find an element's source file without it.
                 The change is shown as a diff and confirmed first: --yes skips the question,
                 --dry-run only shows the diff (exit 1 if there is a change to make).
                 --agent claude|cursor|codex also connects Inspa's MCP server to your coding
                 agent (.mcp.json + skill, .cursor/mcp.json + rule, or prints codex's config.toml
                 snippet; --write-agents-md adds codex guidance to AGENTS.md) and installs its
                 hooks and skills: edits stay inside the project, no installs or dev-server
                 restarts, the edited file is formatted, and Design Check findings on the lines
                 just changed go back to the agent. --agent alone sets up every agent found here.
                 The changes are shown as a diff and confirmed first (--yes skips the question);
                 --remove takes it all out. Safe to re-run.
  doctor         Check this computer and the project in this folder: Node, package manager,
                 dependencies, framework and whether Inspa supports it, the dev script and port,
                 git, gh and your agents; one line each with the fix. Reads files only
                 (--deep also starts the dev server; --json for scripts; --timings instead
                 prints how long the last 20 edits took and where the time went)
  mcp            Start an MCP server over stdio so your coding agent (Claude Code, Cursor,
                 Codex) can ask Inspa where an element lives in source (--root <dir>
                 for a project other than this folder)
  where          How the inspa command is reached on this computer: shim (on PATH), npx
                 (this project only) or none, with the line that runs it (--json for scripts)
  check          Design Check: flag hard-coded colours/spacing on added lines that bypass your
                 design tokens (inspa check --help for options)
  login          Sign this computer in to Inspa Cloud in your browser (inspa login --help)
  logout         Revoke this computer's Inspa Cloud token and delete it
  whoami         Show the Inspa Cloud account and workspaces you are signed in as
  desktop        Start the launcher the Inspa desktop app uses: a local server that runs
                 without a project and opens projects on request (inspa desktop --help)
  handoff        In an HTML/CSS project: write a hand-off package (spec, screenshots, token diff,
                 components), commit it, and open an issue or a draft PR in the engineers'
                 repository with your gh (inspa handoff --help)
  export         In an HTML/CSS project: write the site as a zip that opens from any static host,
                 next to this folder unless you name the file (inspa export --help)
  open           Open a GitHub pull request's branch in Inspa: the launcher shows who made it and
                 where it comes from, and once you confirm, gets the branch, installs and opens the
                 editor (inspa open --help)

Options:
      --url <url>    Use the dev server at this address: nothing is detected or started
      --app <name|path>
                     In a monorepo, the app to open, by package name or folder. Without it,
                     Inspa uses the app you are in, or asks (and offers the last one chosen)
  -p, --port <port>  Port for the Inspa UI (default 4400; the next free port if busy)
      --no-open      Don't open the browser, just print the URL
      --proxy        Open your app through Inspa's local proxy, which adds the overlay to the
                     page (the default when the project's config has no Inspa plugin)
      --no-proxy     Open your app directly (the default when the config has the Inspa plugin)
      --keep-headers Through the proxy, pass your app's X-Frame-Options and Content-Security-Policy
                     unchanged (by default the proxy relaxes them just enough for the canvas)
      --fixtures <off|record|replay|fallback>
                     Through the proxy, record your app's API answers into inspa/fixtures/, answer
                     from them with no backend (replay), or only when the backend is down (fallback).
                     Default off; recorded data stays on this machine unless you commit it
      --fixtures-name <name>
                     The fixtures file to use, inspa/fixtures/<name>.json (default: default)
      --ca <file>    With an https: --url signed by your company's own CA: the CA's certificate
                     (PEM or DER), trusted besides the system's CAs (instead of NODE_EXTRA_CA_CERTS)
  -v, --version      Print the Inspa version
  -h, --help         Show this help
`;

export const DOCTOR_HELP = `Usage: inspa doctor [--app <name|path>] [--json] [--deep] [--fail-on error|warn|never]
       inspa doctor --timings

Check this computer and the project in this folder, one line each, with the fix for what isn't
right: Node, the package manager and installed dependencies, the framework, bundler and React
version and whether Inspa supports them with and without its plugin, the dev script and its port,
in a monorepo the app inspa would open, Inspa's packages, what could keep the canvas blank, git
and hand-off, gh, and your agents and their sign-in.
It only reads files and asks who holds the dev port: nothing is installed, started or written,
and every command it runs gets at most 1.5 s (3 s for the whole run).
Exits 1 when a line is a problem (✗); warnings (!) do not fail it.

Options:
  --app <name|path>  In a monorepo, the app to check (as \`inspa --app\`)
  --json             Print the checks as JSON (see https://inspa.app/docs/cli.html) instead of the checklist
  --deep             Also start the screenshot browser (downloading it once if needed) and your
                     dev server, then stop them, to prove they work. Slower.
  --fail-on error|warn|never
                     Exit 1 on a problem (error, the default), also on a warning (warn), or never
  --timings          Print how long the last 20 edits in this project took and where the time went
                     (start, reading, writing, reload), instead of the checklist.
`;

/** Read this package's version from its package.json. */
export function getVersion(): string {
  const pkgUrl = new URL("../package.json", import.meta.url);
  const pkg = JSON.parse(readFileSync(pkgUrl, "utf8")) as { version: string };
  return pkg.version;
}

export interface CliIO {
  out: (text: string) => void;
  err: (text: string) => void;
  /** True when stdout is a terminal that can show colours. */
  color?: boolean;
}

export interface RunOptions {
  /** Overrides for `inspa doctor` (tests inject fake deps). */
  doctor?: DoctorOptions;
  /** Overrides for `inspa login|logout|whoami` (tests inject fetch, sleep, env). */
  cloud?: CloudDeps;
  /** Answers `inspa init`'s "Write this change?" and `--agent`'s "Write these files?" (tests inject it; default: ask in a terminal). */
  confirm?: (question: string) => Promise<boolean>;
  /** Answers "Which app?" in a monorepo with several apps (tests inject it; default: ask in a terminal, else fail with the list). */
  askApp?: (question: string) => Promise<string>;
  /** Where the last app chosen per workspace is remembered (tests inject it; default: the per-user config folder). */
  rememberedAppsFile?: string;
  /** Home's browser opener and start hook (tests stop it through them). */
  home?: DesktopDeps;
}

/** Locate the built @inspa/ui (its dist/ folder). INSPA_UI_DIR overrides. */
export function findUiDir(): string {
  if (process.env.INSPA_UI_DIR) return process.env.INSPA_UI_DIR;
  try {
    const pkg = createRequire(import.meta.url).resolve("@inspa/ui/package.json");
    return join(dirname(pkg), "dist");
  } catch {
    // Fall back to the monorepo layout: packages/cli/dist -> packages/ui/dist.
    return join(dirname(fileURLToPath(import.meta.url)), "..", "..", "ui", "dist");
  }
}

export interface StartOptions extends CliOptions {
  cwd: string;
  uiDir?: string;
  /** Opens a URL in the browser; defaults to the platform opener. */
  openBrowser?: (url: string) => void;
  devTimeoutMs?: number;
  /** Overrides for the edit API (tests inject an agent). The root is always `cwd`. */
  edit?: Omit<EditApiOptions, "root">;
  /** Overrides for the startup sign-in / screenshot-browser check (tests inject stubs). */
  setup?: Omit<SetupOptions, "out">;
  /** Overrides for finding or starting the dev server (tests inject detection). See ./attach/connect.ts. */
  devServer?: ConnectDeps;
  /** `cwd` is this design's worktree: its daemon runs inside the project's (./designs-api.ts). */
  design?: DesignInfo;
  /** The port of the window that shows this design's pages: the project's, whose daemon this one runs inside. */
  windowPort?: () => number | undefined;
  /** A design's daemon shares the project's chats: they are saved under the user's folder, not in the worktree. */
  chats?: Thread;
}

/** A design's dev server: always its own, on a free port. The project's may be running, and looks the same from outside. */
const designDevServer: ConnectDeps = {
  find: () => Promise.resolve({ server: null, reason: "a design has its own server", checked: [] }),
  starting: () => Promise.resolve([]),
  silent: () => Promise.resolve([]),
  start: async (project, o) => {
    const port = o?.ports?.[0] ?? (await getFreePort());
    return startDevServer(
      // npm finds the project's own tools in the folders above the worktree; pnpm and yarn look in the worktree only.
      { ...project, packageManager: "npm" },
      { ...o, probe: httpProbe, ports: [port], env: { PORT: String(port) }, args: portArgs(project, String(port), nodeDetectFs) },
    );
  },
};

export interface Session {
  url: string;
  appUrl: string;
  inspa: InspaServer;
  /** The dev server Inspa started. Undefined when it attached to one (found running, or `--url`). */
  dev?: DevServer;
  /** How the dev server was reached. */
  devServer: ConnectedDevServer["how"];
  /** The design session's History. */
  session: SessionState;
  /** Stop the Inspa server and the dev server Inspa started. A server it attached to keeps running. */
  stop: () => Promise<void>;
}

export class CliError extends Error {}

/** Open `url` in the default browser without blocking or failing loudly. */
export function openBrowser(url: string): void {
  const [cmd, args] =
    process.platform === "darwin" ? ["open", [url]] : process.platform === "win32" ? ["cmd", ["/c", "start", '""', url]] : ["xdg-open", [url]];
  try {
    const child = spawn(cmd, args, {
      stdio: "ignore",
      detached: true,
      windowsHide: true,
    });
    child.on("error", () => {});
    child.unref();
  } catch {
    /* no browser available; the URL is printed anyway */
  }
}

/** Attach to (or start) the dev server and start the Inspa server. */
export async function start(opts: StartOptions, io: CliIO): Promise<Session> {
  // An HTML/CSS project (the HTML/CSS workflow docs page): Inspa serves the folder itself, and the proxy adds the overlay.
  if (!opts.url && isStaticProject(opts.cwd)) {
    const served = await startStaticServer({ root: opts.cwd });
    io.out(`Serving this HTML/CSS project at ${served.url} (live reload on)\n`);
    try {
      const session = await start({ ...opts, url: served.url, proxy: opts.proxy ?? true }, io);
      const stop = session.stop;
      return { ...session, stop: () => stop().then(() => served.close()) };
    } catch (e) {
      await served.close();
      throw e;
    }
  }
  // `--ca <file>` (#851): read and checked before anything starts, so a wrong path fails with nothing to undo.
  let ca: string | undefined;
  if (opts.ca !== undefined) {
    try {
      const read = readCaFile(resolvePath(opts.cwd, opts.ca));
      ca = read.pem;
      io.out(`Trusting the CA ${read.subject} (--ca) for ${opts.url ?? "the app"}\n`);
    } catch (e) {
      throw new CliError((e as Error).message);
    }
  }
  // Which dev server, and whose it is (#1428): `--url`, one found running, or one started here. ./attach/connect.ts.
  let plan: DevServerPlan;
  try {
    plan = planDevServer({
      ...opts.devServer,
      cwd: opts.cwd,
      url: opts.url,
      out: io.out,
      timeoutMs: opts.devTimeoutMs,
    });
  } catch (e) {
    if (e instanceof ConnectError) throw new CliError(e.message);
    throw e;
  }
  // What the support matrix says about this stack, when it is not plain "supported" (#1532): the launcher answers the same note.
  const note = plan.project.framework === "unknown" ? null : openNote(plan.project.dir);
  if (note) io.out(renderOpenNote(note));
  const uiDir = opts.uiDir ?? findUiDir();
  if (!existsSync(join(uiDir, "index.html"))) {
    throw new CliError(`The Inspa UI isn't built (no ${join(uiDir, "index.html")}). Run \`npm run build\` in the Inspa folder first.`);
  }

  // One Inspa per project: two would let two agents edit the same files at once.
  let lock: ProjectLock;
  try {
    lock = await acquireProjectLock(opts.cwd);
  } catch (e) {
    if (e instanceof ProjectLockedError) throw new CliError(e.message);
    throw e;
  }
  const releaseOnExit = () => lock.release();
  process.once("exit", releaseOnExit);
  const unlock = () => {
    process.off("exit", releaseOnExit);
    lock.release();
  };

  let connected: ConnectedDevServer;
  try {
    connected = await plan.connect();
  } catch (e) {
    unlock();
    throw new CliError((e as Error).message);
  }
  // Only a server Inspa started is ever stopped: `dev` stays undefined for one it attached to.
  let dev: DevServer | undefined = connected.started;
  // How the dev server inspa started last exited on its own (#1356); a stop inspa asked for (restart, quit) is not one.
  let devExit: { code: number | null; signal: string | null; at: string } | undefined;
  const stopped = new WeakSet<DevServer>();
  const stopDev = async () => {
    if (!dev) return;
    stopped.add(dev);
    await dev.stop();
  };
  const watchDev = (d: DevServer | undefined) =>
    d?.child.once("exit", (code, signal) => {
      if (stopped.has(d) || d !== dev) return;
      devExit = { code, signal, at: new Date().toISOString() };
      io.err(
        `inspa: your dev server exited (${code !== null ? `code ${code}` : `signal ${signal}`}). Inspa keeps running: Restart app in the editor starts it again.\n`,
      );
    });
  watchDev(dev);
  let appUrl = connected.url;
  // A deployed preview (`--url https://…` in a clone, #851): edits are written to the clone, and the frame shows them
  // after the preview is deployed again, or the clone could run a local dev server. Said once here and in /api/config.
  const frameUpdates = frameUpdatesFor({
    url: connected.url,
    how: connected.how,
    project: plan.project,
    hasNodeModules: hasNodeModules(opts.cwd),
  });
  if (frameUpdates) io.out(`${frameUpdates.message}\n`);
  // The event socket (#12): History's steps and moves, and frame status (FR-8), are published on the bus the server
  // sends from.
  const events = createEventBus();
  // Frame status (FR-8, ./frame-status.ts): sign-in redirects, the app stopping and build errors, from what the app's
  // proxy sees. `takenAt` comes from the server's canvas shots once it is up.
  const late: { inspa?: InspaServer } = {};
  const devUrl = appUrl;
  const frameStatus = createFrameStatus({
    events,
    root: opts.cwd,
    takenAt: (route) => late.inspa?.shotTakenAt(route),
    probe: () => probeTcp(devUrl),
    // The app's own sign-in pages, `signInRoutes` in inspa.config.json.
    signInRoutes: configSignInRoutes(opts.cwd, (message) => io.out(`Frame status: ${message}; using the default sign-in routes.\n`)),
  });
  const hmrEvents = createHmrEvents({ events, root: opts.cwd });
  // Zero-config (#1424): without the Inspa plugin in the config, the app (and every option /
  // compare dev server) is opened through the local proxy. The rule and the flags: ./app-proxy.ts.
  let app: OpenedApp;
  try {
    app = await openApp({
      cwd: opts.cwd,
      devUrl: appUrl,
      proxy: opts.proxy,
      keepHeaders: opts.keepHeaders,
      fixtures: { mode: opts.fixtures, name: opts.fixturesName },
      ca,
      out: io.out,
      // Frame status, and `hmr.applied` from the dev server's hot updates (./hmr-events.ts).
      onAppSignal: (signal) => {
        frameStatus.signal(signal);
        hmrEvents.signal(signal);
      },
    });
  } catch (e) {
    frameStatus.close();
    await stopDev();
    unlock();
    throw new CliError((e as Error).message);
  }
  appUrl = app.url;
  // `via: "local"` (#851): the clone's own dev server starts on request (POST /api/frame-updates/local), never here.
  // Its proxy shares the app proxy's fixtures (#242), so its API calls record, replay and fall back as the preview's do.
  const localFrame = createLocalFrame({
    cwd: opts.cwd,
    frameUpdates,
    startDevServer: app.startLocalDevServer,
    out: io.out,
  });
  // With a build plugin (Vite, or Next with @inspa/next) and no proxy the daemon hears no hot-reload socket: a crash
  // is cleared when its file changes instead (the plugin's overlay posts the error again if the page still throws).
  // See ./frame-status.ts and clearsCrashOnFileChange in ./app-proxy.ts.
  const stopFileClearing = clearsCrashOnFileChange(opts.cwd, app.proxied)
    ? events.subscribe((frame) => {
        if (frame.event.type === "file.changed") frameStatus.filesChanged(frame.event.files);
      })
    : () => {};
  // Build broken (#1763): the daemon listens on a Vite dev server's hot-reload socket itself and reads it for the build
  // (./vite-hmr-listener.ts). Behind the proxy too: Vite says an error is fixed only to who is connected then, and with
  // no page open (a new project's empty canvas) nobody was, so the error stayed for good. It clears no crash: the
  // page's own hot updates do that.
  const viteHmr =
    (!app.proxied || connected.how !== "url") && findViteConfig(opts.cwd)
      ? listenToViteHmr({ devUrl, onSignal: (signal) => signal.kind === "hmr" && frameStatus.buildMessage(signal.via, signal.message) })
      : undefined;
  const stopCrashClearing = () => {
    stopFileClearing();
    viteHmr?.close();
  };

  // First run (#184): say up front if the agent isn't signed in, and find (or download,
  // once, in the background) the screenshot browser. Never blocks startup.
  const setup = startSetup({ ...opts.setup, out: io.out });
  // Variants (POST /api/variants) and handoff (POST /api/handoff) for the board view.
  // One design session (#204) for edits and continued options (#208).
  // Chain editing (#207): continued options are earlier steps for follow-up prompts too.
  // History (#205): the previous run's session is picked up again, and every move through
  // it rebuilds the chain-editing history.
  const history = new EditHistory();
  const session = createSessionState(opts.cwd, { history, events, ...(opts.design ? { baseRef: opts.design.baseRef } : {}) });
  // The chats of the designs (./chats.ts), under the project's own folder: prompt edits and sets of options are messages in them.
  const chats = opts.chats ?? new Thread(opts.cwd);
  const contextApi = createContextApi(opts.cwd, chats);
  const stopStepEvents = publishStepEvents(events, opts.cwd);
  // Visual compare (#214): screenshot the app before and after each prompt step.
  const shots = { url: appUrl };
  // Create PR rebuilds the design-system site from the tokens (#1509).
  const variantsApi = createVariantsApi({
    root: opts.cwd,
    beforeUrl: appUrl,
    session,
    history,
    chats,
    optionShots: {},
    events,
    ...(opts.design ? { baseRef: opts.design.baseRef } : {}),
    ...(app.startDevServer ? { startDevServer: app.startDevServer } : {}),
  });
  // Frame status (FR-8): the state the events left, and the editor's crash reports (./frame-status-api.ts).
  const frameStatusApi = createFrameStatusApi(frameStatus);
  // Frame states (FR-3, FR-10, #440): each frame's states, its pins (./frame-states-api.ts).
  // State thumbnails (#1456): rendered through the server's canvas shots once it is up, again after a landed edit.
  const stateThumbs = createStateThumbs({
    shots: () => late.inspa?.shots,
    events,
    onReady: (frameId) => void frameStatesApi.thumbsReady(frameId),
  });
  const frameStatesApi = createFrameStatesApi({
    root: opts.cwd,
    events,
    thumbs: stateThumbs,
  });
  // @agent asks, the Comments panel's "proposed runs" (E13 PP-7, ./agent-asks-api.ts).
  const agentAsksApi = createAgentAsksApi(opts.cwd, async () => session.current());
  const branchApi = createBranchApi(opts.cwd);
  // Start / Restart app (SH-10): only a dev server Inspa started itself (./app-control-api.ts).
  // The app's dev server exiting on its own (#1356, V3-11 SF-8) no longer stops inspa: it says so here and in
  // `GET /api/app/status`, and the editor shows the error banner whose Restart app starts it again.
  const running = () => !!dev && dev.child.exitCode === null && dev.child.signalCode === null;
  const appControlApi = createAppControlApi({
    managed: () => connected.how === "started",
    running,
    start: async (restart) => {
      if (restart || !dev || !running()) await stopDev();
      else return dev.url;
      // The proxy, the frames and the screenshots all keep the address the app had.
      const again = await plan.connect(Number(new URL(devUrl).port) || undefined);
      if (new URL(again.url).port !== new URL(devUrl).port) {
        await again.stop();
        throw new Error(`Another program now uses the app's address, ${devUrl}. Close it, or close the project and open it again.`);
      }
      dev = again.started;
      devExit = undefined;
      frameStatus.restarted();
      watchDev(dev);
      return again.url;
    },
    status: async () => {
      const managed = connected.how === "started";
      // A server inspa attached to is not its child: it is up when something answers at its address.
      const up = managed ? running() : await probeTcp(connected.url);
      return {
        state: up ? "running" : "stopped",
        managed,
        url: dev?.url ?? connected.url,
        ...(devExit && !up ? { exit: devExit } : {}),
      };
    },
  });
  // Fixtures (#242): record, replay or fall back to inspa/fixtures/ through the app's proxy (./fixtures-api.ts).
  const fixturesApi = createFixturesApi({
    root: opts.cwd,
    control: () => app.fixtures,
  });
  const dataFixtureApi = createDataFixtureApi({ root: opts.cwd });
  const dataStateApi = createDataStateApi({ root: opts.cwd });
  const sampleDataApi = createSampleDataApi({
    root: opts.cwd,
    appUrl: () => devUrl,
    agent: () => (opts.edit?.agent ? (typeof opts.edit.agent === "function" ? opts.edit.agent() : opts.edit.agent) : editAgentOf(opts.cwd)),
  });
  // DA-4: sample data for the fixtures, from the repo's mocks or one run of the designer's agent (./data-api.ts).
  const dataApi = createDataApi({
    root: opts.cwd,
    events,
    session,
    ...(opts.edit?.agent
      ? {
          agent: () => (typeof opts.edit?.agent === "function" ? opts.edit.agent() : (opts.edit?.agent ?? null)),
        }
      : {}),
  });
  const designs = opts.design
    ? undefined
    : createDesignsApi({
        root: opts.cwd,
        originalUrl: () => appUrl,
        // Next.js builds a page when it is first asked for, which takes a large app many seconds. A second dev server
        // while someone only looks around is too much for a small computer.
        ahead: plan.project.framework === "next" && totalmem() > 7 * 1024 ** 3,
        original: session,
        removed: (s) => chats.deleteChatsOf(s.id),
        start: (s) =>
          start(
            {
              ...opts,
              cwd: s.root,
              url: undefined,
              port: 0,
              open: false,
              design: s.design!,
              windowPort: () => late.inspa?.port,
              chats,
              // An Nx target starts from the workspace's root, not from the design's folder.
              devServer: { ...designDevServer, cannotStart: "Designs need a dev script in the app's package.json, and this app has none." },
            },
            { ...io, out: () => {} },
          ),
      });
  let inspa: InspaServer;
  try {
    inspa = await startInspaServer({
      ...(designs ? { designs } : { nested: true }),
      ...(opts.design?.spare ? { spare: true } : {}),
      uiDir,
      appUrl,
      port: opts.port,
      // #1887: behind the proxy the app serves no component harness page, so the Library shows no previews.
      appProxied: app.proxied,
      edit: {
        root: opts.cwd,
        session,
        history,
        chats,
        shots,
        devUrl,
        events,
        // #444: the check pass runs after every run; INSPA_CHECK_PASS=0 turns it off.
        ...(process.env.INSPA_CHECK_PASS !== "0" ? { checkPass: true as const } : {}),
        ...opts.edit,
      },
      api: async (req, res) =>
        (await frameStatusApi(req, res)) ||
        (await frameStatesApi(req, res)) ||
        (await appControlApi(req, res)) ||
        (await agentAsksApi(req, res)) ||
        (await branchApi(req, res)) ||
        (await dataApi(req, res)) ||
        (await dataFixtureApi(req, res)) ||
        (await dataStateApi(req, res)) ||
        (await sampleDataApi(req, res)) ||
        (await fixturesApi(req, res)) ||
        handleHomeApi(req, res) ||
        (await contextApi(req, res)) ||
        (await localFrame.handle(req, res)) ||
        (await setup.handle(req, res)) ||
        variantsApi.handle(req, res),
      setup: setup.info,
      accounts: setup.accounts,
      ...(frameUpdates ? { frameUpdates: localFrame.frameUpdates } : {}),
      mainUrl: () => variantsApi.compareBase()?.url,
      // Option screenshots (#331): `GET /api/canvas/shot?option=<id>` shoots that option's own dev server.
      shotReplay: (id, outcome) => void frameStatesApi.replayed(id, outcome),
      shotOption: (id) => {
        const v = variantsApi.current().find((x) => x.id === id);
        return v ? { url: v.url, root: v.appDir } : undefined;
      },
      events,
    });
  } catch (e) {
    stopStepEvents();
    stopCrashClearing();
    stateThumbs.close();
    frameStatus.close();
    setup.close();
    await Promise.all([stopDev(), localFrame.close(), app.close()]);
    unlock();
    throw new CliError(`Could not start the Inspa server: ${(e as Error).message}`);
  }
  late.inspa = inspa;
  // #1448: from now on the proxied app's pages may be framed by this UI's origin only.
  const windowPort = opts.windowPort ? opts.windowPort() : inspa.port;
  if (windowPort) app.frameUi(windowPort);
  await lock.update({ port: inspa.port, url: inspa.url }).catch(() => undefined);
  // MCP discovery (#591): `.inspa/server.json` tells `get_selection` where this server is (and `record_step` its token, #990).
  const dropServerInfo = await writeServerInfo(opts.cwd, {
    url: inspa.url.replace(/\/$/, ""),
    appUrl: appUrl.replace(/\/$/, ""),
    pid: process.pid,
    token: inspa.token,
  }).catch(() => () => undefined);
  process.once("exit", dropServerInfo);
  if (inspa.port !== opts.port && opts.port !== 0) io.out(`Port ${opts.port} is busy, using ${inspa.port}.\n`);
  io.out(`\nInspa is running at ${inspa.url}\nPress Ctrl+C to stop.\n`);
  if (opts.open) (opts.openBrowser ?? openBrowser)(inspa.url);

  let stopping: Promise<void> | undefined;
  // Stopping (incl. Ctrl+C) also stops variant dev servers and removes unpicked worktrees/branches.
  const stop = () =>
    (stopping ??= Promise.all([
      designs?.close().then(closeCheckRenderBrowser),
      inspa.close(),
      stopDev(),
      variantsApi.close(),
      localFrame.close(),
      app.close(),
    ]).then(() => {
      stopStepEvents();
      stopCrashClearing();
      stateThumbs.close();
      frameStatus.close();
      process.off("exit", dropServerInfo);
      dropServerInfo();
      setup.close();
      unlock();
    }));
  return { url: inspa.url, appUrl, inspa, dev, devServer: connected.how, session, stop };
}

/**
 * Run the CLI. Resolves with the exit code: immediately for --help/--version/errors,
 * or after Ctrl+C (SIGINT/SIGTERM) or the dev server exiting when running.
 */
export async function run(argv: readonly string[], io: CliIO, cwd: string = process.cwd(), runOptions: RunOptions = {}): Promise<number> {
  if (argv[0] === "check") return runCheck(argv.slice(1), io, cwd);
  // HAR → inspa/fixtures/<name>.json (#242). Lazy, like the other one-off commands.
  if (argv[0] === "fixtures") return (await import("./fixtures-cli.js")).runFixtures(argv.slice(1), io, cwd);
  // Score an agent on the fixed task set (#1504, QH-2). Lazy: only an eval loads the runner.
  if (argv[0] === "eval") return (await import("./eval/run.js")).runEval(argv.slice(1), io, cwd);
  // How the inspa command is reached on this machine (ON-7b, #1671). Lazy, like the other one-off commands.
  if (argv[0] === "where") return (await import("./where.js")).runWhere(argv.slice(1), io, cwd);
  // The agent hooks `init --agent` installs (#1380). Lazy: only a hook run loads the module.
  if (argv[0] === "hook") return (await import("./agent-hooks.js")).runHook(argv.slice(1), io, cwd);
  // Inspa no longer hosts whole projects (https://inspa.app/docs/no-project-hosting.html): `inspa share <folder>` and `inspa pull` say so.
  if (argv[0] === "share") return runRemovedProjectHosting("share", io);
  if (argv[0] === "pull") return runRemovedProjectHosting("pull", io);
  if (argv[0] === "desktop") return (await import("./launcher/index.js")).runDesktop(argv.slice(1), io); // the desktop launcher (#1464)
  if (argv[0] === "handoff") return (await import("./static/handoff-cli.js")).runHandoff(argv.slice(1), io, cwd); // HTML/CSS hand-off (the HTML/CSS workflow docs page)
  if (argv[0] === "open") return (await import("./launcher/open-pr.js")).runOpen(argv.slice(1), io); // Open in Inspa (#1670)
  if (argv[0] === "login") return runLogin(argv.slice(1), io, { openBrowser, ...runOptions.cloud });
  if (argv[0] === "logout") return runLogout(argv.slice(1), io, runOptions.cloud);
  if (argv[0] === "whoami") return runWhoami(argv.slice(1), io, runOptions.cloud);
  let opts: CliOptions;
  try {
    opts = parseArgs(argv);
  } catch (e) {
    if (e instanceof UsageError) {
      io.err(`${e.message}\n\n${HELP}`);
      return 1;
    }
    throw e;
  }
  if (opts.version) {
    io.out(`${getVersion()}\n`);
    return 0;
  }
  if (opts.command === "doctor") {
    if (opts.help) {
      io.out(DOCTOR_HELP);
      return 0;
    }
    if (opts.timings) return doctorTimings(io, cwd);
    return doctor(io, {
      cwd,
      color: io.color ?? false,
      ...(opts.app === undefined ? {} : { app: opts.app }),
      ...(opts.deep ? { deep: true } : {}),
      ...(opts.json ? { json: true } : {}),
      ...(opts.failOn ? { failOn: opts.failOn } : {}),
      ...runOptions.doctor,
    });
  }
  if (opts.help) {
    io.out(HELP);
    return 0;
  }
  if (opts.command === "init") {
    return runInit(io, cwd, undefined, {
      agent: opts.agent,
      writeAgentsMd: opts.writeAgentsMd,
      remove: opts.remove,
      yes: opts.yes,
      dryRun: opts.dryRun,
      // Ask only in a terminal; anywhere else the plan is shown and --yes is needed.
      ...(runOptions.confirm ? { confirm: runOptions.confirm } : process.stdin.isTTY && process.stdout.isTTY ? { confirm: askYesNo } : {}),
    });
  }
  if (opts.command === "mcp") {
    // Lazy: the MCP SDK is only loaded for `inspa mcp`, so normal startup stays fast.
    const { runMcpServer } = await import("./mcp/server.js");
    const root = resolvePath(cwd, opts.root ?? ".");
    if (!existsSync(root)) {
      io.err(`inspa: --root ${opts.root} does not exist\n`);
      return 1;
    }
    // #556: claim_scope and the other coordination tools go to the daemon's run scheduler.
    return runMcpServer({
      root,
      version: getVersion(),
      log: io.err,
      ...(opts.tools ? { only: opts.tools } : { coordinationBridge: true }),
    });
  }

  let session: Session;
  try {
    if (opts.command !== "canvas") return await runHome(opts, io, cwd, runOptions);
    // Monorepos (#1440): the app's folder is the project root for everything below. ./workspace/pick.ts.
    const ask = runOptions.askApp ?? (process.stdin.isTTY && process.stdout.isTTY ? askLine : undefined);
    const picked = await pickApp({
      cwd,
      app: opts.app,
      ask,
      out: io.out,
      ...(runOptions.rememberedAppsFile ? { file: runOptions.rememberedAppsFile } : {}),
    });
    // A project with no dev script of its own (an Nx target): the workspace's own binary, or a plain reason why not.
    const devStart = devStartFor(picked);
    session = await start(
      {
        ...opts,
        // A relative --ca is where the person typed it, not in the app's folder `--app` may have picked.
        ...(opts.ca !== undefined ? { ca: resolvePath(cwd, opts.ca) } : {}),
        cwd: picked.dir,
        ...(devStart.run || devStart.cannotStart ? { devServer: devStart } : {}),
      },
      io,
    );
  } catch (e) {
    if (e instanceof CliError || e instanceof PickError) {
      io.err(`inspa: ${e.message}\n`);
      return 1;
    }
    throw e;
  }

  return new Promise<number>((resolve) => {
    let shuttingDown = false;
    const shutdown = (code: number) => {
      if (shuttingDown) return;
      shuttingDown = true;
      offSignals();
      void session.stop().then(() => resolve(code));
    };
    const onSignal = () => {
      try {
        io.out("\nStopping Inspa...\n");
      } catch {
        /* the terminal is gone (SIGHUP): stop all the same */
      }
      shutdown(0);
    };
    // Ctrl+C, kill, and a closed terminal window (SIGHUP, #1568): all stop the session the same way.
    // The dev server exiting on its own does not stop inspa (#1356): the editor shows it stopped, with Restart app.
    const offSignals = onExitSignal(onSignal);
  });
}

/** `inspa`: Home, with the project in this folder first. Nothing is started until it is opened there. */
async function runHome(opts: CliOptions, io: CliIO, cwd: string, runOptions: RunOptions): Promise<number> {
  const { serveHome } = await import("./launcher/index.js");
  const { projectFramework } = await import("./launcher/session.js");
  const ask = runOptions.askApp ?? (process.stdin.isTTY && process.stdout.isTTY ? askLine : undefined);
  let dir: string | undefined;
  try {
    dir = (await pickApp({ cwd, app: opts.app, ask, out: io.out, ...(runOptions.rememberedAppsFile ? { file: runOptions.rememberedAppsFile } : {}) })).dir;
  } catch (e) {
    // Home can still open another project. What the person named has to be right.
    if (!(e instanceof PickError) || opts.app !== undefined) throw e;
    io.out(`${e.message}\n`);
  }
  if (dir && !opts.url && projectFramework(dir) === "unknown") dir = undefined;
  const args = [
    ...(opts.proxy === undefined ? [] : [opts.proxy ? "--proxy" : "--no-proxy"]),
    ...(opts.keepHeaders ? ["--keep-headers"] : []),
    ...(opts.fixtures ? ["--fixtures", opts.fixtures] : []),
    ...(opts.fixturesName ? ["--fixtures-name", opts.fixturesName] : []),
  ];
  const project = dir
    ? { root: realpathSync(dir), args, ...(opts.url ? { url: opts.url } : {}), ...(opts.ca ? { ca: resolvePath(cwd, opts.ca) } : {}) }
    : undefined;
  return serveHome({ port: opts.port, open: opts.open, json: false, ...(project ? { project } : {}) }, io, runOptions.home);
}

export { createVariantsApi };
export {
  createSessionState,
  publicSession,
  publicSessionWithFiles,
  type SessionState,
} from "./session-state.js";
export type {
  HandoffFn,
  HandoffRequest,
  VariantsApi,
  VariantsApiOptions,
} from "./api.js";
