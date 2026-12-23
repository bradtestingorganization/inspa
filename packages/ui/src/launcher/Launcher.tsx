/**
 * Home's page: the projects, the dialogs over them, and opening a project (the set-up steps it needs, then its canvas).
 * Set-up steps come from `steps/`; the order of an open is open-project.ts.
 */
import { AgentsPage, createSetupApi, Dialog, SettingsDialog, SignIn, usedAccount, useAccounts } from "@inspa/editor/settings";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { nativeFolderPicker } from "../shell/launcherLink.js";
import { createLauncherApi, type LauncherApi } from "./api.js";
import { LauncherContext, type LauncherContextValue } from "./context.js";
import { canvasUrl, readHome, readPages, type HomeProject, type ProjectPages, type Target } from "./projects.js";
import { Home } from "./Home.js";
import { NewProject } from "./NewProject.js";
import { openProject, type OpenProgress, type StepReport } from "./open-project.js";
import { OpenRepo } from "./open-repo/index.js";
import { Opening, type OpenFailure } from "./Opening.js";
import { OpenPage } from "./OpenPage.js";
import { steps as foundSteps, type LauncherStep } from "./steps/index.js";

/** The longest another open waits for the steps that were left to stop what they started. */
export const LEAVE_MS = 5000;

const sleep = (ms: number) => new Promise<void>((ok) => setTimeout(ok, ms));

/** A step that is on screen: `done` and `report` are what its component is given. */
interface Shown {
  step: LauncherStep;
  done: () => void;
  report: (state: StepReport) => void;
}

/** A dialog or page over Home. Opening a project replaces it. */
type Over = "clone" | "new" | "folder" | "settings" | "agents" | "sign-in" | { page: HomeProject } | null;

export interface LauncherProps {
  /** Default: every step in steps/. */
  steps?: readonly LauncherStep[];
  api?: LauncherApi;
  /** Go to the project's canvas. Default: load it in this window. */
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
  // Each open gets a number; an older one that is still waiting sees it has been replaced and stops.
  const run = useRef(0);
  const onScreen = useRef(false);
  onScreen.current = shown !== null;
  // What the steps that were left are still stopping (`settle`).
  const pendingStops = useRef(new Set<Promise<void>>());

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
    (path: string, opts?: { url?: string; app?: string }) => {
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
        const result = await openProject(path, {
          // On an address (#1423) the app already runs: no step starts one.
          steps: opts?.url ? steps.filter((s) => s.id !== "devserver") : steps,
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
            if (design !== undefined) await api.post("/api/launcher/home/design", { path: session.root ?? path, ...(design === null ? {} : { slug: design }) });
            return session;
          },
        });
        if (result.kind === "cancelled") return;
        if (result.kind === "failed") {
          setHidden(false);
          return setFailure({ message: result.message, ...(opts?.url ? { url: opts.url } : {}) });
        }
        if (hiding.current) {
          close();
          return void load();
        }
        (navigate ?? ((url: string) => window.location.assign(url)))(canvasUrl(result.editorUrl, target.current));
      })();
    },
    [api, navigate, steps, settled, close, load],
  );
  /** An open the person asked for, unlike a step's. */
  const start = useCallback(
    (path: string, to: Target = {}) => {
      target.current = to;
      open(path);
    },
    [open],
  );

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

  const openFolder = async () => {
    if (!picker) return setOver("folder");
    const picked = await picker();
    if (picked) start(picked);
  };
  const forget = async (p: HomeProject) => {
    try {
      await api.post("/api/launcher/recents/remove", { path: p.path });
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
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
        <Home
          api={api}
          projects={projects}
          error={error}
          opening={opening}
          onOpen={(p, to) => start(p.path, to)}
          onShowOpening={() => setHidden(false)}
          onOpenPage={(page) => setOver({ page })}
          onForget={(p) => void forget(p)}
          onClone={() => setOver("clone")}
          onNew={() => setOver("new")}
          onOpenFolder={() => void openFolder()}
          onSettings={() => setOver("settings")}
          onSignIn={used && used.state !== "ready" ? () => setOver("sign-in") : null}
        />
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
                const folder = String(new FormData(e.currentTarget).get("folder")).trim();
                if (folder) start(folder);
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
                />
              </label>
              <div className="st-line hm-foot">
                <span className="grow" />
                <button type="button" className="st-btn" onClick={home}>
                  Cancel
                </button>
                <button type="submit" className="st-btn st-btn--primary">
                  Open
                </button>
              </div>
            </form>
          </Dialog>
        ) : over === "settings" ? (
          <SettingsDialog api={setup} onClose={home} onAgents={() => setOver("agents")} />
        ) : over === "sign-in" ? (
          <Dialog label="Sign in to chat" top={120} width={520} testId="home-sign-in-dialog" onClose={home}>
            <SignIn api={setup} line="Inspa's chat runs on Claude Code or Codex, on your own plan. Pick one." onReady={home} onClose={home} />
          </Dialog>
        ) : over === "agents" ? (
          <AgentsPage api={setup} project={current?.name ?? null} doneLabel="Go to Home" onDone={home} />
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
