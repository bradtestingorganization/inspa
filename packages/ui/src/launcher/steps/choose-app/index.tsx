/**
 * The launcher's "Choose an app" step (#1608): a folder that holds several apps (a monorepo) asks which one.
 *
 * - Skipped (never drawn) for every other folder: `needed` asks `POST /api/launcher/apps`, which only looks.
 *   It answers the same `chooseApp` list a 300 from `/api/launcher/open` carries, before anything is opened.
 * - A folder that opens another folder without asking (a workspace with one app, a folder inside an app) is
 *   handed on to that folder the same way, before anything is painted: the set-up steps and the recent
 *   projects list are then about the app there too.
 * - It is the first step, because what it decides is the folder every later step works on. Choosing an app
 *   starts the open again for the app's own folder, with the app named (`open(dir, { app })`): install, env,
 *   git and the dev server then run for that app, the server remembers the choice for this workspace, and the
 *   recent projects list records the app's folder, which reopens without asking.
 * - The app chosen last time comes first, marked "Last used". A workspace root that is an app itself is one
 *   more row. Tab or the arrow keys move between the rows; Enter opens the one in focus.
 * - Back to the home is the shell's Cancel below the list. "Change app" on the home (screens/change-app) and
 *   opening the workspace's folder again both come back here.
 * - One folder does not ask twice: a workspace whose own folder is an app, once that folder is the app chosen
 *   last. It is then a recent project like any other and opens in one click; "Change app" (`askAgain`) is the
 *   way back to its list.
 *
 * `AppList` is the list alone, for a caller that already holds the choice (a `ChooseAppError` from `api.open`).
 */
import "./choose-app.css";
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { appChoiceOf, type AppChoice, type LauncherApi, type WorkspaceAppChoice } from "../../api.js";
import { useLauncher } from "../../context.js";
import type { LauncherStep, LauncherStepProps } from "../index.js";

export const APPS_ROUTE = "/api/launcher/apps";

const FRAMEWORKS: Record<string, string> = {
  vite: "Vite",
  next: "Next.js",
  "react-router": "React Router",
  remix: "Remix",
  astro: "Astro",
  cra: "Create React App",
  webpack: "webpack",
};

/** The framework's name as people write it; nothing for one Inspa could not tell. */
export const frameworkName = (id: string): string => FRAMEWORKS[id] ?? "";

/** Where the app is within the workspace, in words when it is the workspace's own folder. */
export const appPlace = (app: Pick<WorkspaceAppChoice, "path">): string => (app.path === "." || app.path === "" ? "the folder itself" : app.path);

/** The apps as they are listed: the one chosen last time first, the rest in the server's order. */
export function orderApps(choice: AppChoice): WorkspaceAppChoice[] {
  const last = choice.apps.find((a) => a.path === choice.remembered);
  return last ? [last, ...choice.apps.filter((a) => a !== last)] : choice.apps;
}

/**
 * What opening a folder would do: ask with `choice`, or start in the other folder `root`, or neither.
 * `app` goes with `root`: the app to name when opening it (a workspace's own folder that was chosen last time).
 */
export interface Looked {
  choice: AppChoice | null;
  root: string | null;
  app?: string;
}

// Workspace folders that were chosen here as the app, on this page: an open of one that a later step starts over
// ("Fill in the settings") is still that choice, before the server has had the chance to remember it.
const picked = new Set<string>();
// Workspace folders whose list was asked for by name ("Change app"): the next open of one shows it, whatever is remembered.
const asked = new Set<string>();

/** Forget what this page remembers about earlier choices (a test starts clean). */
export function forgetChoices(): void {
  for (const set of [asked, picked, chosen]) set.clear();
  seen.clear();
}

/** Show the list the next time `workspace` is opened, even when its own folder is the app chosen last. */
export function askAgain(workspace: string): void {
  asked.add(workspace);
}

/** Ask the server what opening `path` would do. Nothing is opened. */
export async function look(path: string, api: LauncherApi): Promise<Looked> {
  const answer = await api.post<{ chooseApp?: unknown; root?: unknown }>(APPS_ROUTE, { path });
  const choice = appChoiceOf(answer.chooseApp);
  if (!choice) return { choice, root: typeof answer.root === "string" && answer.root && answer.root !== path ? answer.root : null };
  const again = [choice.workspace, path].map((folder) => asked.delete(folder)).some(Boolean);
  if (again) picked.delete(path);
  else if (picked.has(path)) return { choice: null, root: path, app: path };
  // The folder itself is the app chosen last time: that is what opening it means, with no question.
  const last = choice.apps.find((a) => a.path === choice.remembered);
  if (!again && last && (last.path === "." || last.path === "") && (path === last.dir || path === choice.workspace)) return { choice: null, root: last.dir, app: last.dir };
  return { choice, root: null };
}

