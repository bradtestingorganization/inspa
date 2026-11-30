/**
 * The home view (#327): the workspace canvas first; double-click a screen to open the
 * editor (App) on its route and viewport; Esc or "Canvas" comes back at the same pan/zoom.
 * `?view=editor` skips the canvas and opens the editor directly (as before #327).
 *
 * Flows and Present (#331): the canvas presents a flow full screen with the session's designer
 * notes (`api.listNotes`) as presenter notes.
 *
 * Options stay in the editor (#521, was #329 on the canvas): "Give me N options" in an editor opened
 * from a screen shows the board in that editor. The run's state is kept here, per screen, so closing
 * the editor keeps it going and reopening the screen shows it; the canvas only shows an "N options"
 * chip on that screen's title bar.
 *
 * First run (#1374): with no `.inspa/workspace.json` yet (`getWorkspace` says `fresh`), the canvas
 * is laid out from the app's routes (./canvasAutoLayout.ts) and saved; the canvas says so in a bar
 * with Undo. A saved workspace is never laid out again unless the designer asks (Tidy).
 *
 * States, components and the flow report (#1375, #1377, #1379): the canvas gets the component
 * library (the catalog and whether the app has the harness page) and the design check's tokens
 * from here; a state frame or a report cell opens the editor on the screen's route with the state
 * forced, a component node opens the editor's component view, and the Library's "Add to canvas"
 * in an editor adds a node to the layout kept here. While the handoff sheet is open, the reports
 * of the flows the session touched are built unseen and sent with the handoff for the PR body.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { App, type AppProps, type BoardState } from "./App.js";
import { ScreenSrcsScope } from "./stores/screenSrcs.js";
import { useView, useViewApi, ViewScope } from "./stores/viewStore.js";
import { createApi, recipeText, resolveAppUrl, type AppRoute, type InspaApi, type ProposalInfo, type Recipe, type SessionAction, type SessionInfo } from "./api.js";
import { screenTitles } from "./changeScope.js";
import { ScreenTitlesContext } from "./ChangeUndo.js";
import { useCanvasProposals, withProposalSheet } from "./app/useCanvasProposals.js";
import { scratchLeftOut } from "./scratchModel.js";
import { SessionHandoffSheet } from "./SessionHandoff.js";
import { SessionsSheet } from "./SessionsView.js";
import { changedRoutesOf } from "./sessionScreens.js";
import { useHideChrome } from "./app/useHideChrome.js";
import { Canvas, type HostedFrame } from "./Canvas.js";
import { readFullScreen, writeFullScreen } from "./focusFull.js";
import { layoutFromRoutes } from "./canvasAutoLayout.js";
import type { FirstRunInfo } from "./CanvasFirstRun.js";
import type { CanvasShotQuery } from "./CanvasShot.js";
import { addComponent, addScreen, chromeInsets, setScreenSettings, zoomAt, type Camera, componentNodeFor, defaultDoc, flowsOf, type Screen, sizeSettings, viewportLabel, type WorkspaceDoc } from "./canvasModel.js";
import type { CanvasLibrary } from "./CanvasComponentNode.js";
import { newNodeSize } from "./canvasComponents.js";
import type { ComponentView } from "./components.js";
import { type BeforeShot, beforeShots as beforeShotsOf } from "./CanvasChanged.js";
import { FlowReportRunner, type ReportChecks } from "./FlowReport.js";
import { type FlowReport, flowReportPayload, flowTouched } from "./flowReportModel.js";
import { createVariantsClient, type VariantsClient } from "./variantsApi.js";
import { systemApi } from "./systemEdits.js"; // the Design system page (the Design system canvas docs page)
// Omnibar 2 to 4 (#1358, #1359, #1360): the resting bar, session prompts, tickets.
import type { Command } from "./commands.js";
import { isMac } from "./commands.js";
import type { OmnibarIssue } from "./CommandPalette.js";
import { OmnibarBar } from "./OmnibarBar.js";
import { useSessionPrompt } from "./sessionPrompt.js";
import { TicketChips, TicketDraftSheet, ticketsOfSession, ticketsOnRoute, type TicketSubject, useTickets } from "./TicketDraft.js";
import "./board.css";
import { byRoute, presenceRoom, usePeople } from "./app/usePresence.js";
import { People, ScreenPeople } from "./shell/People.js";
import { ShareMenu } from "./shell/Share.js";
import { SendToEngineers } from "./shell/SendToEngineers.js";
import { Splash } from "./Splash.js";
import { boardFrames, type OptionFrame } from "./CanvasOptions.js";
import { useCritDeck } from "./CritDeckHost.js";
import type { OptionsView } from "./OptionsTab.js";

export interface HomeProps {
  api?: InspaApi;
  search?: string;
  /** Variants client for the editors' options boards. Defaults to the local server. */
  variantsClient?: VariantsClient;
}

