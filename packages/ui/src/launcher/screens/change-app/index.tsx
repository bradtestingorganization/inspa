/**
 * "Change app" on the launcher's home (#1608): the way back to a monorepo's list of apps.
 *
 * A recent project that is one app of a monorepo reopens that app without asking. For each such workspace
 * this screen adds one small line under the recent projects, "<workspace> opens <app>", with **Change app**:
 * it opens the workspace's folder, which shows the list again (steps/choose-app). Nothing is drawn when no
 * recent project came from a monorepo.
 *
 * The lines are the launcher server's (`GET /api/launcher/apps`): the remembered choice of every workspace
 * whose chosen app is on the recent projects list.
 */
import "./change-app.css";
import { useCallback, useEffect, useRef, useState } from "react";
import { useLauncher } from "../../context.js";
import { askAgain } from "../../steps/choose-app/index.js";
import type { LauncherScreen } from "../index.js";

export interface RememberedWorkspace {
  /** The workspace root. */
  workspace: string;
  /** The workspace folder's own name. */
  name: string;
  app: { name: string; path: string; dir: string };
}

const ROUTE = "/api/launcher/apps";

const listOf = (answer: unknown): RememberedWorkspace[] => {
  const found = (answer as { workspaces?: unknown } | null | undefined)?.workspaces;
  if (!Array.isArray(found)) return [];
  return (found as Array<Partial<RememberedWorkspace> | null>).filter(
    (w): w is RememberedWorkspace =>
      !!w && typeof w.workspace === "string" && typeof w.name === "string" && typeof w.app?.name === "string" && typeof w.app.path === "string",
  );
};

function ChangeApp() {
  const { api, open, opening } = useLauncher();
  const [workspaces, setWorkspaces] = useState<RememberedWorkspace[]>([]);
  // Whether a line is shown, set together with the list: the press listener reads it, so it is right from the
  // moment a line is drawn, not only once an effect has run after that (#684).
  const shown = useRef(false);

  // A list that cannot be read leaves the home as it is: this is a shortcut, never in the way.
  const load = useCallback(() => {
    void (async () => {
      try {
        const found = listOf(await api.get(ROUTE));
        shown.current = found.length > 0;
        setWorkspaces(found);
      } catch {
        /* keep what is shown */
      }
    })();
  }, [api]);

  // On arrival, after every open that ends back here, and back from a project's editor.
  useEffect(() => {
    if (opening) return;
    load();
    const restored = (e: PageTransitionEvent) => {
      if (e.persisted) load();
    };
    window.addEventListener("pageshow", restored);
    return () => window.removeEventListener("pageshow", restored);
  }, [load, opening]);

  // The recent projects list is another screen's: after anything is pressed on the home (Remove from list), look again.
  // The listener is there from arrival, before any line is drawn, so a press as a line appears is not missed (#684).
  useEffect(() => {
    if (opening) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const pressed = () => {
      if (!shown.current) return;
      clearTimeout(timer);
      timer = setTimeout(load, 300);
    };
    document.addEventListener("click", pressed);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("click", pressed);
    };
  }, [load, opening]);

  // Opening the workspace's folder shows the list; `askAgain` makes that so even when that folder is itself the app in use.
  const change = (workspace: string) => {
    askAgain(workspace);
    open(workspace);
  };

  if (workspaces.length === 0) return null;
  return (
    <ul className="ipl-change-app-list" aria-label="Folders with several apps" data-testid="launcher-change-app">
      {workspaces.map((w) => (
        <li key={w.workspace} className="ipl-change-app-row" data-workspace={w.workspace}>
          <span className="ipl-change-app-text" title={w.workspace}>
            {w.name} holds several apps. It opens <strong className="ipl-change-app-name">{w.app.name}</strong>.
          </span>
          <button type="button" className="ip-link-btn" aria-label={`Change app for ${w.name}`} onClick={() => change(w.workspace)}>
            Change app
          </button>
        </li>
      ))}
    </ul>
  );
}

// Right under the recent projects (20).
export const screen: LauncherScreen = { id: "change-app", order: 22, Component: ChangeApp };
