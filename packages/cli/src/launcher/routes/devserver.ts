/**
 * The project's dev server, run by the desktop app (#1480): Start, Stop, Restart, its status in one plain
 * sentence, and its output behind "Details". One dev server per project folder (devserver-manager.ts), kept
 * for as long as the launcher runs and stopped with it.
 *
 * Every route takes the project folder as `path` (a full path; the JSON body of a POST, the query of a GET)
 * and answers the project's {@link DevServerView}:
 *
 * - `GET  /api/launcher/devserver?path=`     the view. Without `path`: `{ servers: DevServerView[] }`, every
 *                                            dev server this launcher has been asked to run.
 * - `POST /api/launcher/devserver/start`     start it (no-op when it runs). Answers at once with `starting`;
 *                                            ask the view again for `running` or `crashed`.
 * - `POST /api/launcher/devserver/stop`      stop it and its whole process tree; answers once it is gone.
 * - `POST /api/launcher/devserver/restart`   stop, then start on the same port: the URL does not change.
 * - `GET  /api/launcher/devserver/logs?path=&after=`  `{ lines, next }`: the output after line number `after`
 *                                            (0 or absent: everything kept). Pass `next` as the next `after`.
 * - `POST /api/launcher/devserver/session`   make sure the dev server runs, then start the project's Inspa
 *                                            session attached to it (`inspa --url <managed url>`), so the
 *                                            editor never spawns a dev server of its own. Answers
 *                                            `{ editorUrl, server, note? }` (`note`: open.ts, #1532). A later `POST /api/launcher/open` for the
 *                                            same folder finds that session. When the editor fails to start
 *                                            and this app never had one, the app is stopped and forgotten
 *                                            (nothing is left running behind a failed open) and the reason
 *                                            ends with a sentence saying so.
 * - `POST /api/launcher/devserver/cancel`    an open that is under way was cancelled (#1570): stop the dev
 *                                            server and its whole process tree, and forget it, so the home
 *                                            lists no card for it. Answers once it is gone. When the
 *                                            project's editor session is open, or being opened, it does
 *                                            nothing: that app is in use. The page calls it only for a start
 *                                            it asked for itself, never for an app that already ran.
 *                                            `session: true` (#1484): the editor session a `/session` call
 *                                            of this launcher started, or is still starting, is stopped
 *                                            first, since the page that asked for it has gone; a session
 *                                            that was open before that call is never touched. `app: false`
 *                                            leaves the dev server itself (it ran before the open began).
 *
 * A crash is said in words a designer can act on: `reason` (what is wrong) and `fix` (what to do) come from
 * diagnose/ (#1446) when it recognises the output, else from the manager's own classification. Neither ever
 * quotes a raw line of output: the output can hold secrets the app printed, so it leaves this module only
 * through the logs route, for the Details view of the launcher's own page, and that route passes it
 * through the redactor first (diagnose/redact.ts, #1575: env file values, secrets of the environment,
 * tokens). It is never written to disk or sent anywhere else, and at most {@link MAX_LOG_LINES} lines of {@link MAX_LINE_CHARS} characters are kept
 * per project, in memory.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { ENV_TARGET } from "../env.js";
import { findRunningDevServer } from "../../attach/find.js";
import { detectProject, nodeDetectFs, portArgs } from "../../detect/index.js";
import { openNote } from "../../support-note.js";
import { createRedactor, diagnoseStartFailure, nodeProjectFiles } from "../../diagnose/index.js";
import { createDevServerManager, devCommand, type DevServerManager, type DevServerStatus } from "../devserver-manager.js";
import { detectPackageManager } from "../package-manager.js";
import { projectToolchain, toolchainView, type ToolchainView } from "../runtime.js";
import type { LauncherContext, LauncherRoute } from "../server.js";
import { checkProjectFolder, OpenError } from "../session.js";
import { isStaticProject } from "../../static/project.js";

/** Lines of output kept per project. */
export const MAX_LOG_LINES = 1000;
/** Characters of one line that are sent; the rest of a longer line is dropped. */
export const MAX_LINE_CHARS = 2000;

