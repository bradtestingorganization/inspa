/**
 * The launcher page's client for the launcher server (#1465, server: packages/cli/src/launcher/server.ts).
 *
 * Every launcher route answers JSON, and a refusal is `{ error: "<plain words>" }` with a 4xx/5xx status.
 * `get` and `post` return the parsed body, or throw a {@link LauncherApiError} whose `message` is that
 * sentence, ready to show to a person. A screen calls its own route through them:
 *
 *     const { projects } = await api.get<{ projects: Recent[] }>("/api/launcher/recents");
 *
 * The page is served by the launcher itself, so requests are same-origin and need no token (guard.ts).
 */

/** A request the launcher refused, or could not be reached for. `status` is 0 when there was no answer. */
export class LauncherApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "LauncherApiError";
  }
}

/** One runnable app of a workspace, as `POST /api/launcher/open` lists it. */
export interface WorkspaceAppChoice {
  /** The package name. */
  name: string;
  /** Its folder within the workspace (`apps/web`; `.` for a workspace root that is an app itself). */
  path: string;
  /** Its folder's full path. */
  dir: string;
  /** `vite`, `next`, ... or `unknown`. */
  framework: string;
}

/** What a 300 from `POST /api/launcher/open` carries: the folder holds several apps and none was named (#1440). */
export interface AppChoice {
  /** The workspace root. */
  workspace: string;
  apps: WorkspaceAppChoice[];
  /** The `path` of the app chosen last time, or null. */
  remembered: string | null;
}

/**
 * The open that answered 300 (#1608): nothing was opened, and `chooseApp` is the list to choose from.
 * It is a {@link LauncherApiError} (its `message` is the server's sentence), so a caller that does not
 * know about workspaces still reports it in words; one that does catches it and sends `open` again with `app`.
 */
export class ChooseAppError extends LauncherApiError {
  constructor(
    message: string,
    readonly chooseApp: AppChoice,
  ) {
    super(300, message);
    this.name = "ChooseAppError";
  }
}

/**
 * The open that answered 422 with `askUrl` (#1388, #1423): Inspa can't tell what kind of app is in the folder.
 * `message` is the CLI's what/why/fix; the same open with `url` (the address the app runs on) opens it.
 */
export class AskUrlError extends LauncherApiError {
  readonly askUrl = true;
  constructor(message: string) {
    super(422, message);
    this.name = "AskUrlError";
  }
}

/**
 * What the support matrix says about the app's stack, from the open answer (#1532, #1617; master doc › PM-Specs-ON: ON-2).
 * Sent only when the stack is not plain "supported" (Next 16 on Turbopack, React 19.0 without a build plugin).
 */
export interface OpenNote {
  /** One sentence: the stack, the mode and the verdict. Shown as is. */
  text: string;
  /** What fixes it, when something does (React 19.0 without the plugin). */
  fix?: string;
  /** The change `inspa init` would make (a unified diff), when it has one to make. */
  init?: string;
}

/** `value` as an {@link OpenNote} when it is one, else null: a note with no sentence is not shown. */
export function openNoteOf(value: unknown): OpenNote | null {
  const v = value as Partial<OpenNote> | null | undefined;
  if (!v || typeof v !== "object" || typeof v.text !== "string" || !v.text.trim()) return null;
  const text = (x: unknown): x is string => typeof x === "string" && x.trim().length > 0;
  return { text: v.text, ...(text(v.fix) ? { fix: v.fix } : {}), ...(text(v.init) ? { init: v.init } : {}) };
}

/** What `POST /api/launcher/open` answers. */
export interface OpenAnswer {
  editorUrl: string;
  /** The app's folder, when it is not the path that was opened. */
  root?: string;
  /** What the support matrix says about the app's stack (#1532); left out for a supported stack. */
  note?: OpenNote;
}

export interface LauncherApi {
  get<T = unknown>(path: string): Promise<T>;
  /** POST a JSON body (default `{}`). */
  post<T = unknown>(path: string, body?: unknown): Promise<T>;
  /**
   * `POST /api/launcher/open`: start (or find) the project's session. `url` attaches to a dev server that is already running.
   * `app` names one app of a workspace (a name, or a folder from the list). Without it, a folder that holds several apps
   * opens nothing and throws a {@link ChooseAppError}. A folder Inspa can't place throws an {@link AskUrlError}: send it again with `url`. `root` in the answer is the app's folder when it is not `path`.
   * `note` (#1532) is what the support matrix says about the app's stack, when it is not plain "supported".
   */
  open(path: string, url?: string, app?: string): Promise<OpenAnswer>;
}

/** `value` as an {@link AppChoice} when it is one with at least one well-formed app, else null. */
export function appChoiceOf(value: unknown): AppChoice | null {
  const v = value as Partial<AppChoice> | null | undefined;
  if (!v || typeof v !== "object" || typeof v.workspace !== "string" || !Array.isArray(v.apps)) return null;
  const text = (x: unknown): x is string => typeof x === "string" && x.length > 0;
  const apps = (v.apps as Array<Partial<WorkspaceAppChoice> | null>)
    .filter((a): a is WorkspaceAppChoice => !!a && text(a.name) && text(a.path) && text(a.dir))
    .map((a) => ({ name: a.name, path: a.path, dir: a.dir, framework: text(a.framework) ? a.framework : "unknown" }));
  if (!apps.length) return null;
  return { workspace: v.workspace, apps, remembered: text(v.remembered) ? v.remembered : null };
}

export const NO_ANSWER = "Inspa isn't answering. Quit Inspa and start it again.";

export function createLauncherApi(base = "", fetchImpl: typeof fetch = (...args) => fetch(...args)): LauncherApi {
  async function call<T>(path: string, init?: RequestInit): Promise<T> {
    let res: Response;
    try {
      res = await fetchImpl(base + path, init);
    } catch {
      throw new LauncherApiError(0, NO_ANSWER);
    }
    const body = (await res.json().catch(() => null)) as { error?: unknown; chooseApp?: unknown; askUrl?: unknown } | null;
    const choice = res.status === 300 ? appChoiceOf(body?.chooseApp) : null;
    if (choice) throw new ChooseAppError(typeof body?.error === "string" && body.error ? body.error : "This folder holds several apps. Choose one.", choice);
    if (res.status === 422 && body?.askUrl === true && typeof body.error === "string" && body.error) throw new AskUrlError(body.error);
    if (!res.ok)
      throw new LauncherApiError(res.status, typeof body?.error === "string" && body.error ? body.error : `Something went wrong (${res.status}). Try again.`);
    return body as T;
  }
  const post = <T>(path: string, body: unknown = {}) =>
    call<T>(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return {
    get: (path) => call(path),
    post,
    open: (path, url, app) => post("/api/launcher/open", { path, ...(url ? { url } : {}), ...(app ? { app } : {}) }),
  };
}