// What `needed` learned, kept for the step it is about to draw: the list is there at once, not after a spinner.
const seen = new Map<string, Looked>();
// Folders whose app was just chosen here: the open that follows must not ask again (a root that is an app would).
const chosen = new Set<string>();

export interface AppListProps {
  choice: AppChoice;
  onChoose(app: WorkspaceAppChoice): void;
}

export function AppList({ choice, onChoose }: AppListProps) {
  const list = useRef<HTMLUListElement>(null);
  const apps = orderApps(choice);
  const rows = () => [...(list.current?.querySelectorAll<HTMLButtonElement>("button") ?? [])];

  // The shell puts focus on the step's heading. From there (or from nowhere) the arrow keys step into the list.
  useEffect(() => {
    const intoList = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
      if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      const at = document.activeElement;
      const idle = !at || at === document.body || (at instanceof HTMLElement && /^H[1-6]$/.test(at.tagName));
      if (!idle) return;
      const all = rows();
      const to = e.key === "ArrowDown" ? all[0] : all[all.length - 1];
      if (!to) return;
      e.preventDefault();
      to.focus();
    };
    document.addEventListener("keydown", intoList, true);
    return () => document.removeEventListener("keydown", intoList, true);
  }, []);

  const move = (e: KeyboardEvent<HTMLUListElement>) => {
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    const all = rows();
    const at = all.indexOf(document.activeElement as HTMLButtonElement);
    if (at < 0) return;
    const to = e.key === "ArrowDown" ? at + 1 : e.key === "ArrowUp" ? at - 1 : e.key === "Home" ? 0 : e.key === "End" ? all.length - 1 : -1;
    if (to < 0 || to >= all.length) {
      // The ends stop; the keys still do not scroll the page away from the list.
      if (e.key === "ArrowDown" || e.key === "ArrowUp") e.preventDefault();
      return;
    }
    e.preventDefault();
    all[to]!.focus();
  };

  return (
    <div className="ipl-choose-app" data-testid="launcher-choose-app">
      <p className="ipl-choose-app-line" id="ipl-choose-app-line">
        This folder holds {choice.apps.length} apps. Inspa opens one at a time: choose the one to work on.
      </p>
      <ul className="ipl-choose-app-list" ref={list} aria-label="Apps in this folder" aria-describedby="ipl-choose-app-line" onKeyDown={move}>
        {apps.map((app) => {
          const last = app.path === choice.remembered;
          const framework = frameworkName(app.framework);
          return (
            <li key={app.path} data-testid="launcher-app" data-app={app.path} data-last={last || undefined}>
              <button type="button" className="ip-link-btn ipl-choose-app-row" title={app.dir} onClick={() => onChoose(app)}>
                <span className="ipl-choose-app-top">
                  <span className="ipl-choose-app-name">{app.name}</span>
                  {last ? <span className="ipl-choose-app-last">Last used</span> : null}
                </span>
                <span className="ipl-choose-app-meta">
                  <span className="ipl-choose-app-path">{appPlace(app)}</span>
                  {framework ? <span> · {framework}</span> : null}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function ChooseApp({ path, onDone }: LauncherStepProps) {
  const { api, open } = useLauncher();
  const [looked, setLooked] = useState<Looked | null>(() => seen.get(path) ?? null);
  const done = useRef(onDone);
  done.current = onDone;

  const known = useRef(looked !== null);
  useEffect(() => {
    seen.delete(path);
    if (known.current) return;
    // Drawn without an answer from `needed` (a test, a reload): ask once. Nothing to choose: move on.
    let live = true;
    look(path, api).then(
      (found) => {
        if (!live) return;
        if (found.choice || found.root) setLooked(found);
        else done.current();
      },
      () => {
        if (live) done.current(); // opening the folder says what is wrong with it
      },
    );
    return () => {
      live = false;
    };
  }, [api, path]);

  // The folder opens another one without asking: go there now. A layout effect, so this step is never painted.
  const elsewhere = looked && !looked.choice ? looked.root : null;
  const named = looked?.app;
  useLayoutEffect(() => {
    if (!elsewhere) return;
    if (named) chosen.add(elsewhere);
    open(elsewhere, named ? { app: named } : undefined);
  }, [elsewhere, named, open]);

  const choice = looked?.choice;
  if (!choice) return null;
  const choose = (app: WorkspaceAppChoice) => {
    chosen.add(app.dir);
    if (app.path === "." || app.path === "") picked.add(app.dir);
    // Start over for the app's own folder: the set-up steps and the recent projects list are about that folder.
    open(app.dir, { app: app.dir });
  };
  return <AppList choice={choice} onChoose={choose} />;
}

export const step: LauncherStep = {
  id: "choose-app",
  title: "Choose an app",
  // Before every other step (git is 5): it decides which folder they work on.
  order: 1,
  needed: async (path, api) => {
    if (chosen.delete(path)) return false;
    const looked = await look(path, api);
    if (!looked.choice && !looked.root) return false;
    seen.set(path, looked);
    return true;
  },
  Component: ChooseApp,
};