export interface DevServerView {
  /** The project folder (real path). */
  path: string;
  state: DevServerStatus["state"];
  /** Where the app answers. Set once a port is known, and the same across restarts. */
  url: string | null;
  /** crashed: what is wrong, in one sentence. */
  reason: string | null;
  /** crashed: what to do about it, when we know. */
  fix: string | null;
  /** The project's editor, when its Inspa session is open. */
  editorUrl: string | null;
  /** crashed because the app is missing settings (#1484): the launcher's env step is the place to give them. */
  needsSettings?: boolean;
  /** Which Node.js and package manager run the app, and a sentence when it is not what the project asks for (#1469). */
  toolchain?: ToolchainView;
}

interface Entry {
  root: string;
  manager: DevServerManager;
  /** The address of a dev server the person already had running for this folder: used, never stopped. */
  found: string | null;
  /** Lines ever printed: the cursor of the logs route (the manager keeps only the last ones). */
  total: number;
  crash: { reason: string; fix: string | null; needsSettings?: boolean } | null;
  /** `/session` calls that are starting the project's editor on this dev server right now. */
  opening: number;
  /** A cancelled open is being stopped (#1570): not listed, and forgotten once it is gone. */
  leaving: boolean;
  /** The project's editor has been opened on this dev server at least once: the app is the person's, not a start under way. */
  attached: boolean;
  /** The project's editor session was started by a `/session` call here, not found open (#1484): a cancelled open may stop it. */
  ownsSession: boolean;
  /** The PATH the dev server starts with; refreshed before every start (runtime.ts). */
  env: Record<string, string>;
  /** The dev command; its first word becomes the package manager's absolute path. */
  command: string[];
  toolchain: ToolchainView | null;
}

const STATE_KEY = "devserver";
const NO_REASON = "Your app stopped by itself.";
const NO_REASON_FIX = "Open Details to see what it printed, then press Restart.";

function entriesOf(launcher: LauncherContext): Map<string, Entry> {
  let entries = launcher.state.get(STATE_KEY) as Map<string, Entry> | undefined;
  if (!entries) {
    entries = new Map();
    launcher.state.set(STATE_KEY, entries);
    const all = entries;
    launcher.onClose(async () => {
      await Promise.allSettled([...all.values()].map((e) => e.manager.stop()));
    });
  }
  return entries;
}

/** Whether an agent is working in the project whose editor is at `editorUrl`. One that doesn't answer has none. */
export async function agentWorking(editorUrl: string): Promise<boolean> {
  const chats = await fetch(new URL("/api/chats", editorUrl), { signal: AbortSignal.timeout(3000) }).then(
    (r) => r.text(),
    () => "",
  );
  return /"status":\s*"running"/.test(chats);
}

/** Stop a project's editor and the app this launcher runs for it. */
export async function closeProject(launcher: LauncherContext, root: string): Promise<void> {
  const entries = entriesOf(launcher);
  await launcher.sessions.stop(root);
  await entries.get(root)?.manager.stop();
  entries.delete(root);
}

const TABS = "tabs";

/** The projects that have a tab in Inspa's window (routes/home.ts): their editors and apps stay up. */
export function setTabs(launcher: LauncherContext, roots: readonly string[]): void {
  launcher.state.set(TABS, new Set(roots));
}

/** The projects without a tab stop when another one opens, except one whose agent is still working. */
export async function closeOthers(launcher: LauncherContext, root: string): Promise<void> {
  const entries = entriesOf(launcher);
  const open = launcher.sessions.list();
  const tabs = launcher.state.get(TABS) as ReadonlySet<string> | undefined;
  for (const other of new Set([...open.map((s) => s.root), ...entries.keys()])) {
    if (other === root || tabs?.has(other)) continue;
    const url = open.find((s) => s.root === other)?.editorUrl;
    if (url && (await agentWorking(url))) continue;
    await closeProject(launcher, other);
  }
}

/**
 * How the launcher starts the project's app (#1388): the dev script `detectProject` picks (`dev`, or the `start` of a
 * Create React App, ...), with `--port {port}`, or a 422 saying there is none. A Create React App takes its port from
 * `PORT` (the manager sets it for every app), not from a flag.
 */