const NO_BOARD: BoardState = { kind: "none" };
/** The splash stays at least this long (its wordmark has come in), in ms. */
export const SPLASH_MIN_MS = 900;
/** The splash goes after this long even while the canvas is still loading under it, in ms. */
export const SPLASH_MAX_MS = 1600;
const NO_SCREENS: readonly Screen[] = [];

/** How many options a screen's run has (for the canvas chip); 0 = no run. */
export function optionCount(board: BoardState | undefined): number {
  switch (board?.kind) {
    case "plan":
      return board.directions.length;
    case "pending":
      return board.branches.length;
    case "ready":
      return board.variants.length;
    default:
      return 0;
  }
}

/**
 * Where the editor over the canvas leaves it visible (its centre), for fitting the focused screen. Read from the
 * editor as soon as it is mounted (before the canvas has handed it the frame), so the camera flies in once, to the
 * right place.
 */
const hostAreaElement = (): Element | null => document.querySelector(".ip-focus-editor .ip-canvas-scroll");
/** The editor's clear centre: the canvas area less what the floating panels, islands and dock cover (E00). */
const hostArea = (): DOMRect | null => {
  const r = hostAreaElement()?.getBoundingClientRect();
  if (!r) return null;
  const c = chromeInsets(r.width);
  return new DOMRect(r.left + c.left, r.top + c.top, Math.max(0, r.width - c.left - c.right), Math.max(0, r.height - c.top - c.bottom));
};

/** `route` on the app at `base`, as the editor's frame URL. */
function urlOn(base: string, route: string): string | null {
  try {
    return new URL(route, base).toString();
  } catch {
    return null;
  }
}

/** The editor's zoom while focused on the canvas: the camera's, about the middle of the editor's centre. */
function zoomHosted(c: Camera, pct: number): Camera {
  const space = document.querySelector('[data-testid="canvas-space"]')?.getBoundingClientRect();
  const area = hostArea() ?? space;
  if (!space || !area || pct <= 0) return c;
  return zoomAt(c, pct / 100 / c.zoom, area.left + area.width / 2 - space.left, area.top + area.height / 2 - space.top);
}

/**
 * The canvas home view. It opens the view scope (stores/viewStore.tsx) that keeps the canvas camera, so the camera
 * survives a trip to an editor; the canvas and the focused editor read it in slices (the canvas reads its camera
 * itself), and Home itself never renders again for a pan or a zoom.
 */
export function Home(props: HomeProps) {
  return (
    <ViewScope>
      {/* What each screen's page renders (#233): the canvas writes it, the focused editor's blast radius reads it. */}
      <ScreenSrcsScope>
        <HomeView {...props} />
      </ScreenSrcsScope>
    </ViewScope>
  );
}

/** A screen's editor focused on the canvas, given the camera's zoom in percent: it renders again only when that changes. */
function FocusedApp(props: Omit<AppProps, "hostZoom">) {
  const hostZoom = useView((s) => (s.camera ? Math.round(s.camera.zoom * 100) : null));
  return <App {...props} {...(hostZoom !== null ? { hostZoom } : {})} />;
}

