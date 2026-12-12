/**
 * Recent projects (#1483): the projects Inspa has opened, newest first, under the open-folder screen.
 * One click opens a project again. **Remove from list** only forgets it; nothing on disk is touched.
 * A project whose folder is gone stays, greyed, with **Locate…** (choose where it went) and Remove.
 *
 * The list is the launcher server's (`/api/launcher/recents`, packages/cli/src/launcher/recents.ts). This
 * screen also keeps it: whenever the shell starts opening a folder (from any screen), it tells the server,
 * which records the folder if it is a project.
 */
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { useLauncher } from "../../context.js";
import type { LauncherScreen } from "../index.js";
import "./recents.css";

export interface Recent {
  path: string;
  name: string;
  repo?: string;
  lastOpened: string;
  /** vite, next, react-router, remix, astro, cra, webpack or html (#1388). Not shown: the list names the folder and its repo. */
  framework: string;
  missing: boolean;
}

const ROUTE = "/api/launcher/recents";
const UNITS: Array<[Intl.RelativeTimeFormatUnit, number]> = [
  ["year", 365 * 24 * 3600],
  ["month", 30 * 24 * 3600],
  ["week", 7 * 24 * 3600],
  ["day", 24 * 3600],
  ["hour", 3600],
  ["minute", 60],
];

/** "2 days ago", "yesterday", "just now": how long ago `iso` was, in words. */
export function timeAgo(iso: string, now: number = Date.now()): string {
  const seconds = Math.max(0, (now - Date.parse(iso)) / 1000);
  if (!Number.isFinite(seconds)) return "";
  for (const [unit, size] of UNITS) {
    if (seconds >= size) return new Intl.RelativeTimeFormat("en", { numeric: "auto" }).format(-Math.floor(seconds / size), unit);
  }
  return "just now";
}

const listOf = (answer: unknown): Recent[] | null => {
  const projects = (answer as { projects?: unknown } | null | undefined)?.projects;
  return Array.isArray(projects) ? (projects as Recent[]) : null;
};

function Recents() {
  const { api, open, opening, pickFolder } = useLauncher();
  const [projects, setProjects] = useState<Recent[]>([]);
  /** The missing project whose new folder is being typed (a browser has no folder dialog). */
  const [locating, setLocating] = useState<string | null>(null);
  const [located, setLocated] = useState("");
  /** A folder being opened in place of a missing entry: new path -> the entry it replaces. */
  const replacing = useRef(new Map<string, string>());
  const list = useRef<HTMLUListElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);

  // A list that cannot be read or changed leaves what is shown as it was: the open-folder screen still works.
  const ask = useCallback(async (work: () => Promise<unknown>) => {
    try {
      const found = listOf(await work());
      if (found) setProjects(found);
    } catch {
      /* keep the list as it is */
    }
  }, []);
  const load = useCallback(() => ask(() => api.get(ROUTE)), [api, ask]);

  useEffect(() => {
    void load();
    // Back from a project's editor (the page restored from the back/forward cache): the order has changed.
    const restored = (e: PageTransitionEvent) => {
      if (e.persisted) void load();
    };
    window.addEventListener("pageshow", restored);
    return () => window.removeEventListener("pageshow", restored);
  }, [load]);

  // Every open the shell starts, from any screen, is recorded. The server refuses a folder that is not a project.
  useEffect(() => {
    if (!opening) return;
    const replaces = replacing.current.get(opening);
    replacing.current.clear();
    void ask(() => api.post(ROUTE, replaces ? { path: opening, replaces } : { path: opening }));
  }, [api, ask, opening]);

  const remove = (project: Recent, index: number) => {
    if (locating === project.path) setLocating(null);
    // Focus stays in the list: the row that takes this one's place, else the one before, else the heading.
    const rows = list.current?.querySelectorAll<HTMLElement>("[data-recent-main]") ?? [];
    (rows[index + 1] ?? rows[index - 1] ?? heading.current)?.focus();
    void ask(() => api.post(`${ROUTE}/remove`, { path: project.path }));
  };

  const openInstead = (project: Recent, folder: string) => {
    replacing.current.set(folder, project.path);
    setLocating(null);
    open(folder);
  };
  const locate = async (project: Recent) => {
    if (!pickFolder) {
      setLocated("");
      setLocating(locating === project.path ? null : project.path);
      return;
    }
    const folder = await pickFolder();
    if (folder) openInstead(project, folder);
  };
  const submitLocated = (e: FormEvent, project: Recent) => {
    e.preventDefault();
    if (located.trim()) openInstead(project, located.trim());
  };

  if (projects.length === 0) return null;
  return (
    <>
      <h2 className="ipl-section-title" tabIndex={-1} ref={heading}>
        Recent projects
      </h2>
      <ul className="ipl-recents-list" ref={list} data-testid="launcher-recents">
        {projects.map((project, index) => {
          const ago = timeAgo(project.lastOpened);
          const formId = `ipl-recents-locate-${index}`;
          return (
            <li key={project.path} data-testid="launcher-recent" data-missing={project.missing || undefined}>
              <div className="ipl-recents-row" data-missing={project.missing || undefined}>
                {project.missing ? (
                  <div className="ipl-recents-gone" title={project.path}>
                    <span className="ipl-recents-name">{project.name}</span>
                    <span className="ipl-recents-meta">Folder not found: {project.path}</span>
                  </div>
                ) : (
                  <button type="button" className="ip-link-btn ipl-recents-open" data-recent-main title={project.path} onClick={() => open(project.path)}>
                    <span className="ipl-recents-name">{project.name}</span>
                    <span className="ipl-recents-meta">{[project.repo, ago].filter(Boolean).join(" · ")}</span>
                  </button>
                )}
                <div className="ipl-recents-actions">
                  {project.missing ? (
                    <button
                      type="button"
                      className="ip-link-btn"
                      data-recent-main
                      aria-label={`Locate ${project.name}…`}
                      aria-expanded={pickFolder ? undefined : locating === project.path}
                      aria-controls={pickFolder ? undefined : formId}
                      onClick={() => void locate(project)}
                    >
                      Locate…
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="ip-link-btn ipl-recents-remove"
                    aria-label={`Remove ${project.name} from list`}
                    onClick={() => remove(project, index)}
                  >
                    Remove from list
                  </button>
                </div>
              </div>
              {locating === project.path ? (
                <form className="ipl-recents-locate" id={formId} onSubmit={(e) => submitLocated(e, project)} noValidate>
                  <input
                    className="ip-input ipl-recents-locate-path"
                    type="text"
                    aria-label={`Where ${project.name} is now`}
                    placeholder="/Users/you/projects/my-app"
                    value={located}
                    onChange={(e) => setLocated(e.target.value)}
                    autoComplete="off"
                    autoCapitalize="off"
                    spellCheck={false}
                    autoFocus
                  />
                  <button type="submit" className="ip-toggle">
                    Open
                  </button>
                </form>
              ) : null}
            </li>
          );
        })}
      </ul>
    </>
  );
}

export const screen: LauncherScreen = { id: "recents", order: 20, Component: Recents };