export function launcherDevCommand(root: string, pm: Parameters<typeof devCommand>[0]): string[] {
  try {
    JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
  } catch {
    throw new OpenError(422, `${root} has no package.json Inspa can read, so it does not know how to start this app.`);
  }
  const project = detectProject(root, nodeDetectFs);
  if (!project.devScript) {
    throw new OpenError(
      422,
      `This project's package.json has no "dev" script (nor a "start" script that runs its dev server), so Inspa does not know how to start the app.`,
    );
  }
  return devCommand(pm, project.devScript.name, portArgs(project, "{port}", nodeDetectFs));
}

/** Why it crashed, without quoting the output (see the file header). */
function explainCrash(entry: Entry, status: Extract<DevServerStatus, { state: "crashed" }>): NonNullable<Entry["crash"]> {
  const found = diagnoseStartFailure({ output: entry.manager.logs().join("\n"), exitCode: null, files: nodeProjectFiles(entry.root) });
  // diagnose/ writes for a terminal: its backticks around names are dropped for the page.
  // Missing settings: diagnose/ speaks of `.env` and a `cp` command, for a terminal. Here the env step (#1478)
  // writes one file, so the card names that file: the two must agree on where a value goes.
  if (found.kind === "missing-env") {
    const names = found.variables ?? [];
    const one = names.length === 1;
    return {
      reason: `The app needs ${one ? "a setting" : "settings"} that ${ENV_TARGET} does not have yet.`,
      fix: `${names.length ? `Add ${names.join(", ")} to` : "Add the missing settings to"} ${ENV_TARGET} in the project folder, then start again. Ask a developer on the team for the real values: they are usually kept out of the repository.`,
      needsSettings: true,
    };
  }
  if (found.kind !== "unknown") return { reason: found.what.replace(/`/g, ""), fix: found.fix.replace(/`/g, "") };
  // The manager's sentences for these kinds are built from a port, a package name, a setting's name or a file and line.
  if (status.kind !== "stopped") return { reason: status.reason, fix: null, needsSettings: status.kind === "missing-env" };
  return { reason: NO_REASON, fix: NO_REASON_FIX };
}

function entryFor(launcher: LauncherContext, root: string): Entry {
  const entries = entriesOf(launcher);
  let entry = entries.get(root);
  if (!entry) {
    const pm = detectPackageManager(root).name;
    // Also read at every start: `withToolchain` puts the manager's absolute path first, so what runs is what the card names.
    const command = launcherDevCommand(root, pm);
    // The manager reads `env` at every start: `withToolchain` fills it in first.
    const env: Record<string, string> = {};
    const manager = createDevServerManager({ dir: root, pm, maxLines: MAX_LOG_LINES, env, command });
    const made: Entry = {
      root,
      manager,
      found: null,
      total: 0,
      crash: null,
      opening: 0,
      leaving: false,
      attached: false,
      ownsSession: false,
      env,
      command,
      toolchain: null,
    };
    manager.subscribe(() => void made.total++);
    manager.onStatus((status) => {
      made.crash = status.state === "crashed" ? explainCrash(made, status) : null;
    });
    entries.set(root, made);
    entry = made;
  }
  // Asked for again while a cancelled open was being stopped: it is wanted after all.
  entry.leaving = false;
  return entry;
}

/** The entry, with the project's Node and PATH worked out again (the designer may have installed a Node since). */
async function withToolchain(launcher: LauncherContext, root: string): Promise<Entry> {
  const chain = await projectToolchain(root);
  const entry = entryFor(launcher, root);
  Object.assign(entry.env, chain.env);
  if (chain.manager.path) entry.command[0] = chain.manager.path;
  entry.toolchain = toolchainView(chain);
  return entry;
}

/** Use the dev server that already runs for this folder, when there is one. */
async function look(entry: Entry): Promise<void> {
  if (entry.manager.status().state === "running" || entry.manager.status().state === "starting") return;
  entry.found = (await findRunningDevServer(detectProject(entry.root, nodeDetectFs))).server?.url ?? null;
}