function HomeView({ api: apiProp, search, variantsClient: variantsProp }: HomeProps) {
  useHideChrome();
  const api = useMemo(() => apiProp ?? createApi(), [apiProp]);
  const variantsClient = useMemo(() => variantsProp ?? createVariantsClient(), [variantsProp]);
  /** Each screen's options board (#521), by screen id; in memory only, never saved with the layout. */
  const [boards, setBoards] = useState<Record<string, BoardState>>({});
  /** The Options tab's View (#148): the focused screen's option frames side by side, or at the phone width. */
  const [optionsView, setOptionsView] = useState<OptionsView>("side");
  const setBoardFor = useCallback((screenId: string, next: BoardState) => {
    setBoards((cur) => {
      if (next.kind === "none") {
        if (!(screenId in cur)) return cur;
        const { [screenId]: _gone, ...rest } = cur;
        return rest;
      }
      return { ...cur, [screenId]: next };
    });
  }, []);
  const query = search ?? window.location.search;
  const [open, setOpen] = useState<Screen | "direct" | null>(() => (new URLSearchParams(query).get("view") === "editor" ? "direct" : null));
  const [appUrl, setAppUrl] = useState<string | null | undefined>(undefined);
  const [doc, setDoc] = useState<WorkspaceDoc | null>(null);
  const [warning, setWarning] = useState<string | null>(null);
  /** The camera lives in the view store (#15): Home sets it (the editor's zoom) but never reads it while rendering. */
  const viewApi = useViewApi();
  /** Ink v8 focus: the camera from before flying into a screen, and the screen to fly back out of. */
  const focusFrom = useRef<Camera | null>(null);
  const [returnFrom, setReturnFrom] = useState<{ id: string; camera: Camera } | null>(null);
  /** Focus on the canvas: the focused screen's frame the editor takes over, and the page the editor wants in it. */
  const [host, setHost] = useState<HostedFrame | null>(null);
  const [hostSrc, setHostSrc] = useState<string | null>(null);
  /** Full screen in focus (focusFull.ts): kept for the session, so focusing another screen keeps it. */
  const [full, setFullState] = useState(readFullScreen);
  const setFull = useCallback((on: boolean) => {
    setFullState(on);
    writeFullScreen(on);
  }, []);
  /** An option picked from its frame on the canvas (B9): the editor picks it on its board. */
  const [openPick, setOpenPick] = useState<string | null>(null);
  /** An option of the focused screen picked from its frame above it: the open editor keeps it (`n` tells two picks apart). */
  const [pickRequest, setPickRequest] = useState<{ letter: string; n: number } | null>(null);
  /** Ink v8: the splash plays once as the project opens (not with reduced motion), then the canvas arrives under it. */
  const arrived = useRef(false);
  const [splash, setSplash] = useState<"on" | "leaving" | "off">(() => {
    try {
      return typeof window.matchMedia === "function" && !window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "on" : "off";
    } catch {
      return "off";
    }
  });
  // Load perf: the canvas loads under the splash, so the splash goes as soon as the canvas shows the app (every screen's
  // frame or kept screenshot), once the wordmark is in (SPLASH_MIN_MS); SPLASH_MAX_MS at the latest.
  const [canvasUseful, setCanvasUseful] = useState(false);
  const splashAt = useRef(Date.now());
  useEffect(() => {
    if (splash !== "on") return;
    const left = (canvasUseful ? SPLASH_MIN_MS : SPLASH_MAX_MS) - (Date.now() - splashAt.current);
    const t = setTimeout(() => setSplash("leaving"), Math.max(0, left));
    return () => clearTimeout(t);
  }, [splash, canvasUseful]);
  useEffect(() => {
    if (splash !== "leaving") return;
    const t = setTimeout(() => setSplash("off"), 420);
    return () => clearTimeout(t);
  }, [splash]);
  const [routes, setRoutes] = useState<AppRoute[]>([]);
  const [reloadKey, setReloadKey] = useState(0);
  /** The base branch's app for screens on `main` (#386), via Compare with main (#303). */
  const [main, setMain] = useState<{ url?: string; note?: string; busy?: boolean }>({});
  const needMain = useCallback(() => {
    if (!api.compareMain) return;
    setMain({ note: "starting…", busy: true });
    api.compareMain(true).then(
      (info) => setMain(info.url ? { url: info.url } : { note: info.error ?? "the main app didn't start" }),
      (e: unknown) => setMain({ note: e instanceof Error ? e.message : String(e) }),
    );
  }, [api]);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** The session (ui-revamp §10.1): its name leads the breadcrumb and Hand off shows how many changes it sends. */
  const [session, setSession] = useState<SessionInfo | null>(null);
  const [handoffOpen, setHandoffOpen] = useState(false);
  // Sessions view (#1378): opened from the session name; the filter dims the screens the session didn't change.
  const [sessionsOpen, setSessionsOpen] = useState(false);
  const changedRoutes = useMemo(() => changedRoutesOf(session), [session]);
  /** Changes, grouped by screen: the screens' titles on the canvas, for the group labels (the editor's Changes too). */
  const titles = useMemo(() => screenTitles(doc?.screens ?? []), [doc]);
  /** Changes, undo on the canvas's panel: run a session action and follow the session it leaves. */
  const actOnSession = useCallback(
    async (action: SessionAction, body: { n?: number; steps?: number[] }) => {
      const res = await api.sessionAction!(action, body);
      setSession(res.session);
      return res;
    },
    [api],
  );
  /** The first run's layout (#1374): what the canvas's bar says, until it is closed or undone. */
  const [firstRun, setFirstRun] = useState<FirstRunInfo | null>(null);
  /** `change` (set and save the layout), for the load effect above it. */
  const saveLayout = useRef<(doc: WorkspaceDoc) => void>(() => undefined);
  // ---- #1375 / #1377 / #1379 ----
  /** The route the editor opens on when it isn't the screen's own (the screen with a state forced, #1375). */
  const [openAt, setOpenAt] = useState<string | null>(null);
  // Ink v8 (one canvas): the element clicked on the overview, selected when the focus opens.
  const [openSelect, setOpenSelect] = useState<string | null>(null);
  const [canvasAction, setCanvasAction] = useState<{ kind: "draft" | "note"; n: number } | null>(null);
  // Who else is in this project (Ink v8 §12.14); on the canvas you are on no screen.
  const people = usePeople();
  const [projectName, setProjectName] = useState<string | undefined>(undefined);
  useEffect(() => {
    api.getConfig?.().then((c) => setProjectName(c.project), () => {});
  }, [api]);
  const peopleHere = useMemo(() => byRoute(people.peers), [people.peers]);
  useEffect(() => {
    if (!open) presenceRoom().where(null, null);
  }, [open]);
  /** A component node was opened (#1377): the editor shows the component view. */
  const [openComponent, setOpenComponent] = useState<ComponentView | null>(null);
  /** The component library for the canvas (#1377): the catalog, and whether the app has the harness page. */
  const [catalog, setCatalog] = useState<{ components: CanvasLibrary["list"]; harness: boolean } | null>(null);
  useEffect(() => {
    if (!api.getComponentLibrary) return;
    let live = true;
    api.getComponentLibrary().then(
      (r) => live && setCatalog(r),
      () => undefined,
    );
    return () => {
      live = false;
    };
    // Read again when the editor closes: it may have added a component or a variant.
  }, [api, open, openComponent]);
  const library = useMemo<CanvasLibrary | null>(
    () =>
      catalog && api.getComponent
        ? {
            list: catalog.components,
            harness: catalog.harness,
            loadDetail: (id) => api.getComponent!(id),
            ...(api.getTokens ? { loadTokens: async () => (await api.getTokens!()).tokens } : {}),
            onOpen: setOpenComponent,
          }
        : null,
    [catalog, api],
  );
  /** The design check's inputs for the flow report (#1379). */
  const checks = useMemo<ReportChecks>(
    () => ({
      ...(api.getTokens ? { loadTokens: async () => (await api.getTokens!()).tokens } : {}),
      ...(api.listIntentional ? { loadIntentional: (srcs: readonly string[]) => api.listIntentional!(srcs) } : {}),
    }),
    [api],
  );
  /** The System tab's token detail (SystemView.tsx): the source lines that use a token. */
  const loadTokenRefs = useMemo(() => (api.getTokenRefs ? (name: string) => api.getTokenRefs!(name) : undefined), [api]);
  /** The pages changed after the session's handoff (#1379), read from its card in the Sessions view's data. */
  const [sinceHandoff, setSinceHandoff] = useState<string[]>([]);
  useEffect(() => {
    if (open || !session || !api.sessionCards) return;
    let live = true;
    api.sessionCards().then(
      (cards) => {
        const card = cards.find((c) => c.id === session.id);
        const n = card?.branch ? card.changesSinceHandoff : 0;
        // The changes made after the handoff are the session's last `n` steps.
        const routes = n > 0 ? changedRoutesOf({ cur: session.cur, steps: session.steps.filter((s) => s.n > session.cur - n) }) : [];
        if (live) setSinceHandoff(routes);
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [api, open, session]);
  /** Before and after on the canvas (#1369): each changed page's before shot, for the Changed chip's hold-B peek. */
  const [beforeShots, setBeforeShots] = useState<Record<string, BeforeShot>>({});
  useEffect(() => {
    if (open || !session || session.cur < 1 || !api.sessionShots) return setBeforeShots((cur) => (Object.keys(cur).length ? {} : cur));
    let live = true;
    api.sessionShots({ wait: false }).then(
      (shots) => live && setBeforeShots(beforeShotsOf(session, shots)),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [api, open, session]);
  /** The reports of the flows the session touched, built while the handoff sheet is open, by flow id. */
  const flowReports = useRef<Record<string, FlowReport>>({});
  useEffect(() => {
    if (open || !api.getSession) return;
    let live = true;
    api.getSession().then(
      (s) => live && setSession(s),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [api, open]);

  useEffect(() => {
    let live = true;
    void resolveAppUrl(api, query).then((u) => live && setAppUrl(u));
    const routesLoaded: Promise<AppRoute[]> = (api.getRoutes?.() ?? Promise.resolve({ routes: [] })).then(
      (r) => {
        if (live) setRoutes(r.routes);
        return r.routes;
      },
      () => [],
    );
    if (!api.getWorkspace) setDoc(defaultDoc());
    else
      api.getWorkspace().then(
        async (r) => {
          if (!live) return;
          if (r.warning) setWarning(r.warning);
          // First run (#1374): no layout saved yet, so lay the canvas out from the app's routes.
          const laid = r.fresh ? layoutFromRoutes(await routesLoaded) : null;
          if (!live) return;
          if (!laid) return setDoc(r.workspace);
          setFirstRun({ before: r.workspace, screens: laid.screens, sections: laid.sections, scan: "pending" });
          saveLayout.current(laid.doc);
        },
        () => live && setDoc(defaultDoc()),
      );
    return () => {
      live = false;
    };
  }, [api, query]);

  /**
   * Saves go out one at a time, the latest layout last. Two saves in flight can be written in
   * either order (seen in e2e: a slow save of the layout before a link landed after the save with
   * the link, and the arrow was gone after a reload), and the first run saves twice in a row.
   */
  const saving = useRef<{ busy: boolean; next: WorkspaceDoc | null }>({ busy: false, next: null });
  const save = useCallback(
    (doc: WorkspaceDoc) => {
      if (!api.saveWorkspace) return;
      const q = saving.current;
      if (q.busy) {
        q.next = doc;
        return;
      }
      q.busy = true;
      api
        .saveWorkspace(doc)
        .catch((e: unknown) => setWarning(`Could not save the canvas layout: ${(e as Error).message}`))
        .finally(() => {
          q.busy = false;
          const next = q.next;
          q.next = null;
          if (next) save(next);
        });
    },
    [api],
  );
  const change = useCallback(
    (next: WorkspaceDoc) => {
      setDoc(next);
      if (saveTimer.current) clearTimeout(saveTimer.current);
      saveTimer.current = setTimeout(() => save(next), 150);
    },
    [save],
  );
  saveLayout.current = change;

  // ── Omnibar 2 to 4 (#1358, #1359, #1360; ui-revamp §11.4 to §11.6): asking from the canvas home,
  // tickets, and the recipes under Recent. The pieces are ./sessionPrompt.tsx, ./OmnibarBar.tsx and
  // ./TicketDraft.tsx; this block only connects them to the session and the layout. ──
  const docRef = useRef(doc);
  docRef.current = doc;
  /** A screen to select and bring into view (a new screen the agent just made). */
  const [focus, setFocus] = useState<{ id: string } | null>(null);
  const refreshSession = useCallback(() => {
    api.getSession?.().then(setSession, () => undefined);
  }, [api]);
  // Component proposals (Ink's Scratch rule): their sheets in Scratch and the panel's actions (./app/useCanvasProposals.ts).
  const proposalsUi = useCanvasProposals({
    api,
    doc,
    docRef,
    change,
    onChanged: useCallback(() => {
      setReloadKey((k) => k + 1);
      refreshSession();
    }, [refreshSession]),
  });
  /** An editor made a proposal: its sheet goes in Scratch now (the list catches up on its own). */
  const onProposal = useCallback(
    (p: ProposalInfo) => {
      const cur = docRef.current;
      if (cur) change(withProposalSheet(cur, p.name));
      void proposalsUi.refresh();
    },
    [change, proposalsUi.refresh],
  );
  const prompt = useSessionPrompt({
    api,
    appUrl,
    screens: doc?.screens ?? NO_SCREENS,
    onNewScreen: (route) => {
      const cur = docRef.current;
      if (!cur) return;
      const added = addScreen(cur, route, "desktop");
      change(added.doc);
      setFocus({ id: added.id });
    },
    onChanged: () => {
      // Fresh frames show the edit; the session has a new step.
      setReloadKey((k) => k + 1);
      refreshSession();
    },
  });
  // The Design system page: tokens, their uses, keeping a value, and asking for a change to a token or a component.
  const system = useMemo(
    () =>
      systemApi(api, () => {
        setReloadKey((k) => k + 1);
        refreshSession();
      }),
    [api, refreshSession],
  );
  // Start from zero (Ink v8): the launcher opens a new project with `?build=<description>`; once the canvas is
  // loaded the agent writes the first screen from it, and the parameter leaves the address so a reload doesn't redo it.
  const buildAsked = useRef(false);
  const buildPrompt = new URLSearchParams(query).get("build");
  useEffect(() => {
    if (!buildPrompt || buildAsked.current || !doc || !api.newPrototype) return;
    buildAsked.current = true;
    prompt.buildScreen(buildPrompt);
    try {
      const u = new URL(window.location.href);
      u.searchParams.delete("build");
      window.history.replaceState(window.history.state, "", u.toString());
    } catch {
      /* not a browser address (tests) */
    }
  }, [buildPrompt, doc, api, prompt]);
  const tickets = useTickets(api);
  // P1-6: the canvas's Crit deck (its sheet, and building the deck from the screens, their options and notes).
  const crit = useCritDeck({ api, doc, boards });
  const [ticketFor, setTicketFor] = useState<TicketSubject | null>(null);
  const openTicket = (text: string, screen: Screen | null) => {
    const shoot = api.exportImage;
    tickets.check();
    setTicketFor({
      title: text,
      ...(screen ? { screen: { route: screen.route, viewport: viewportLabel(screen), ...(screen.theme ? { theme: screen.theme } : {}), ...(screen.dataState ? { dataState: screen.dataState } : {}) } } : {}),
      ...(session ? { session: { id: session.id, name: session.name } } : {}),
      ...(shoot && screen && !screen.branch ? { shot: () => shoot({ scale: 1, route: screen.route, width: screen.w, height: screen.h }) } : {}),
    });
  };
  /** `#` in the omnibar: a session named for the issue; its handoff PR will say `Closes #n`. */
  const startFromIssue = async (issue: OmnibarIssue) => {
    if (!api.sessionAction) return;
    try {
      const res = await api.sessionAction("new", { name: issue.title ? `#${issue.number} ${issue.title}` : `#${issue.number}` });
      setSession(res.session);
      if (res.session && api.startFromIssue) tickets.set(await api.startFromIssue({ ...issue, session: res.session.id }));
      if (res.files.length) setReloadKey((k) => k + 1);
    } catch (e) {
      setWarning(`Could not start a session from #${issue.number}: ${(e as Error).message}`);
    }
  };
  // Recipes (#1381), the team's and the built-in ones: under Recent in the empty omnibar. There is
  // no composer here, so picking one puts its text in the omnibar's input.
  const [recipes, setRecipes] = useState<Recipe[]>([]);
  useEffect(() => {
    if (!api.getRecipes) return;
    let live = true;
    api.getRecipes().then(
      (r) => live && setRecipes(r),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [api]);
  const recipeCommands = useMemo(
    () =>
      recipes.map(
        (r): Command => ({ id: `recipe-${r.name}`, title: `Recipe: ${r.name}`, group: "Prompt", keywords: `saved prompt ${r.prompt}`, section: "recent", fill: recipeText(r), run: () => undefined }),
      ),
    [recipes],
  );

  if (openComponent) {
    // #1377: a component node was opened: the editor's component view; back returns to the canvas.
    return (
      <App
        api={api}
        search={query}
        initialComponent={openComponent}
        onCanvas={() => {
          setOpenComponent(null);
          setReloadKey((k) => k + 1);
        }}
      />
    );
  }
  /** The Library's "Add to canvas" in an editor (#1377): a node in the layout kept here. */
  const addToCanvas =
    doc && catalog?.harness !== false
      ? (c: Parameters<typeof newNodeSize>[0] & ComponentView): "added" | "exists" => {
          if (componentNodeFor(doc, c)) return "exists";
          change(addComponent(doc, c, newNodeSize(c)).doc);
          return "added";
        }
      : undefined;
  if (open === "direct") {
    const toCanvas = () => {
      setOpen(null);
      setOpenAt(null);
      // Fresh frames, so the screen shows what was just edited.
      setReloadKey((k) => k + 1);
    };
    // Ink v8: the editor's Frame and Sticky tools go back to the overview and add a draft frame or a note there.
    const onCanvasAction = (kind: "draft" | "note") => {
      setCanvasAction((cur) => ({ kind, n: (cur?.n ?? 0) + 1 }));
      toCanvas();
    };
    return <App api={api} search={query} onCanvas={toCanvas} onCanvasAction={onCanvasAction} onProposal={onProposal} {...(addToCanvas ? { onAddToCanvas: addToCanvas } : {})} />;
  }
  if (!doc) return <Splash label="Opening the canvas…" />;
  // Ink v8 focus on the canvas: a screen's editor is laid over the canvas, on that screen's own live frame. The canvas
  // stays (Esc flies back out with nothing reloaded); only the bars change.
  const focusScreen = open ? (doc.screens.find((s) => s.id === open.id) ?? open) : null;
  const leaveFocus = () => {
    focusFrom.current = null;
    setOpen(null);
    setOpenAt(null);
    setHost(null);
    setHostSrc(null);
  };
  const arriving = !arrived.current && !returnFrom;
  // Load perf: the canvas is mounted under the splash (its screens' frames load while the splash plays); it arrives
  // (the camera's settle, the bars sliding in) once the splash starts to leave.
  if (splash !== "on") arrived.current = true;
  const options: Record<string, number> = {};
  /** Ink v8 (B9): each screen's options as frames above it on the canvas: generating (no url yet) or live. */
  const optionFrames: Record<string, OptionFrame[]> = {};
  for (const [id, b] of Object.entries(boards)) {
    const n = optionCount(b);
    if (n > 0 && doc.screens.some((s) => s.id === id)) options[id] = n;
    if (!doc.screens.some((s) => s.id === id)) continue;
    const frames = boardFrames(b);
    if (frames) optionFrames[id] = frames;
  }
  const editor = focusScreen ? (
    <div className="ip-focus-editor" data-testid="focus-editor">
      <FocusedApp
        key={focusScreen.id}
        api={api}
        search={query}
        variantsClient={variantsClient}
        focused
        focusLabel={focusScreen.label}
        {...(appUrl ? { initialAppUrl: appUrl } : {})}
        host={host}
        onHostSrc={setHostSrc}
        onHostViewport={(v) => {
          // A preset is a size of its own: it leaves full screen, and the screen takes that size.
          setFull(false);
          if (v !== "fit") change(setScreenSettings(doc, focusScreen.id, sizeSettings(v)));
        }}
        onHostZoom={(pct) => {
          // Full screen is 1:1: a zoom leaves it (back to the fitted screen); a zoom then zooms from there.
          if (full) setFull(false);
          else viewApi.getState().setCamera((c) => (c ? zoomHosted(c, pct) : c));
        }}
        full={full}
        onFull={setFull}
        initialRoute={openAt ?? focusScreen.route}
        {...(openSelect ? { initialSelect: openSelect } : {})}
        {...(openPick ? { initialPick: openPick } : {})}
        {...(pickRequest ? { pickRequest } : {})}
        {...(addToCanvas ? { onAddToCanvas: addToCanvas } : {})}
        onProposal={onProposal}
        {...(focusScreen.viewport !== "custom" ? { initialViewport: focusScreen.viewport } : {})}
        onCanvas={leaveFocus}
        onCanvasAction={(kind) => {
          setCanvasAction((cur) => ({ kind, n: (cur?.n ?? 0) + 1 }));
          leaveFocus();
        }}
        board={boards[focusScreen.id] ?? NO_BOARD}
        onBoard={(next) => setBoardFor(focusScreen.id, next)}
        optionsView={optionsView}
        onOptionsView={setOptionsView}
      />
    </div>
  ) : null;
  return (
    <ScreenTitlesContext.Provider value={titles}>
    <div className="ip-focus-stack" data-focused={focusScreen ? "" : undefined}>
    {splash !== "off" && <Splash label="Opening the canvas…" leaving={splash === "leaving"} {...(splash === "on" ? { onSkip: () => setSplash("leaving") } : {})} />}
    <Canvas
      arrive={arriving}
      {...(session && api.sessionAction ? { onChangeAct: actOnSession } : {})}
      arriveHeld={splash === "on"}
      onUseful={() => setCanvasUseful(true)}
      {...(session ? { sessionName: session.name, changeCount: session.cur } : {})}
      {...(session && api.sessionHandoff ? { onHandOff: () => setHandoffOpen(true) } : {})}
      {...(api.sessionCards && api.sessionAction ? { onSessions: () => setSessionsOpen(true) } : {})}
      {...(session ? { changedRoutes } : {})}
      appUrl={appUrl}
      doc={doc}
      onChange={change}
      routes={routes}
      onFocusStart={(from) => {
        focusFrom.current = from;
      }}
      returnFrom={returnFrom}
      hosting={focusScreen ? { id: focusScreen.id, src: hostSrc, area: hostArea, full, areaElement: hostAreaElement } : null}
      onHost={setHost}
      {...(session ? { steps: session.steps } : {})}
      onReturned={() => setReturnFrom(null)}
      onOpen={(s, at) => {
        // The editor takes the screen's frame as it is, on its own page (no reload); only a state's route moves it.
        setHostSrc(at?.route && appUrl ? urlOn(appUrl, at.route) : null);
        setOpenAt(at?.route ?? null);
        setOpenSelect(at?.select ?? null);
        setOpenPick(at?.pick ?? null);
        setOpen(s);
      }}
      {...(library ? { library } : {})}
      system={system}
      checks={checks}
      projectApi={api}
      {...(loadTokenRefs ? { loadTokenRefs } : {})}
      sinceHandoff={sinceHandoff}
      beforeShots={beforeShots}
      warning={warning}
      reloadKey={reloadKey}
      options={options}
      optionFrames={optionFrames}
      onPickOption={(s, letter) => {
        if (focusScreen?.id === s.id) setPickRequest((cur) => ({ letter, n: (cur?.n ?? 0) + 1 }));
      }}
      onDiscardOptions={(s) => setBoardFor(s.id, { kind: "none" })}
      onCritDeck={(ids, title) => void crit.open(ids, title)}
      optionsView={optionsView}
      firstRun={firstRun}
      onFirstRun={setFirstRun}
      mainUrl={main.url ?? null}
      mainNote={api.compareMain ? (main.note ?? null) : "needs the Inspa CLI"}
      {...(api.compareMain && !main.busy ? { onNeedMain: needMain } : {})}
      {...(api.listNotes ? { loadNotes: () => api.listNotes!() } : {})}
      {...(api.canvasShotUrl ? { shotUrl: (q: CanvasShotQuery) => api.canvasShotUrl!(q) } : {})}
      canNewScreen={!!api.newPrototype}
      focus={focus}
      // Omnibar 2 to 4 (#1358, #1359, #1360): asking, tickets, `#`, recipes, the resting bar.
      onAsk={prompt.ask}
      askBlocked={prompt.blocked}
      working={prompt.working}
      onCreateTicket={(t, screen) => openTicket(t.text, screen)}
      screenExtra={(s) => (
        <>
          <ScreenPeople peers={peopleHere.get(s.route)} />
          <TicketChips tickets={ticketsOnRoute(tickets.list, s.route)} max={1} />
        </>
      )}
      people={<People people={people} />}
      {...(projectName ? { project: projectName } : {})}
      share={
        <>
          <SendToEngineers api={api} />
          <ShareMenu api={api} />
        </>
      }
      action={canvasAction}
      {...(proposalsUi.proposals ? { proposals: proposalsUi.proposals } : {})}
      {...(proposalsUi.actions ? { proposalActions: proposalsUi.actions } : {})}
      {...(api.uploadScratchImage ? { onUploadImage: async (data: string) => (await api.uploadScratchImage!(data)).name } : {})}
      crumbExtra={<TicketChips tickets={ticketsOfSession(tickets.list, session?.id)} max={2} />}
      moreCommands={recipeCommands}
      {...(api.openIssues && api.sessionAction ? { issues: { load: () => api.openIssues!(), start: (i: OmnibarIssue) => void startFromIssue(i) } } : {})}
      onBuild={prompt.buildScreen}
      restingBar={({ chips, open: openOmnibar, ask, blocked, ticket }) => (
        <OmnibarBar
          chips={chips}
          bar={prompt.bar}
          mac={isMac()}
          onOpen={openOmnibar}
          onCancel={prompt.cancel}
          onDismiss={prompt.dismiss}
          onViewChanges={prompt.viewChanges}
          {...(ask ? { onAsk: ask } : {})}
          askBlocked={blocked}
          {...(ticket ? { onTicket: ticket } : {})}
        />
      )}
    />
    {prompt.ui}
    {crit.sheet}
    {ticketFor && (
      <TicketDraftSheet
        subject={ticketFor}
        unavailable={tickets.unavailable}
        {...(tickets.create
          ? { onCreate: (draft) => tickets.create!(draft, { ...(ticketFor.session?.id ? { session: ticketFor.session.id } : {}), ...(ticketFor.screen ? { route: ticketFor.screen.route } : {}) }) }
          : {})}
        onClose={() => setTicketFor(null)}
      />
    )}
    {handoffOpen && session && api.sessionHandoff && (
      <SessionHandoffSheet
        session={session}
        leftOut={scratchLeftOut(doc.scratch ?? [])}
        onHandoff={(req) => {
          // #1379: the reports of the flows the session touched go with the handoff, for the PR body.
          const touched = new Set(flowsOf(doc).filter((f) => flowTouched(doc, f, changedRoutes)).map((f) => f.id));
          const reports = Object.entries(flowReports.current).filter(([id]) => touched.has(id)).map(([, r]) => flowReportPayload(r));
          return api.sessionHandoff!({ ...req, ...(reports.length ? { flowReports: reports } : {}) });
        }}
        onClose={() => setHandoffOpen(false)}
        {...(api.sessionDiff ? { onLoadDiff: (exclude: number[]) => api.sessionDiff!({ exclude }) } : {})}
        {...(api.sessionCheck ? { onLoadCheck: (exclude: number[]) => api.sessionCheck!(exclude) } : {})}
      />
    )}
    {/* #1379: while the handoff sheet is open, the touched flows' reports are read from the app, unseen. */}
    {handoffOpen &&
      session &&
      flowsOf(doc)
        .filter((f) => flowTouched(doc, f, changedRoutes))
        .slice(0, 5)
        .map((f) => (
          <FlowReportRunner
            key={f.id}
            doc={doc}
            flow={f}
            appUrl={appUrl}
            reloadKey={reloadKey}
            changedRoutes={changedRoutes}
            sinceHandoff={sinceHandoff}
            checks={checks}
            {...(api.canvasShotUrl ? { shotUrl: (q: CanvasShotQuery) => api.canvasShotUrl!(q) } : {})}
            onReport={(r) => {
              flowReports.current = { ...flowReports.current, [f.id]: r };
            }}
          />
        ))}
    {sessionsOpen && api.sessionCards && api.sessionAction && (
      <SessionsSheet
        load={() => api.sessionCards!()}
        act={(action, body) => api.sessionAction!(action, body)}
        cardExtra={(card) => <TicketChips tickets={ticketsOfSession(tickets.list, card.id)} />}
        onChanged={({ result }) => {
          setSession(result.session);
          // The files moved (another session is on the canvas): fresh frames show them.
          if (result.files.length) setReloadKey((k) => k + 1);
        }}
        onClose={() => setSessionsOpen(false)}
      />
    )}
    {editor}
    </div>
    </ScreenTitlesContext.Provider>
  );
}
