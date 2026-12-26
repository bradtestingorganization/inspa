/**
 * Inspa's window: Home, the tabs beside it (Tabs.tsx), the dialogs over them, and opening a project (the set-up steps it
 * needs, then its canvas in a tab).
 * Set-up steps come from `steps/`; the order of an open is open-project.ts.
 */
import {
  AgentsDialog,
  confirm,
  createSetupApi,
  deleteWords,
  Dialog,
  HelpDialog,
  SettingsDialog,
  SignIn,
  toast,
  usedAccount,
  useAccounts,
} from "@inspa/editor/settings";
import { LIBRARY } from "@inspa/protocol";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { nativeFolderPicker } from "../shell/launcherLink.js";
import { createLauncherApi, LauncherApiError, type LauncherApi } from "./api.js";
import { folderName, LauncherContext, type LauncherContextValue } from "./context.js";
import { canvasUrl, readHome, readPages, type HomeDesign, type HomeProject, type ProjectPages, type Target } from "./projects.js";
import { Home, HomeEnd } from "./Home.js";
import { NewProject } from "./NewProject.js";
import { openProject, type OpenProgress, type StepReport } from "./open-project.js";
import { OpenRepo } from "./open-repo/index.js";
import { Opening, type OpenFailure } from "./Opening.js";
import { OpenPage } from "./OpenPage.js";
import { ProjectContext } from "./ProjectContext.js";
import { libraryUrl, type TabTarget, type ToTab } from "../shell/tabLink.js";
import { tabOn, tabUrl, useTabs, type Tab } from "./openTabs.js";
import { TabsWindow } from "./Tabs.js";
import { steps as foundSteps, type LauncherStep } from "./steps/index.js";

/** The longest another open waits for the steps that were left to stop what they started. */
export const LEAVE_MS = 5000;

/** What this computer calls the place deleted folders go. */
const TRASH = typeof navigator !== "undefined" && /win/i.test(navigator.platform) ? "Recycle Bin" : "Trash";

const sleep = (ms: number) => new Promise<void>((ok) => setTimeout(ok, ms));

/** A step that is on screen: `done` and `report` are what its component is given. */
interface Shown {
  step: LauncherStep;
  done: () => void;
  report: (state: StepReport) => void;
}

/** A dialog or page over Home. Opening a project replaces it. */
type Over = "clone" | "new" | "folder" | "settings" | "help" | "agents" | "sign-in" | { page: HomeProject } | { context: HomeProject } | null;

export interface LauncherProps {
  /** Default: every step in steps/. */
  steps?: readonly LauncherStep[];
  api?: LauncherApi;
  /** Go to the project's canvas. Default: a tab of this window. */
  navigate?: (url: string) => void;
  /** Default: the desktop app's dialog when there is one. */
  pickFolder?: (() => Promise<string | null>) | null;
}