const statusOf = (entry: Entry): DevServerStatus => (entry.found ? { state: "running", url: entry.found } : entry.manager.status());

function view(launcher: LauncherContext, root: string, entry: Entry | undefined): DevServerView {
  const status: DevServerStatus = entry ? statusOf(entry) : { state: "stopped" };
  const port = entry?.manager.port();
  return {
    path: root,
    state: status.state,
    url: status.state === "running" ? status.url : port ? `http://localhost:${port}/` : null,
    reason: status.state === "crashed" ? (entry?.crash?.reason ?? NO_REASON) : null,
    fix: status.state === "crashed" ? (entry?.crash?.fix ?? null) : null,
    editorUrl: launcher.sessions.list().find((s) => s.root === root)?.editorUrl ?? null,
    ...(status.state === "crashed" && entry?.crash?.needsSettings ? { needsSettings: true } : {}),
    ...(entry?.toolchain ? { toolchain: entry.toolchain } : {}),
  };
}

/** The project folder a request names (real path), or a 400/422 in plain words. */
function folderOf(value: unknown): string {
  if (typeof value !== "string" || !value.trim()) throw new OpenError(400, 'Send the project folder as "path": "/full/path".');
  if (!path.isAbsolute(value)) throw new OpenError(400, `"path" must be a full path starting from the root of the disk (got "${value}").`);
  return checkProjectFolder(value);
}

async function bodyFolder(json: () => Promise<unknown>): Promise<string> {
  return folderOf(((await json()) as { path?: unknown } | null)?.path);
}

const BASE = "/api/launcher/devserver";

