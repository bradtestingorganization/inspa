/**
 * The launcher shell (#1465): what the desktop app shows before a project is open.
 *
 * The shell owns the frame (top bar, home column), the flow of opening a project (set-up steps, then the
 * editor: the order is open-project.ts, what it shows of it is OpenProgress.tsx) and the one place a failed open is reported. Everything else plugs in by adding a module, with no
 * list to edit: screens from `screens/`, set-up steps from `steps/` (each index.ts says how).
 * The guide is the Launcher UI docs page.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Wordmark } from "../Wordmark.js";
import { createLauncherApi, type LauncherApi, type OpenNote } from "./api.js";
import { AskUrl } from "./AskUrl.js";
import { FAILURE_ID, LauncherContext, type LauncherContextValue, type LauncherFailure } from "./context.js";
import { COUNT_ID, OpenProgress } from "./OpenProgress.js";
import { openProject, stepCount, type OpenProgress as Progress, type StepReport } from "./open-project.js";
import { noteSeen, rememberNote, StackNote } from "./StackNote.js";
import { launcherIntent, nativeFolderPicker } from "../shell/launcherLink.js";
import { withFirstDrafts } from "../modes/promptDrafts.js";
import { screens as foundScreens, type LauncherScreen } from "./screens/index.js";
import { steps as foundSteps, type LauncherStep } from "./steps/index.js";

export { nativeFolderPicker };

/** The editor's address with `build=<prompt>` (Ink v8): the editor asks the agent for that first screen once. */
export function withBuild(editorUrl: string, prompt: string): string {
  const u = new URL(editorUrl);
  u.searchParams.set("build", prompt);
  return u.toString();
}

/** The folder's own name, for a heading: the last part of its path. */
export function folderName(path: string): string {
  return (
    path
      .split(/[\\/]+/)
      .filter(Boolean)
      .pop() ?? path
  );
}

/** A step that is on screen: `done` and `report` are what its component is given. */
interface Shown {
  step: LauncherStep;
  done: () => void;
  report: (state: StepReport) => void;
}

/** How long a line that only says "wait" stays unsaid: work that ends sooner shows nothing in between. */
export const QUIET_MS = 300;
/** The longest `stopping` lasts, and the longest another open waits, for the steps to stop what they started. */
export const LEAVE_MS = 5000;

const WAITING: Record<"checking" | "between" | "opening", string> = {
  checking: "Checking what this project needs.",
  between: "Checking the next step.",
  opening: "Starting the project. This can take a minute the first time.",
};

const sleep = (ms: number) => new Promise<void>((ok) => setTimeout(ok, ms));

/** A line that says "wait", said only once the wait has lasted {@link QUIET_MS}. */
function Waiting({ text }: { text: string }) {
  const [said, setSaid] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSaid(true), QUIET_MS);
    return () => clearTimeout(timer);
  }, []);
  return (
    <p className="ipl-busy" role="status">
      {said ? (
        <>
          <span className="ip-live" data-state="busy" aria-hidden="true" />
          {text}
        </>
      ) : null}
    </p>
  );
}

export interface LauncherProps {
  /** Default: every screen in screens/. */
  screens?: readonly LauncherScreen[];
  /** Default: every step in steps/. */
  steps?: readonly LauncherStep[];
  api?: LauncherApi;
  /** Go to the project's editor. Default: load it in this window. */
  navigate?: (url: string) => void;
  /** Default: the desktop app's dialog when there is one. */
  pickFolder?: (() => Promise<string | null>) | null;
}