export function Launcher({ steps = foundSteps, api: givenApi, navigate, pickFolder }: LauncherProps) {
  const api = useMemo(() => givenApi ?? createLauncherApi(), [givenApi]);
  const picker = useMemo(() => (pickFolder === undefined ? nativeFolderPicker() : pickFolder), [pickFolder]);
  const [projects, setProjects] = useState<HomeProject[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [over, setOver] = useState<Over>(null);
  // The folder being opened, what the pipeline last said about it, and the step on screen.
  const [opening, setOpening] = useState<string | null>(null);
  const [progress, setProgress] = useState<OpenProgress | null>(null);
  const [shown, setShown] = useState<Shown | null>(null);
  const [pages, setPages] = useState<ProjectPages | null>(null);
  const [failure, setFailure] = useState<OpenFailure | null>(null);
  /** "Keep going in the background": the project gets ready, and Home stays. */
  const [hidden, setHidden] = useState(false);
  const hiding = useRef(false);
  hiding.current = hidden;
  const target = useRef<Target>({});
  const projectsNow = useRef(projects);
  projectsNow.current = projects;
  // Each open gets a number; an older one that is still waiting sees it has been replaced and stops.
  const run = useRef(0);
  const onScreen = useRef(false);
  onScreen.current = shown !== null;
  // What the steps that were left are still stopping (`settle`).
  const pendingStops = useRef(new Set<Promise<void>>());

  const { state: tabs, dispatch, closeOf, newId } = useTabs(api);
  const tabsNow = useRef(tabs);
  tabsNow.current = tabs;

  const loads = useRef(0);
  const load = useCallback(async () => {
    const id = ++loads.current;
    try {
      const now = await readHome(api);
      if (loads.current !== id) return;
      setProjects((old) => {
        // Until GitHub answers again, a pull request reads as it last did.
        const known = new Map((old ?? []).flatMap((p) => p.designs.map((d) => [`${p.path}\n${d.slug}`, d] as const)));
        return now.map((p) => ({
          ...p,
          designs: p.designs.map((d) => (d.status === "handed-off" ? { ...d, status: known.get(`${p.path}\n${d.slug}`)?.status ?? d.status } : d)),
        }));
      });
      setError(null);
      if (!now.some((p) => p.designs.some((d) => d.pr))) return;
      const withPrs = await readHome(api, true);
      if (loads.current === id) setProjects(withPrs);
    } catch (e) {
      if (loads.current === id) setError(e instanceof Error ? e.message : String(e));
    }
  }, [api]);

  const settle = useCallback((work: Promise<unknown>) => {
    const quiet = Promise.resolve(work).then(
      () => undefined,
      () => undefined,
    );
    pendingStops.current.add(quiet);
    void quiet.then(() => pendingStops.current.delete(quiet));
  }, []);
  /** Resolves once every step that was left has stopped what it started, or after LEAVE_MS. */
  const settled = useCallback(async (stepLeft: boolean) => {
    // A step's unmount cleanup runs after React has committed: give it that turn before reading the set.
    if (stepLeft) await sleep(0);
    if (pendingStops.current.size) await Promise.race([Promise.all([...pendingStops.current]), sleep(LEAVE_MS)]);
  }, []);

  const close = useCallback(() => {
    setShown(null);
    setOpening(null);
    setProgress(null);
    setFailure(null);
    setHidden(false);
  }, []);
  const cancel = useCallback(() => {
    const id = ++run.current;
    const stepLeft = onScreen.current;
    close();
    void settled(stepLeft).then(() => void (run.current === id && load()));
  }, [close, settled, load]);

  const open = useCallback(
    (path: string, opts?: { url?: string; app?: string; settings?: boolean }) => {
      const id = ++run.current;
      const live = () => run.current === id;
      const stepLeft = onScreen.current;
      setOver(null);
      setFailure(null);
      setHidden(false);
      setShown(null);
      setPages(null);
      setProgress({ phase: "checking", items: [], current: null });
      setOpening(path);
      void (async () => {
        // An open that replaces one (a step asked for it): what that one started is stopped first.
        await settled(stepLeft);
        if (!live()) return;
        // On the list from here on, also when it doesn't start; what is no project is refused, and opening it says why.
        await api.post("/api/launcher/recents", { path }).then(load, () => {});
        if (!live()) return;
        // A folder Inspa can't read says why when it is opened, below.
        const none: ProjectPages = { stack: [], pages: [] };
        const reading = readPages(api, path).catch(() => none);
        void reading.then((r) => live() && setPages(r));
        const tab = newId();
        let root = path;
        let slug: string | null = null;
        const result = await openProject(path, {
          // On an address (#1423) the app already runs: no step starts one. Most apps run without all their settings:
          // those are asked for only once the app has stopped for want of one.
          steps: steps.filter((s) => (s.id !== "devserver" || !opts?.url) && (s.id !== "env" || opts?.settings)),
          api,
          live,
          emit: (p) => {
            setProgress(p);
            // What waits for the person can't wait out of sight.
            if (p.items.some((i) => i.state === "needs-you" || i.state === "failed")) setHidden(false);
          },
          show: (step, report) =>
            new Promise<void>((finished) => {
              const done = () => {
                if (live()) setShown(null);
                finished();
              };
              setShown({ step, done, report });
            }),
          open: async () => {
            const session = await api.open(path, opts?.url, opts?.app);
            const { design } = target.current;
            root = session.root ?? path;
            if (design !== undefined)
              slug =
                (await api.post<{ slug?: string }>("/api/launcher/home/design", { path: root, tab, ...(design === null ? {} : { slug: design }) })).slug ??
                design;
            return session;
          },
        });
        if (result.kind === "cancelled") return;
        if (result.kind === "failed") {
          setHidden(false);
          return setFailure({ message: result.message, ...(result.unread ? { unread: true } : {}), ...(opts?.url ? { url: opts.url } : {}) });
        }
        if (hiding.current) {
          close();
          return void load();
        }
        const url = canvasUrl(result.editorUrl, target.current);
        if (navigate) return navigate(url);
        const known = projectsNow.current?.find((p) => p.path === root);
        close();
        dispatch({
          do: "open",
          tab: {
            id: tab,
            root,
            url: tabUrl(url, tab),
            project: known?.name ?? folderName(root),
            slug,
            name: slug === LIBRARY ? "Library" : (known?.designs.find((d) => d.slug === slug)?.name ?? null),
          },
        });
        void load();
      })();
    },
    [api, navigate, steps, settled, close, load, dispatch, newId],
  );
  /** An open the person asked for, unlike a step's. */
  const start = useCallback(
    (path: string, to: Target = {}) => {
      // A design that has a tab is one press away.
      const there = to.design === null ? undefined : tabOn(tabsNow.current, path, to.design);
      if (there && !to.page) {
        setOver(null);
        return dispatch({ do: "show", id: there.id });
      }
      if (there) {
        setOver(null);
        return dispatch({ do: "go", id: there.id, url: canvasUrl(tabUrl(new URL("/", there.url).toString(), there.id), to) });
      }
      target.current = to;
      open(path);
    },
    [open, dispatch],
  );
  const go = (from: Tab, to: TabTarget, tell: (tab: string, message: ToTab) => void) => {
    if (to.to === "home") return dispatch({ do: "show", id: null });
    if (to.to === "project") return to.folder ? start(to.folder) : void openFolder();
    const there = tabOn(tabs, from.root, to.to === "library" ? LIBRARY : to.slug);
    if (there) {
      if (to.to === "library" && to.component) tell(there.id, { type: "inspa:window-library", component: to.component });
      return dispatch({ do: "show", id: there.id });
    }
    if (to.to === "library") {
      const id = newId();
      const url = tabUrl(libraryUrl(from.url, to.component), id);
      return dispatch({ do: "open", tab: { id, root: from.root, url, project: from.project, slug: LIBRARY, name: "Library" } });
    }
    const url = tabUrl(new URL("/", from.url).toString(), to.tab);
    dispatch({ do: "open", tab: { id: to.tab, root: from.root, url, project: from.project, slug: to.slug, name: to.name || null } });
  };

  // An address with ?open=<folder> opens that project. Only once: coming back to Home shows Home.
  const arrived = useRef(false);
  useEffect(() => {
    if (arrived.current) return;
    arrived.current = true;
    void load();
    const folder = new URLSearchParams(window.location.search).get("open")?.trim();
    if (!folder) return;
    window.history.replaceState(null, "", window.location.pathname);
    start(folder);
  }, [load, start]);

  // Tabs kept over a reload of the window: a project that stopped meanwhile has nothing to show.
  const looked = useRef(false);
  useEffect(() => {
    if (!projects || looked.current) return;
    looked.current = true;
    for (const p of projects) if (!p.running) closeOf(p.path);
  }, [projects, closeOf]);
  // Home shows the designs as the tabs left them.
  const atHome = tabs.active === null;
  useEffect(() => {
    if (atHome && looked.current) void load();
  }, [atHome, load]);

  // Back from a canvas: Home as it is now, not the "Opening" it was left on.
  useEffect(() => {
    const restored = (e: PageTransitionEvent) => {
      if (e.persisted) cancel();
    };
    const again = () => void load();
    window.addEventListener("pageshow", restored);
    window.addEventListener("focus", again);
    return () => {
      window.removeEventListener("pageshow", restored);
      window.removeEventListener("focus", again);
    };
  }, [cancel, load]);

  const [folder, setFolder] = useState<{ checking: boolean; wrong: string | null }>({ checking: false, wrong: null });
  /** A typed path can be wrong: said where it was typed, before anything opens. */
  const openTyped = async (path: string) => {
    setFolder({ checking: true, wrong: null });
    const wrong = await api.post("/api/launcher/recents", { path }).then(
      () => null,
      // A refused path is a mistake to correct here. Anything else, opening it says.
      (e: unknown) => (e instanceof LauncherApiError && (e.status === 422 || e.status === 400) && !e.askUrl ? e : null),
    );
    // Closed while it was looked up.
    if (!typing.current) return;
    setFolder({
      checking: false,
      wrong: wrong && (wrong.status === 400 ? "Enter the full path, from the top of your disk." : `${wrong.message} Check the path.`),
    });
    if (!wrong) start(path);
  };
  const typing = useRef(false);
  typing.current = over === "folder";
  const openFolder = async () => {
    if (!picker) {
      setFolder({ checking: false, wrong: null });
      return setOver("folder");
    }
    const picked = await picker();
    if (picked) start(picked);
  };
  const [deleting, setDeleting] = useState<readonly string[]>([]);
  const [closing, setClosing] = useState<readonly string[]>([]);
  /** Several projects can be busy at once. */
  const without = (path: string) => (all: readonly string[]) => all.filter((p) => p !== path);
  const failed = (e: unknown) => void toast(e instanceof Error ? e.message : String(e));
  /** Its canvas and app stop; the project stays on Home. */
  const closeApp = async (p: HomeProject, opener: HTMLElement | null) => {
    const go = (stop: boolean) => api.post("/api/launcher/home/close", { path: p.path, ...(stop ? { stop } : {}) });
    const done = () => {
      closeOf(p.path);
      toast(`Closed ${p.name}`);
    };
    setClosing((all) => [...all, p.path]);
    await go(false).then(done, async (e: unknown) => {
      if (!(e instanceof LauncherApiError) || e.status !== 409) return failed(e);
      const body = "Claude is still working in this project. Closing it stops that first.";
      if (await confirm({ title: `Stop and close ${p.name}?`, body, action: "Stop and close", danger: true, opener })) await go(true).then(done, failed);
    });
    await load();
    setClosing(without(p.path));
  };
  /** Off Home only: the folder stays. A folder that is gone can't be put back on it. */
  const forget = async (p: HomeProject) => {
    try {
      const { removed } = await api.post<{ removed?: { lastOpened: string } | null }>("/api/launcher/recents/remove", { path: p.path });
      const undo = () => void api.post("/api/launcher/recents", { path: p.path, lastOpened: removed?.lastOpened }).then(load, failed);
      toast(p.missing ? `Removed ${p.name} from Home` : `Removed ${p.name} from Home. Its folder stays`, p.missing ? {} : { undo });
      await load();
    } catch (e) {
      failed(e);
    }
  };
  const trash = async (p: HomeProject, opener: HTMLElement | null) => {
    const ok = await confirm({
      title: `Delete the folder ${folderName(p.path)}?`,
      body: `${p.path} moves to the ${TRASH}: the whole app, its designs, and any changes you haven't sent.${p.running ? " It's running and stops first." : ""} To take only the project off this page, use Remove from Home.`,
      action: `Move to ${TRASH}`,
      danger: true,
      opener,
    });
    if (!ok) return;
    setDeleting((all) => [...all, p.path]);
    await api.post("/api/launcher/home/trash", { path: p.path }).then(() => {
      closeOf(p.path);
      toast(`Moved ${folderName(p.path)} to the ${TRASH}`);
    }, failed);
    await load();
    setDeleting(without(p.path));
  };
  const deleteDesign = async (p: HomeProject, d: HomeDesign, opener: HTMLElement | null) => {
    if (!(await confirm({ title: `Delete ${d.name}?`, body: deleteWords(d, false), action: "Delete design", danger: true, opener }))) return;
    const go = (stop: boolean) => api.post("/api/launcher/home/design/delete", { path: p.path, slug: d.slug, ...(stop ? { stop } : {}) });
    const done = () => {
      closeOf(p.path, d.slug);
      toast(`Deleted ${d.name}`);
    };
    setDeleting((all) => [...all, p.path]);
    await go(false).then(done, async (e: unknown) => {
      if (!(e instanceof LauncherApiError) || e.status !== 409) return failed(e);
      const body = "Claude is still working in this design. Deleting it stops that first.";
      if (await confirm({ title: `Stop and delete ${d.name}?`, body, action: "Stop and delete", danger: true, opener })) await go(true).then(done, failed);
    });
    await load();
    setDeleting(without(p.path));
  };

  const current = projects?.find((p) => !p.missing);
  const setup = useMemo(() => createSetupApi(current?.path), [current?.path]);
  const accounts = useAccounts(setup);
  const used = usedAccount(accounts.all);
  const checkAccounts = accounts.check;
  const home = useCallback(() => {
    setOver(null);
    checkAccounts(); // signed in or out while it was open
  }, [checkAccounts]);
  const value = useMemo<LauncherContextValue>(() => ({ api, open, settle }), [api, open, settle]);

  return (
    <LauncherContext.Provider value={value}>
      <div data-testid="launcher">
        <TabsWindow state={tabs} dispatch={dispatch} onGo={go} end={<HomeEnd onHelp={() => setOver("help")} onSettings={() => setOver("settings")} />}>
          <Home
            api={api}
            projects={projects}
            error={error}
            opening={opening}
            onOpen={(p, to) => start(p.path, to)}
            onShowOpening={() => setHidden(false)}
            onOpenPage={(page) => setOver({ page })}
            onContext={(context) => setOver({ context })}
            deleting={deleting}
            closing={closing}
            onClose={(p, opener) => void closeApp(p, opener)}
            onForget={(p) => void forget(p)}
            onTrash={(p, opener) => void trash(p, opener)}
            onDeleteDesign={(p, d, opener) => void deleteDesign(p, d, opener)}
            onRetry={() => void load()}
            onClone={() => setOver("clone")}
            onNew={() => setOver("new")}
            onOpenFolder={() => void openFolder()}
            onSignIn={used && used.state !== "ready" ? () => setOver("sign-in") : null}
          />
        </TabsWindow>
        {over === "clone" ? (
          <Dialog label="Clone from GitHub" top={120} width={600} testId="clone" onClose={home}>
            <h2>Clone from GitHub</h2>
            <OpenRepo />
            <div className="st-line hm-foot">
              <button type="button" className="st-btn" onClick={home}>
                Close
              </button>
            </div>
          </Dialog>
        ) : over === "new" ? (
          <NewProject api={api} projects={projects ?? []} pickFolder={picker} onMade={start} onClose={home} />
        ) : over === "folder" ? (
          <Dialog label="Open a project" top={170} width={480} testId="open-folder" onClose={home}>
            <h2>Open a project</h2>
            <form
              className="hm-folder"
              onSubmit={(e) => {
                e.preventDefault();
                const path = String(new FormData(e.currentTarget).get("folder")).trim();
                if (path && !folder.checking) void openTyped(path);
              }}
            >
              <label className="st-lab">
                Its folder
                <input
                  className="st-in"
                  name="folder"
                  autoFocus
                  required
                  placeholder="The full path of the project's folder"
                  autoComplete="off"
                  spellCheck={false}
                  aria-invalid={folder.wrong ? true : undefined}
                  aria-describedby={folder.wrong ? "hm-folder-wrong" : undefined}
                  onChange={() => folder.wrong && setFolder({ checking: false, wrong: null })}
                />
              </label>
              {folder.wrong ? (
                <p className="st-bad" id="hm-folder-wrong" role="alert">
                  {folder.wrong}
                </p>
              ) : null}
              <div className="st-line hm-foot">
                <span className="grow" />
                <button type="button" className="st-btn" onClick={home}>
                  Cancel
                </button>
                <button type="submit" className="st-btn st-btn--primary" disabled={folder.checking}>
                  Open
                </button>
              </div>
            </form>
          </Dialog>
        ) : over === "settings" ? (
          <SettingsDialog api={setup} onClose={home} onAgents={() => setOver("agents")} />
        ) : over === "help" ? (
          <HelpDialog api={setup} onClose={home} />
        ) : over === "sign-in" ? (
          <Dialog label="Sign in to chat" top={120} width={520} testId="home-sign-in-dialog" onClose={home}>
            <SignIn
              api={setup}
              line="Inspa's chat runs on Claude Code or Codex on your own plan, or on another AI with your own key. Pick one."
              onReady={home}
              onClose={home}
            />
          </Dialog>
        ) : over === "agents" ? (
          <AgentsDialog api={setup} project={current?.name ?? null} onClose={home} />
        ) : over && "context" in over ? (
          <ProjectContext project={over.context} onClose={home} />
        ) : over ? (
          <OpenPage api={api} project={over.page} onOpen={(to) => start(over.page.path, to)} onClose={home} />
        ) : null}
        {opening !== null && progress ? (
          <Opening
            path={opening}
            name={projects?.find((p) => p.path === opening)?.name}
            progress={progress}
            pages={pages}
            failure={failure}
            hidden={hidden}
            step={shown ? <shown.step.Component key={shown.step.id} path={opening} onDone={shown.done} report={shown.report} /> : null}
            onCancel={cancel}
            onHide={() => setHidden(true)}
            onRetry={(url) => open(opening, url ? { url } : undefined)}
          />
        ) : null}
      </div>
    </LauncherContext.Provider>
  );
}