export const routes: LauncherRoute[] = [
  {
    method: "GET",
    path: BASE,
    handle({ url, launcher }) {
      const entries = entriesOf(launcher);
      const asked = url.searchParams.get("path");
      if (asked === null) return { body: { servers: [...entries.values()].filter((e) => !e.leaving).map((e) => view(launcher, e.root, e)) } };
      const root = folderOf(asked);
      if (root === launcher.project?.root && launcher.project.url) throw new OpenError(409, "Inspa was told where this app runs.");
      // An HTML/CSS project has no dev server: its session serves it (../../static). The set-up step is then skipped.
      if (isStaticProject(root)) throw new OpenError(409, "This HTML/CSS project needs no dev server: Inspa serves its files itself.");
      // Nor does a workspace target with no script of its own (Nx): its session knows how to start it, or says why not.
      if (!entries.has(root) && !detectProject(root, nodeDetectFs).devScript) throw new OpenError(409, "This project has no dev script of its own.");
      return { body: view(launcher, root, entries.get(root)) };
    },
  },
  {
    method: "POST",
    path: `${BASE}/start`,
    async handle({ json, launcher }) {
      const root = await bodyFolder(json);
      const entry = await withToolchain(launcher, root);
      await look(entry);
      if (!entry.found) void entry.manager.start();
      return { body: view(launcher, root, entry) };
    },
  },
  {
    method: "POST",
    path: `${BASE}/stop`,
    async handle({ json, launcher }) {
      const root = await bodyFolder(json);
      const entry = entriesOf(launcher).get(root);
      if (entry) entry.found = null;
      await entry?.manager.stop();
      return { body: view(launcher, root, entry) };
    },
  },
  {
    method: "POST",
    path: `${BASE}/restart`,
    async handle({ json, launcher }) {
      const root = await bodyFolder(json);
      const entry = await withToolchain(launcher, root);
      entry.found = null;
      await entry.manager.stop();
      void entry.manager.start();
      return { body: view(launcher, root, entry) };
    },
  },
  {
    method: "GET",
    path: `${BASE}/logs`,
    handle({ url, launcher }) {
      const root = folderOf(url.searchParams.get("path"));
      const entry = entriesOf(launcher).get(root);
      if (!entry) return { body: { lines: [], next: 0 } };
      const kept = entry.manager.logs();
      const after = Number(url.searchParams.get("after") ?? 0);
      // `after` from before a restart of the launcher, or nonsense: send everything kept.
      const fresh = Number.isInteger(after) && after >= 0 && after <= entry.total ? Math.min(entry.total - after, kept.length) : kept.length;
      // Details shows what the app printed, without its secrets: the one redactor (diagnose/redact.ts, #1575).
      const redact = createRedactor({ files: nodeProjectFiles(root), env: process.env });
      const clean = fresh > 0 ? redact(kept.slice(-fresh).join("\n")).split("\n") : [];
      const lines = clean.map((l) => (l.length > MAX_LINE_CHARS ? `${l.slice(0, MAX_LINE_CHARS)}…` : l));
      return { body: { lines, next: entry.total } };
    },
  },
  {
    method: "POST",
    path: `${BASE}/session`,
    async handle({ json, launcher }) {
      const root = await bodyFolder(json);
      const entry = await withToolchain(launcher, root);
      await look(entry);
      const status = entry.found ? statusOf(entry) : await entry.manager.start();
      if (status.state !== "running") {
        const now = view(launcher, root, entry);
        throw new OpenError(409, now.reason ?? "Your app is not running yet. Press Start, then try again.");
      }
      // While the editor is being started on this app, a cancel must not take the app from under it.
      entry.opening++;
      if (!launcher.sessions.list().some((s) => s.root === root)) entry.ownsSession = true;
      else if (entry.opening === 1) entry.ownsSession = false; // it was open before this call: it is in use
      const owned = entry.ownsSession;
      let session: Awaited<ReturnType<typeof launcher.sessions.open>>;
      try {
        session = await launcher.sessions.open(root, status.url);
      } catch (e) {
        entry.opening--;
        // A cancelled open stopped this editor itself (`/cancel` with `session: true`): what happens to the app is its call.
        if (owned && !entry.ownsSession) throw e;
        entry.ownsSession = false;
        // The editor did not start (#1608). An app that was only started for this open, and never had an editor,
        // is not left running behind the failure: stop it, forget it, and say so.
        const entries = entriesOf(launcher);
        const unused = !entry.attached && entry.opening === 0 && !launcher.sessions.list().some((s) => s.root === root);
        if (!unused) throw e;
        entry.leaving = true;
        await entry.manager.stop();
        if (entry.leaving && entries.get(root) === entry) entries.delete(root);
        const why = e instanceof Error ? e.message : String(e);
        throw new OpenError(e instanceof OpenError ? e.status : 500, `${why.replace(/\s+$/, "")}\nInspa stopped the app it had started for this project.`);
      }
      entry.opening--;
      entry.attached = true;
      // What the support matrix says about the app's stack (#1532): the note `/api/launcher/open` answers too.
      void closeOthers(launcher, root).catch(() => undefined);
      const note = openNote(root);
      return { body: { editorUrl: session.editorUrl, server: view(launcher, root, entry), ...(note ? { note } : {}) } };
    },
  },
  {
    method: "POST",
    path: `${BASE}/cancel`,
    async handle({ json, launcher }) {
      const body = (await json()) as { path?: unknown; session?: unknown; app?: unknown } | null;
      const root = folderOf(body?.path);
      const entries = entriesOf(launcher);
      const entry = entries.get(root);
      if (!entry) return { body: view(launcher, root, undefined) };
      // The editor that was being started for the cancelled open: nobody is waiting for it any more.
      const abandoned = body?.session === true && entry.ownsSession;
      if (abandoned) {
        entry.ownsSession = false;
        await launcher.sessions.stop(root);
      }
      const inUse = !abandoned && (entry.opening > 0 || launcher.sessions.list().some((s) => s.root === root));
      if (inUse || body?.app === false) return { body: view(launcher, root, entry) };
      entry.leaving = true;
      await entry.manager.stop();
      // Forget it, unless it was asked for again while it stopped (entryFor clears `leaving`).
      if (entry.leaving && entries.get(root) === entry && entry.manager.status().state === "stopped") entries.delete(root);
      return { body: view(launcher, root, entries.get(root)) };
    },
  },
];