export function Launcher({ screens = foundScreens, steps = foundSteps, api: givenApi, navigate, pickFolder }: LauncherProps) {
  const api = useMemo(() => givenApi ?? createLauncherApi(), [givenApi]);
  const picker = useMemo(() => (pickFolder === undefined ? nativeFolderPicker() : pickFolder), [pickFolder]);
  // The folder being opened, what the pipeline (open-project.ts) last said about it, and the step on screen.
  const [opening, setOpening] = useState<string | null>(null);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [shown, setShown] = useState<Shown | null>(null);
  // Cancel was pressed: the home is back, and what the step started is still being stopped.
  const [stopping, setStopping] = useState(false);
  const [failure, setFailure] = useState<LauncherFailure | null>(null);
  // The project opened and its stack has a note not yet shown for it (#1617): the editor waits for Open the project.
  const [noted, setNoted] = useState<{ note: OpenNote; go: () => void } | null>(null);
  // Each open() gets a number; an older one that is still waiting sees it has been replaced and stops.
  const run = useRef(0);
  const heading = useRef<HTMLHeadingElement>(null);
  const home = useRef<HTMLDivElement>(null);
  // What had focus when the open began: focus goes back there when the home returns.
  const opener = useRef<HTMLElement | null>(null);
  const onScreen = useRef(false);
  onScreen.current = shown !== null;
  // What the steps that were left are still stopping (`settle`).
  const pendingStops = useRef(new Set<Promise<void>>());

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

  const cancel = useCallback(() => {
    const id = ++run.current;
    const stepLeft = onScreen.current;
    setShown(null);
    setNoted(null);
    setOpening(null);
    setProgress(null);
    // The home is back at once; `stopping` says what the step started is not gone yet. The newest cancel or open
    // is the one that clears it, so it is cleared here also when this cancel left no step itself.
    if (stepLeft) setStopping(true);
    void settled(stepLeft).then(() => run.current === id && setStopping(false));
  }, [settled]);

  const open = useCallback(
    (path: string, opts?: { url?: string; app?: string; build?: string; drafts?: string }) => {
      const id = ++run.current;
      const live = () => run.current === id;
      const stepLeft = onScreen.current;
      if (document.activeElement instanceof HTMLElement && home.current?.contains(document.activeElement)) opener.current = document.activeElement;
      setFailure(null);
      setShown(null);
      setNoted(null);
      setProgress({ phase: "checking", items: [], current: null });
      setOpening(path);
      void (async () => {
        // An open that replaces one (a step asked for it): what that one started is stopped first.
        await settled(stepLeft);
        if (!live()) return;
        setStopping(false);
        const result = await openProject(path, {
          // On an address (#1423) the app already runs: no step starts one.
          steps: opts?.url ? steps.filter((s) => s.id !== "devserver") : steps,
          api,
          live,
          emit: setProgress,
          show: (step, report) =>
            new Promise<void>((finished) => {
              const done = () => {
                if (live()) setShown(null);
                finished();
              };
              setShown({ step, done, report });
            }),
          // `app`: the app of a workspace that was chosen (#1608, steps/choose-app). Sent only when there is one.
          open: () => (opts?.app ? api.open(path, opts.url, opts.app) : api.open(path, opts?.url)),
        });
        if (result.kind === "opened") {
          const go = () =>
            (navigate ?? ((url: string) => window.location.assign(url)))(
              opts?.drafts ? withFirstDrafts(result.editorUrl, opts.drafts) : opts?.build ? withBuild(result.editorUrl, opts.build) : result.editorUrl,
            );
          // What the support matrix says about this stack (#1617), once per project: shown here, then the editor.
          if (!result.note || noteSeen(path, result.note)) return go();
          const note = result.note;
          rememberNote(path, note);
          setNoted({ note, go: () => live() && go() });
          return;
        }
        if (result.kind !== "failed") return;
        // #1423: a folder Inspa can't place asks for the address its app runs on; an address that did not open asks again.
        const askUrl = result.askUrl === true || !!opts?.url;
        setFailure({ path, message: result.message, ...(askUrl ? { askUrl } : {}), ...(opts?.url ? { url: opts.url } : {}) });
        setOpening(null);
        setProgress(null);
      })();
    },
    [api, navigate, steps, settled],
  );

  // Back from the editor (the page restored from the back/forward cache): show the home, not "Opening".
  useEffect(() => {
    const restored = (e: PageTransitionEvent) => {
      if (e.persisted) cancel();
    };
    window.addEventListener("pageshow", restored);
    return () => window.removeEventListener("pageshow", restored);
  }, [cancel]);

  // The editor's Open folder / Switch project / Start something new arrive here with an intent (shell/launcherLink.ts):
  // a folder to open (resolved fresh, as any open), or the screen to land on.
  const arrived = useRef(false);
  useEffect(() => {
    if (arrived.current) return;
    arrived.current = true;
    const intent = launcherIntent(window.location.search);
    if (!intent) return;
    if ("open" in intent) return open(intent.open);
    const section = { open: "launcher-open", new: "launcher-new", recent: "launcher-recents" }[intent.focus];
    // After the screens' own autofocus has run.
    setTimeout(() => {
      const el = home.current?.querySelector<HTMLElement>(`[data-testid="${section}"] :is(input, textarea, button)`);
      el?.focus();
      el?.scrollIntoView?.({ block: "center" });
    }, 0);
  }, [open]);

  const phase = noted ? "noted" : (progress?.phase ?? "checking");
  const inSetup = opening !== null;
  const titled = progress && (phase === "step" || phase === "between") ? progress.items.find((i) => i.id === progress.current) : undefined;
  const title = noted && opening ? `Before you open ${folderName(opening)}` : (titled?.title ?? (opening ? `Opening ${folderName(opening)}` : ""));
  // Move focus to the view's heading when what it names changes, so a keyboard or screen reader user lands in it.
  // Between two steps the heading still names the step that was there: focus is not moved again.
  const focusKey = !inSetup ? null : phase === "step" || phase === "between" ? `step:${progress?.current ?? ""}` : phase;
  const lastKey = useRef<string | null>(null);
  useEffect(() => {
    if (focusKey === null) {
      // Back on the home (Cancel, or a failure): focus returns to where the open began, unless a screen took it.
      if (lastKey.current !== null && !home.current?.contains(document.activeElement) && opener.current?.isConnected) opener.current.focus();
    } else if (phase !== "between") heading.current?.focus();
    lastKey.current = focusKey;
    // `phase` is read for the key it made: only a change of the key moves focus.
  }, [focusKey]);

  const count = progress ? stepCount(progress) : null;
  const value = useMemo<LauncherContextValue>(
    () => ({ api, open, opening, failure, cancel, settle, stopping, pickFolder: picker }),
    [api, open, opening, failure, cancel, settle, stopping, picker],
  );
  const inHeader = screens.filter((s) => s.slot === "header");
  const onHome = screens.filter((s) => (s.slot ?? "home") === "home");

  return (
    <LauncherContext.Provider value={value}>
      <div className="ipl" data-testid="launcher">
        <header className="ipl-bar">
          <span className="ip-live" aria-hidden="true" />
          <span className="ipl-crumb">Home</span>
          <div className="ipl-bar-end">
            {inHeader.map(({ id, Component }) => (
              <Component key={id} />
            ))}
          </div>
        </header>
        <main className="ipl-main">
          {/* The home stays mounted (hidden) while a project opens, so what was typed is still there after a failure. */}
          <div className="ipl-home" hidden={inSetup} data-testid="launcher-home" ref={home}>
            {/* The front door (Ink v8): the wordmark, then what this page is for, in one line. */}
            <div className="ipl-hero">
              <h1 className="ipl-brand">
                <Wordmark className="ipl-wordmark" />
              </h1>
              <h2 className="ipl-hero-title">Open your app</h2>
              <p className="ipl-hero-line">
                inspa designs in the code you already have. Open a project and every route lands on the canvas, running, with your own components and tokens.
              </p>
            </div>
            {failure ? (
              <p className="ipl-failure" id={FAILURE_ID} role="alert" data-testid="launcher-error">
                {failure.message}
              </p>
            ) : null}
            {failure?.askUrl ? <AskUrl key={failure.path} failure={failure} onOpen={(url) => open(failure.path, { url })} /> : null}
            {onHome.map(({ id, title, Component }) => (
              <section key={id} className="ipl-section" aria-label={title} data-screen={id}>
                {title ? <h2 className="ipl-section-title">{title}</h2> : null}
                <Component />
              </section>
            ))}
          </div>
          {inSetup && opening !== null ? (
            <section className="ipl-setup" aria-labelledby="ipl-setup-title" data-testid="launcher-setup" data-phase={phase}>
              {/* A heading of its own per step (the key): focus that moves to a new element is read out, focus that stays on one whose words changed is not. */}
              <h2
                key={`title:${focusKey}`}
                className="ipl-setup-title"
                id="ipl-setup-title"
                tabIndex={-1}
                ref={heading}
                aria-describedby={count ? COUNT_ID : undefined}
              >
                {title}
              </h2>
              <p className="ipl-setup-path">{opening}</p>
              {progress && !noted ? <OpenProgress progress={progress} /> : null}
              {noted ? (
                <StackNote note={noted.note} onContinue={noted.go} />
              ) : shown && phase === "step" ? (
                <div className="ipl-step" data-step={shown.step.id}>
                  <shown.step.Component key={shown.step.id} path={opening} onDone={shown.done} report={shown.report} />
                </div>
              ) : (
                <Waiting key={`wait:${phase}`} text={WAITING[phase === "step" || phase === "noted" ? "between" : phase]} />
              )}
              <div className="ipl-setup-actions">
                <button type="button" className="ip-cancel" onClick={cancel}>
                  Cancel
                </button>
              </div>
            </section>
          ) : null}
        </main>
      </div>
    </LauncherContext.Provider>
  );
}
