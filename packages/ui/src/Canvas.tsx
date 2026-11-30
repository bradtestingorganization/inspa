/**
 * Canvas home view (#327): every screen the designer laid out, each a live frame of the
 * running app at a route and viewport. Pan (drag empty space, space+drag, trackpad scroll),
 * zoom (Ctrl/⌘+scroll, pinch, +/−, Zoom to fit), add screens, drag them by the title bar,
 * rename, delete (with Undo), and double-click (or select + Enter) to open the editor.
 *
 * Screens outside the view, or too small to read (zoomed far out), don't keep an iframe running:
 * they show a cached screenshot (#415, ./CanvasShot.tsx; the name until it loads); the selected
 * screen always stays live (#328).
 *
 * Screen settings (#328, ./CanvasScreenSettings.tsx): each screen has its own viewport (preset or
 * custom size), forced theme (sent to its frame's overlay as `inspa:force-theme`) and data
 * state (in its frame's URL), and can be duplicated (Settings → Duplicate, or Ctrl/⌘+D).
 * A screen's branch (#386) is the design session (default) or `main`: a main screen's frame
 * loads the base branch's app (`mainUrl`, the Compare with main server, #303).
 *
 * Sections and multi-select (#330): Shift+click or Shift+drag a marquee to select several screens,
 * drag any of them to move them together, Align left/top and Distribute evenly. Sections
 * (the Canvas grouping docs page, ./CanvasSections.tsx): Wrap in section (Ctrl/⌘+Alt+G, + Section) or the
 * Section tool (Shift+S); a screen or note dropped inside joins, dragged out leaves; the box hugs or
 * grows, resizes with its handles, and its label moves it with everything in it. A drag is shown
 * through the same model function as its drop (`shown`). Everything is saved in `.inspa/workspace.json`.
 *
 * Flows and Present (#331): **Link** on a screen, then click another screen, draws an arrow (the
 * second screen comes next in a flow); the left bar's **Flows** tab (./CanvasFlows.tsx) creates named flows and orders their
 * screens. **Present** (in the panel, or ⌘K → "Present flow…") shows the flow full screen with
 * every Inspa tool off (./Present.tsx).
 *
 * Zoom rendering (#1366): the layer is scaled with a CSS transform. While the camera moves it is
 * its own compositor layer (`will-change: transform`, cheap to pan and zoom); `CAMERA_SETTLE_MS`
 * after the last move the hint is dropped (at 50% zoom and up), so the browser draws the screens
 * again at the zoom they are shown at and live frames are sharp, not a stretched bitmap. The
 * options that were weighed are in https://inspa.app/docs/ui-architecture.html. Screen titles and section names are
 * scaled back by `titleScale`, so they keep one size on screen and are never clipped.
 * A wheel/pinch zoom or a pan (not focused on a screen) never renders React while it moves: the layer
 * glides there by itself (`glide`, `glideStep`) and React gets the camera once it rests; the zoom
 * menu and the + / − keys animate like the focus flight (`flyTo`). Every screen's live frame starts when the
 * canvas opens and is never unmounted (preload, `nextFrames` in ./canvasLoad.ts), so zooming and panning reload nothing.
 *
 * The Screens sidebar (#1365) is ./CanvasOutline.tsx; the first run's layout from the app's
 * routes, its bar and its link scan (#1374) are ./canvasAutoLayout.ts and ./CanvasFirstRun.tsx.
 *
 * States beside a screen (#1375) are ./CanvasStates.tsx; components on the canvas (#1377) are
 * ./CanvasComponentNode.tsx; a flow's Report (#1379) is ./FlowReport.tsx. Each has a small,
 * marked insertion point here.
 */
import type { SessionStep } from "./api/session.js";
import { CanvasScratch } from "./CanvasScratch.js";
import { CanvasBlankDrafts } from "./CanvasBlankDraft.js"; // #236
import { addBlankDraft, BLANK_DRAFT_SIZE, blankDraftsOf, withBlankDrafts } from "./blankDraftModel.js";
import { type DraftCodegen, fakeDraftCodegen } from "./draftCodegen.js";
import { initialProps } from "./library.js";
import {
  addDraft,
  addImage,
  addNote as addScratchNote,
  DRAFT_SIZE,
  draftPrompt,
  NOTE_SIZE,
  removeItem,
  type ScratchItem,
  scratchLabel,
  withScratch,
} from "./scratchModel.js";
import { useCanvasSketch } from "./CanvasSketch.js"; // Ink v8 H3: drawing on the empty canvas
import type { SketchAttachment } from "./sketchImage.js";
import { CanvasSections } from "./CanvasSections.js"; // sections (the Canvas grouping docs page)
import { addToScratch } from "./canvasGroupsModel.js"; // Ink v8 B2
import { Icon } from "./Icon.js";
import { type FullBox, fullBoxIn, fullScreenFit, sameBox } from "./focusFull.js"; // full screen in focus
import {
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type WheelEvent as ReactWheelEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { AppRoute } from "./api.js";
import {
  addRoutesGrouped,
  examplesFromLinks,
  flowsFromLinks,
  missingPages,
  type PageLinks,
  removeSectionAndScreens,
  routePath,
  routesNeedingExample,
  tidyCanvas,
} from "./canvasAutoLayout.js";
import { type FirstRunInfo, FirstRunBar, LinkScan } from "./CanvasFirstRun.js";
import { CanvasOutline } from "./CanvasOutline.js";
import { CanvasDragged, type SectionResize } from "./CanvasDragged.js";
import { CANVAS_TRANSIENT, useView, useViewApi, useViewEffect } from "./stores/viewStore.js";
import { CanvasMarquee } from "./CanvasMarquee.js";
import { CanvasSectionDraft } from "./CanvasSectionDraft.js";
import { CanvasComponentNodes, type CanvasLibrary, ComponentPicker, isComponentDrag, readComponentDrag } from "./CanvasComponentNode.js"; // #1377
import { newNodeSize } from "./canvasComponents.js"; // #1377
import type { CatalogComponent } from "./components.js"; // #1377
import { CanvasStates } from "./CanvasStates.js"; // #1375
import { CanvasPinned } from "./CanvasPinned.js"; // #234
import { PinStateDialog, type PinStateRequest } from "./PinStateDialog.js"; // #234
import { routeOf } from "./stateRecipe.js"; // #234
import { type BeforeShot, CanvasPeek } from "./CanvasChanged.js"; // #1369
import { FlowReportSheet, type ReportChecks } from "./FlowReport.js"; // #1379
import { CanvasFlows } from "./CanvasFlows.js";
import { CanvasScreens, samePage } from "./CanvasScreens.js"; // #145: the screens layer
import { useCanvasScreenSrcs } from "./canvasScreenSrcs.js"; // #233: the blast radius
import { critCommandTitle, critScreensOf } from "./critDeckInputs.js"; // P1-6: crit deck
import { SystemCanvas, type SystemRun, type SystemTokensApi } from "./SystemCanvas.js"; // the Design system page
import { type CanvasPage, pageOf, type SystemTarget, targetDetail, targetLabel, withPage } from "./systemCanvasModel.js";
import { type CanvasShotQuery, SHOT_BOOT } from "./CanvasShot.js";
import { readAppTheme, saveAppTheme, shotTheme } from "./appTheme.js";
import { CanvasOptions, type OptionFrame, optionLayout } from "./CanvasOptions.js";
import type { OptionsView } from "./OptionsTab.js";
import { CanvasLoading, CanvasLoadingCard, LOADING_FADE_MS } from "./CanvasLoading.js";
import { canvasUseful, loadConcurrency, nextFrames } from "./canvasLoad.js";
import { CanvasPanel, type CanvasPanelProps } from "./CanvasPanel.js";
import { useScreenChecks } from "./screenChecks.js";
import { DesignEmptyProject, type DesignEmptyApi } from "./DesignEmpty.js";
import { canvasAllClear, sumFindings } from "./designEmptyModel.js";
import { ghost } from "./motion.js";
import { CanvasScreenSettings } from "./CanvasScreenSettings.js";
import type { DesignerNoteInfo } from "./api.js";
import { CommandPalette, type OmnibarIssues } from "./CommandPalette.js";
import { type Command, isMac } from "./commands.js";
import { type OmnibarAsk, type OmnibarChip, type OmnibarLevel, type OmnibarTicket, targetChips } from "./palette/omnibar.js";
import { boundCamera, gridSpacing, readoutStep, ZOOM_PRESETS } from "@inspa/editor/pure";
import { planCanvasLod } from "./canvasLod.js";
import { CanvasMenu } from "./CanvasMenu.js";
import { CanvasMinimap } from "./CanvasMinimap.js";
import { useCanvasVerbs } from "./CanvasVerbs.js"; // #1359, #1360: T and the wheel on the canvas home
import { Select } from "./kit/index.js";
import { InspaHome } from "./shell/InspaHome.js";
import { MakeItReal } from "./modes/index.js"; // Make it real (#136)
import { Menu as ShellMenu } from "./shell/Menu.js";
import { Present } from "./Present.js";
import { type ComponentAction, SystemView } from "./SystemView.js"; // the System tab
import { type LiveCheck, showScreenCheck, useLiveCheck } from "./designCheckBus.js";
import type { TokenRef } from "./tokenUsage.js";
import { type DataStates, parseDataStates, PROTOCOL_VERSION } from "./protocol.js";
import { screenChanged, urlPath } from "./sessionScreens.js"; // #1378: "Only screens this session changed"
import { CanvasProposals, ProposalPanel, type ProposalActions } from "./CanvasProposals.js"; // component proposals in Scratch
import type { ProposalInfo } from "./api/proposals.js";
import {
  addAllPages,
  addComponent,
  addScreen,
  addToFlow,
  componentBox,
  componentsOf,
  extraBounds,
  boundsOf,
  SCREEN_GAP,
  moveComponent,
  removeComponent,
  resizeComponent,
  setComponentRows,
  setScreenStates,
  stateRoute,
  statesFor,
  pinState,
  renamePinnedState,
  removePinnedState,
  connectScreens,
  createFlow,
  flowScreens,
  flowsOf,
  moveInFlow,
  nextFlowName,
  removeFlow,
  removeFromFlow,
  renameFlow,
  type AlignMode,
  alignScreens,
  type Bounds,
  type Camera,
  drawSection,
  EMPTY_SECTION,
  fitSection,
  layoutSections,
  moveItems,
  putInSection,
  resizeSection,
  type DistributeAxis,
  distributeScreens,
  duplicateScreen,
  MIN_LIVE_ZOOM,
  fitCamera,
  glideStep,
  wheelIntent,
  wheelZoomFactor,
  clampZoom,
  moveScreens,
  moveSection,
  removeScreen,
  removeSection,
  renameScreen,
  renameSection,
  resolveSize,
  type Screen,
  type ScreenSizeId,
  SIZE_OPTIONS,
  screenRoute,
  type ScreenSettings,
  screenTitle,
  screensInRect,
  sectionsOf,
  flowArrows,
  setScreenSettings,
  TITLE_BAR,
  titleScale,
  viewportLabel,
  type WorkspaceDoc,
  zoomAt,
} from "./canvasModel.js";

export interface CanvasProps {
  appUrl: string | null | undefined;
  doc: WorkspaceDoc;
  onChange: (doc: WorkspaceDoc) => void;
  routes: AppRoute[];
  /** Open the editor on a screen; `at.route` opens it on that route instead (the screen with a state forced, #1375). */
  onOpen: (s: Screen, at?: { route?: string; select?: string; pick?: string }) => void;
  /**
   * Ink v8 focus: opening a screen first flies the camera into it (420ms) while the rest of the canvas fades back,
   * then the editor opens. Called with the camera from before, so coming back can fly out to it.
   */
  onFocusStart?: (from: Camera) => void;
  /** Back from a screen's editor (Ink v8 focus): start zoomed in on it, then fly out to `camera` and bring the rest back. */
  returnFrom?: { id: string; camera: Camera } | null;
  /**
   * Ink v8 focus on the canvas: the screen whose editor is open over the canvas. Its live frame on the canvas is the
   * editor's frame (no new screen, no reload), the canvas's own bars give way to the editor's, and the camera stays
   * free to pan and zoom. `src` is the page the editor wants in it; `area` is where the editor leaves the canvas
   * visible (its centre, in client coordinates), for fitting the screen. Null when no screen is focused. `full`: full
   * screen (focusFull.ts), the frame resized to fill `area` at 1:1; `areaElement` is the element `area` measures, watched
   * for size changes while full.
   */
  hosting?: { id: string; src?: string | null; area?: () => DOMRect | null; full?: boolean; areaElement?: () => Element | null } | null;
  /** The focused screen's frame and the box around it, for the editor laid over the canvas; null when it goes. */
  onHost?: (h: HostedFrame | null) => void;
  /** The session's steps, for the right panel's Changes (Ink v8). */
  steps?: readonly SessionStep[];
  /** Arriving from the splash (Ink v8): the canvas fades in, zooms in from further out, panels slide in, the dock rises. */
  arrive?: boolean;
  /**
   * Load perf: the canvas is mounted under the splash so its screens' frames load while it plays; held, it waits there
   * (camera further out, nothing animating) and arrives when this turns false.
   */
  arriveHeld?: boolean;
  /** Load perf: every screen shows the app (its live frame or its kept screenshot): the splash may go. Said once. */
  onUseful?: () => void;
  onReturned?: () => void;
  /** Components on the canvas (#1377): the component library. Omitted = no + Component and no nodes drawn. */
  library?: CanvasLibrary;
  /**
   * The Design system page (the Design system canvas docs page): reading, previewing and changing tokens, and asking the
   * agent for a change to a token or a component. Omitted = the page shows what it can read without them.
   */
  system?: SystemTokensApi;
  /** Flow report (#1379): the tokens and intentional marks its off-system count needs. */
  checks?: ReportChecks;
  /**
   * The Design tab with nothing selected (#146): the project's facts (framework, styling, tokens, components, agent)
   * are read from these. Omitted = the panel shows the session there instead.
   */
  projectApi?: DesignEmptyApi;
  /** The System tab's token detail: the source lines that use a token (`GET /api/tokens/usage`); omitted = not listed. */
  loadTokenRefs?: (name: string) => Promise<{ refs: TokenRef[]; truncated: boolean }>;
  /** Flow report (#1379): the pages changed after the session's handoff, when it has one. */
  sinceHandoff?: string[];
  /** Before and after (#1369): each changed page's before shot, by page path, for the hold-B peek. Omitted = the chip only. */
  beforeShots?: Record<string, BeforeShot>;
  /** Shown above the canvas (e.g. a corrupt workspace file was moved aside). */
  warning?: string | null;
  /** Bumped when the app hot-reloads, so live frames show the change. */
  reloadKey?: number;
  /**
   * Options stay in the editor (#521): screens with an options run (planning, generating or ready),
   * by id → how many. Each shows an "N options" chip in its title bar; the chip opens the editor,
   * where the board is. Nothing else about a run is drawn on the canvas.
   */
  options?: Record<string, number>;
  /** Ink v8 (B9): each screen's options, drawn as frames above it. */
  optionFrames?: Record<string, OptionFrame[]>;
  /** Pick an option of the focused screen from its frame (the editor keeps it); omitted = Pick opens the screen to pick there. */
  onPickOption?: (s: Screen, letter: string) => void;
  /** Drop a screen's options (none kept). */
  onDiscardOptions?: (s: Screen) => void;
  /**
   * Crit deck (P1-6): make a review deck of these screens, in this order (the selection in canvas order, or a flow in
   * flow order); `title` names the deck (a flow's name). Omitted = no Crit deck on the canvas.
   */
  onCritDeck?: (screenIds: string[], title?: string) => void;
  /** The Options tab's View (#148): Phone draws the focused screen's option frames at the phone width. */
  optionsView?: OptionsView;
  /** Select this screen and bring it into view; a new object = a new request. */
  focus?: { id: string } | null;
  /** The base branch's app (#386 → #303), once it serves; screens on `main` load it. */
  mainUrl?: string | null;
  /** Start the base branch's app for screens on `main`; omitted = it can't be started (now). */
  onNeedMain?: () => void;
  /** Why the base app isn't available (starting, or the error), shown on `main` screens. */
  mainNote?: string | null;
  /** Designer notes (#290/#299) for Present's presenter notes (#331); omitted = none. */
  loadNotes?: () => Promise<DesignerNoteInfo[]>;
  /**
   * + New screen (#436 → #1358): the agent can write a prototype page. The button opens the omnibar on
   * the session, where "Describe a new screen" is asked (ui-revamp §11.4); the form it used to open is gone.
   */
  canNewScreen?: boolean;
  /** Cached screenshots (#415, ./CanvasShot.tsx): the image URL for a screen without a live frame. Omitted = name only. */
  shotUrl?: (q: CanvasShotQuery) => string;
  /** The session's name: the first part of the breadcrumb (ui-revamp §10.1). Omitted = "Canvas". */
  sessionName?: string;
  /** How many changes Hand off will send. */
  changeCount?: number;
  /** Open the handoff sheet; omitted = no Hand off here. */
  onHandOff?: () => void;
  /** Changes, undo in the right panel: run a session action and follow its session. Omitted = the list has no undo. */
  onChangeAct?: CanvasPanelProps["onAct"];
  /** Sessions view (#1378): the session name in the breadcrumb opens it. Omitted = the name is plain text. */
  onSessions?: () => void;
  /**
   * The pages the session changed (#1378, ./sessionScreens.ts). Given, the outline offers "Only screens
   * this session changed", which dims every other screen, and their rows get a dot (#1365). Omitted = no filter.
   */
  changedRoutes?: string[];
  /**
   * The omnibar's "Ask the agent" on the canvas (#1357): the prompt, its level (session, or screen
   * with that screen). Omitted = the row is shown but can't run; Omnibar 2 (the resting bar, session
   * and screen prompts) wires it.
   */
  onAsk?: (ask: OmnibarAsk, screen: Screen | null) => void;
  /** Why asking can't run right now, or null; omitted = it can whenever `onAsk` is given. */
  askBlocked?: (level: OmnibarLevel, options: number) => string | null;
  /** The omnibar's "Create a ticket" (ui-revamp §11.5); omitted = shown disabled. Omnibar 3 wires it. */
  onCreateTicket?: (ticket: OmnibarTicket, screen: Screen | null) => void;
  // ---- Omnibar 2 to 4 (#1358, #1359, #1360): everything below is drawn or decided by the caller (Home). ----
  /** The resting bar (./OmnibarBar.tsx), above the tool group: gets the omnibar's chips and a way to open it. */
  restingBar?: (ctx: {
    chips: readonly OmnibarChip[];
    open: () => void;
    /** Ask from the bar itself (typed in place): the same as the omnibar's Ask. */
    ask?: (ask: OmnibarAsk) => void;
    blocked: (level: OmnibarLevel, options: number) => string | null;
    ticket?: (ticket: OmnibarTicket) => void;
  }) => ReactNode;
  /** Blank drafts' Make code (#236): the drafts lane's codegen; omitted = the fake, which writes nothing and says so. */
  draftCodegen?: DraftCodegen;
  /** Build a Scratch draft or sketch (Ink v8): the agent writes a new route from this prompt (a sketch also sends its image). Omitted = no Build. */
  onBuild?: (prompt: string, name?: string, sketch?: SketchAttachment) => void;
  /** Store a reference image for Scratch (Ink v8): base64 bytes in, its stored name out; omitted = no images. */
  onUploadImage?: (data: string) => Promise<string>;
  /** Something the editor's Frame or Sticky tool asked for on the way here (Ink v8); `n` changes each time. */
  action?: { kind: "draft" | "note"; n: number } | null;
  /** Component proposals (./CanvasProposals.tsx): the project's, drawn as sheets for the `proposal` items in Scratch. */
  proposals?: readonly ProposalInfo[];
  /** What a selected proposal's panel can do; omitted = sheets only. */
  proposalActions?: ProposalActions;
  /** Screens being edited from here, by id → the current step: each shows the live mark and the step under its title. */
  working?: Readonly<Record<string, string>>;
  /** Drawn in a screen's title, after its name and settings (its ticket chips). */
  screenExtra?: (s: Screen) => ReactNode;
  /** Drawn after the session's name in the top bar (the session's ticket chips). */
  crumbExtra?: ReactNode;
  /** Who else is in this project (Ink v8 §12.14), shown at the end of the top bar. */
  people?: ReactNode;
  /** The project's name, the first crumb, and the Share menu (Ink v8: the same top bar as in focus). */
  project?: string;
  share?: ReactNode;
  /** `#` in the omnibar: the open issues, and starting a session from one. */
  issues?: OmnibarIssues;
  /** More omnibar rows (the recipes, listed under Recent while the input is empty, #1381). */
  moreCommands?: readonly Command[];
  /**
   * The first run (#1374): the canvas was just laid out from the app's routes. Shows the bar that
   * says so (with Undo) and, while `scan` is pending, asks the pages for their links.
   */
  firstRun?: FirstRunInfo | null;
  /** The first run's state changed (the link scan finished), or its bar was closed or undone (null). */
  onFirstRun?: (next: FirstRunInfo | null) => void;
}

const MAX_UNDO = 50;
/** How long after the last pan or zoom the canvas counts as still, and is drawn again at its zoom (#1366), in ms. */
export const CAMERA_SETTLE_MS = 150;
/** How long a click into a screen waits for its frame to say which element is under the pointer, in ms. */
const HIT_WAIT_MS = 200;
/** A camera flight whose target is asked (the editor's layout) asks it again at most this often. */
const GOAL_EVERY_MS = 100;
/** The wheel's zoom glides to where the wheel says: each frame covers 1 - e^(-dt / GLIDE_MS) of what is left, in ms. */
export const GLIDE_MS = 40;
/** The zoom menu's and the + / − keys' zoom animation, in ms. */
export const ZOOM_ANIM_MS = 220;
/** The zoom menu's label: "35%". One string, so it is one text node the canvas can update mid-move. */
const zoomText = (zoom: number) => `${Math.round(zoom * 100)}%`;
/** What keeps its size on screen at every zoom (titleScale): held there by scaleTitles while the layer moves by itself. */
const TITLES = ".ip-screen-title, .ip-section-label, .ip-option-head, .ip-screen-working";
/** A screen's frame that has not said it loaded by now gives its loading turn to the next one, in ms. */
export const FRAME_LOAD_WAIT_MS = 10_000;
/** While the camera moves, screens out of view wait; the canvas looks again this often, in ms. */
export const MOVING_RECHECK_MS = 300;
/** The canvas's loading screen goes after this long even if some frames never loaded, in ms. */
export const BOOT_WAIT_MS = 15_000;

/** The focused screen's live frame on the canvas and its body (the box the editor lays its layers in), at the screen's size. */
export interface HostedFrame {
  frame: HTMLIFrameElement;
  body: HTMLElement;
  w: number;
  h: number;
}

/**
 * The canvas. It reads and writes the nearest view scope (stores/viewStore.tsx), which its caller opens: the camera
 * (null = fit on first size), its outline tab, palette and screen settings. Home's scope keeps the camera, so it
 * survives a trip to the editor.
 */
export function Canvas({
  appUrl,
  doc,
  onChange,
  routes,
  onOpen: openEditor,
  onFocusStart,
  returnFrom,
  onReturned,
  hosting,
  onHost,
  steps,
  arrive,
  optionFrames,
  onPickOption,
  onDiscardOptions,
  onCritDeck,
  optionsView = "side",
  warning,
  reloadKey = 0,
  options,
  focus,
  mainUrl,
  onNeedMain,
  mainNote,
  loadNotes,
  canNewScreen,
  shotUrl,
  sessionName,
  changeCount = 0,
  onHandOff,
  onSessions,
  changedRoutes,
  onAsk,
  askBlocked,
  onCreateTicket,
  projectApi,
  firstRun,
  onFirstRun,
  library,
  system,
  checks,
  loadTokenRefs,
  sinceHandoff,
  beforeShots,
  restingBar,
  working,
  screenExtra,
  crumbExtra,
  people,
  project,
  share,
  issues,
  moreCommands,
  onBuild,
  onUploadImage,
  action,
  onChangeAct,
  proposals,
  proposalActions,
  arriveHeld = false,
  onUseful,
  draftCodegen,
}: CanvasProps) {
  // The Design system page (the Design system canvas docs page): which page is open is kept in the workspace. Once opened the
  // page stays mounted (hidden on Screens), so its live cells never reload; the screens stay mounted under it too.
  const page: CanvasPage = pageOf(doc);
  const [systemSeen, setSystemSeen] = useState(page === "system");
  useEffect(() => {
    if (page === "system") setSystemSeen(true);
  }, [page]);
  const pageRef = useRef(page);
  pageRef.current = page;
  const showPage = (p: CanvasPage) => {
    if (p !== page) onChange(withPage(docRef.current, p));
  };
  /** What is selected on the Design system page: the omnibar targets it. */
  const [sysTarget, setSysTarget] = useState<SystemTarget | null>(null);
  const [sysRun, setSysRun] = useState<SystemRun | null>(null);
  const askSystem = (t: SystemTarget, text: string) => {
    if (!system?.onAsk) return;
    const label = targetLabel(t);
    setSysRun({ label, state: "running" });
    system.onAsk(t, text).then(
      (r) => setSysRun({ label, state: r.ok ? "ok" : "failed", message: r.message }),
      (e: unknown) => setSysRun({ label, state: "failed", message: e instanceof Error ? e.message : String(e) }),
    );
  };
  // The canvas's view store (#15): the camera, the screen settings popover, the left bar's tab, the ⌘K palette, and the
  // canvas's transient view state (the marquee, the Section tool's draft, a move, a rename, a Link, Present and a flow's Report).
  const viewApi = useViewApi();
  const {
    setCamera: onCamera,
    setScreenSettings: setSettingsFor,
    setOutlineView,
    setPaletteOpen: setPalette,
    setMarquee,
    setSectionDraft,
    setDrag,
    setRenaming,
    setLinkFrom,
    setPresenting,
    setReportFor,
  } = viewApi.getState();
  // That transient state lives only while the canvas does, as its `useState` did: a trip to the full editor or a
  // component view unmounts the canvas, and it comes back with nothing renaming, linking or presenting.
  useEffect(() => () => viewApi.setState(CANVAS_TRANSIENT), [viewApi]);
  /** Flow report (#1379): the flow whose Report is open. */
  const reportFor = useView((s) => s.reportFor);
  /** Components on the canvas (#1377): the node to select (one just added, or picked again). */
  const [nodeFocus, setNodeFocus] = useState<{ id: string } | null>(null);
  // #1378: "Only screens this session changed" is on; the other screens are dimmed (never hidden or moved).
  const [onlyChanged, setOnlyChanged] = useState(false);
  /** #1378: the page each live frame is really on, by screen id (a redirect lands elsewhere than the screen's route). */
  const [landed, setLanded] = useState<Record<string, string>>({});
  const dimmed = (s: Pick<Screen, "id" | "route">) => onlyChanged && !!changedRoutes && !screenChanged(s.route, changedRoutes, landed[s.id]);
  const host = useRef<HTMLDivElement>(null);
  const layer = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  /** Screens whose live frame has loaded (by id and reload), so the screenshot under a loading frame can go. */
  const [loadedFrames, setLoadedFrames] = useState<ReadonlySet<string>>(() => new Set());
  /** Selected screens (#330: Shift+click / marquee add more); the last one is the primary. */
  const [sel, setSel] = useState<string[]>([]);
  const selected = sel[sel.length - 1] ?? null;
  const setSelected = (id: string | null) => {
    setSel(id ? [id] : []);
    if (id) setSelSection(null);
  };
  const [selSection, setSelSection] = useState<string | null>(null);
  /** The component proposal whose sheet is selected (its panel shows in Design); a screen or section picked clears it. */
  const [selProposal, setSelProposal] = useState<string | null>(null);
  useEffect(() => {
    if (sel.length || selSection) setSelProposal(null);
  }, [sel, selSection]);
  const [renamingSection, setRenamingSection] = useState<string | null>(null);
  // The marquee (#330) is drawn by `CanvasMarquee`, which alone reads it: a Shift+drag never renders the canvas.
  const renaming = useView((s) => s.renaming);
  const [undo, setUndo] = useState<WorkspaceDoc[]>([]);
  const [addRoute, setAddRoute] = useState("/");
  const [addViewport, setAddViewport] = useState<ScreenSizeId>("desktop");
  /** The camera at rest (React's); null = fit on first size. Moves mid-wheel, mid-drag and mid-flight skip React. */
  const camera = useView((s) => s.camera);
  const settingsFor = useView((s) => s.screenSettings);
  /** Flows (#331): the left bar's tab (Flows is its own tab), the screen a Link starts from, Present, and the ⌘K palette. */
  const outlineView = useView((s) => s.outlineView);
  const setFlowsOpen = (open: boolean) => setOutlineView((v) => (open ? "flows" : v === "flows" ? "screens" : v));
  const linkFrom = useView((s) => s.linkFrom);
  const presenting = useView((s) => s.presenting);
  const [presentNotes, setPresentNotes] = useState<DesignerNoteInfo[]>([]);
  const palette = useView((s) => s.menu === "palette");
  /** Themes and data states the app's overlay reported from any screen's frame (#328). */
  const [themes, setThemes] = useState<string[]>([]);
  const [dataStates, setDataStates] = useState<DataStates | null>(null);
  /** The theme the app shows by itself on a System screen (appTheme.ts): System screens are shot in it. */
  const [appTheme, setAppTheme] = useState<string | null>(() => readAppTheme(appUrl));
  const appUrlRef = useRef(appUrl);
  appUrlRef.current = appUrl;
  const noteAppTheme = (t: string) => {
    saveAppTheme(appUrlRef.current, t);
    setAppTheme((cur) => (cur === t ? cur : t));
  };
  // Ink v8 (B11): each screen's design check, for the "N off-system" / "On system" badge in its header.
  const frames = useRef(new Map<string, HTMLIFrameElement>());
  /** The frame each screen's overlay last said `inspa:ready` from: a screen is read in its live frame once it has (perf). */
  const [readyFrames, setReadyFrames] = useState<ReadonlyMap<string, HTMLIFrameElement>>(() => new Map());
  const liveFrame = (id: string): Window | "pending" | null => {
    const s = doc.screens.find((x) => x.id === id);
    // The focused screen's frame is the editor's (its own design check asks it): a hidden frame reads it.
    if (!s || id === hosting?.id || !(s.branch === "main" ? mainUrl : appUrl)) return null;
    const f = frames.current.get(id);
    return f && readyFrames.get(id) === f && f.contentWindow ? f.contentWindow : "pending";
  };
  const screenChecks = useScreenChecks(doc, appUrl, checks, dataStates, reloadKey, liveFrame);
  /** The page each live frame says it is on (`inspa:ready` / `inspa:route`), by screen id: never sent there again. */
  const frameHref = useRef(new Map<string, string>());
  /** The `src` each live frame was given, by frame key: kept while the frame is on the page wanted (no reload). */
  const frameSrc = useRef(new Map<string, string>());
  /** The theme last sent to each screen's frame, so a change is sent once, without a reload. */
  const sentTheme = useRef(new Map<string, string | null>());
  const docRef = useRef(doc);
  docRef.current = doc;
  /** Each screen's options, for the focus camera (it takes the focused screen's options in). */
  const optionsRef = useRef(optionFrames);
  optionsRef.current = optionFrames;
  // A move in progress (screens, Scratch items or a section) is the view store's `drag`, which only `CanvasDragged`
  // reads: it draws the layout as shown (`shownLayout`), so dragging never renders the whole canvas (#15).
  /** A section being resized by its handles, shown at this box (the Canvas grouping docs page). */
  const [resizing, setResizing] = useState<SectionResize | null>(null);
  /**
   * The Section tool (Shift+S): a drag on the canvas draws a section. The box being drawn is the view store's
   * `sectionDraft`, which only `CanvasSectionDraft` reads: drawing one never renders the canvas (#15).
   */
  const [sectionTool, setSectionTool] = useState(false);
  const space = useRef(false);
  const gesture = useRef<{
    kind: "pan" | "move" | "marquee" | "section";
    /** A marquee with Shift held adds to the selection instead of replacing it. */
    add?: boolean;
    ids?: string[];
    section?: string;
    /** A click (no drag) on a screen of a multi-selection selects just that screen. */
    clickSelects?: string;
    sx: number;
    sy: number;
    ox: number;
    oy: number;
  } | null>(null);
  const cam: Camera = camera ?? { x: 48, y: 48, zoom: 0.5 };
  /** Undoes the zoom for screen titles and section names (#1366): they keep one size on screen. */
  const chrome = titleScale(cam.zoom);

  // #1366: while the camera moves the layer is marked `data-moving` (its own compositor layer, so a
  // pan or zoom only moves pixels); once it has been still for CAMERA_SETTLE_MS the mark goes and
  // the browser draws the screens again at this zoom: sharp text instead of a stretched bitmap.
  // That holds at every zoom: a screen is never left as a blurry bitmap once the camera stops.
  const settle = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  /**
   * The camera a wheel or drag move (or a zoom animation) came to rest at, handed to React once: the layer is already
   * drawn there and has been still for CAMERA_SETTLE_MS, so React's camera arriving there is the rest itself.
   */
  const restAt = useRef<Camera | null>(null);
  useLayoutEffect(() => {
    const el = layer.current;
    if (!el) return;
    paintGrid(cam);
    const at = restAt.current;
    restAt.current = null;
    // The titles were held at their size while moving (scaleTitles); React has sized them for this zoom now.
    if (!glide.current && !flying.current) clearScaled();
    if (at && at.x === cam.x && at.y === cam.y && at.zoom === cam.zoom) {
      if (settle.current !== undefined) clearTimeout(settle.current);
      el.removeAttribute("data-tweening");
      el.style.removeProperty("--ip-tween-k");
      el.style.transform = `translate(${Math.round(cam.x)}px, ${Math.round(cam.y)}px) scale(${cam.zoom})`;
      el.removeAttribute("data-moving");
      return;
    }
    el.setAttribute("data-moving", "");
    if (settle.current !== undefined) clearTimeout(settle.current);
    settle.current = setTimeout(() => el.removeAttribute("data-moving"), CAMERA_SETTLE_MS);
  }, [cam.x, cam.y, cam.zoom]);
  useEffect(
    () => () => {
      if (settle.current !== undefined) clearTimeout(settle.current);
    },
    [],
  );

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    // The dock and the omnibar centre on the canvas column, not the window (ink-fit.css): between the side panels,
    // which differ in width and can be resized, they would otherwise reach under the right panel.
    const root = document.documentElement.style;
    const measure = () => {
      setSize({ w: el.clientWidth, h: el.clientHeight });
      root.setProperty("--ip-home-canvas-left", `${Math.round(el.getBoundingClientRect().left)}px`);
      root.setProperty("--ip-home-canvas-w", `${el.clientWidth}px`);
    };
    measure();
    const clear = () => {
      root.removeProperty("--ip-home-canvas-left");
      root.removeProperty("--ip-home-canvas-w");
    };
    if (typeof ResizeObserver === "undefined") return clear;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => {
      ro.disconnect();
      clear();
    };
  }, []);
  // ---------- Ink v8 focus: the same canvas, zoomed in on one screen, everything else quiet ----------
  /** The screen being focused (flying in) or left (flying out): the rest of the canvas is faded back. */
  const [focusing, setFocusing] = useState<string | null>(returnFrom?.id ?? null);
  const camRef = useRef(cam);
  const arriveHeldRef = useRef(arriveHeld);
  arriveHeldRef.current = arriveHeld;
  /** The arrival's flight, waiting for the splash to leave (arriveHeld). */
  const heldArrival = useRef<Camera | null>(null);
  camRef.current = cam;
  const sizeRef = useRef(size);
  sizeRef.current = size;
  const tween = useRef(0);
  useEffect(() => () => cancelAnimationFrame(tween.current), []);
  /** No motion when the viewer asked for less, or where media queries can't be asked (no animation frames to show). */
  const reducedMotion = () => {
    try {
      return typeof globalThis.matchMedia !== "function" || globalThis.matchMedia("(prefers-reduced-motion: reduce)").matches;
    } catch {
      return true;
    }
  };
  /** The camera mid-flight: drawn straight onto the layer, never through React (null at rest). */
  const flying = useRef<Camera | null>(null);
  /** The camera a flight was told to start from (its caller has just set it): React drawing it does not end the flight. */
  const flewFromCam = useRef<Camera | null>(null);
  /** Clear a flight's marks from the layer and, given a camera, draw it there exactly as React draws one at rest. */
  const land = (at: Camera | null) => {
    const el = layer.current;
    if (!el) return;
    el.removeAttribute("data-tweening");
    el.style.removeProperty("--ip-tween-k");
    if (at) el.style.transform = `translate(${Math.round(at.x)}px, ${Math.round(at.y)}px) scale(${at.zoom})`;
  };
  // The camera was set from elsewhere mid-flight (the zoom buttons, the editor's zoom): that one wins, the flight ends.
  useLayoutEffect(() => {
    // Likewise a wheel or drag move still gliding: React's camera wins.
    if (glide.current) {
      endGlide();
      if (!flying.current) clearScaled();
    }
    const from = flewFromCam.current;
    flewFromCam.current = null;
    if (!flying.current || (from && from.x === cam.x && from.y === cam.y && from.zoom === cam.zoom)) return;
    cancelAnimationFrame(tween.current);
    flying.current = null;
    flightGoal.current = null;
    land(null);
    clearScaled();
  }, [cam.x, cam.y, cam.zoom]);
  /** A pan or a zoom during a flight: stop where the flight got to and hand that camera back, so nothing jumps. */
  const stopFlight = (): Camera => {
    const at = flying.current;
    if (!at) return camRef.current;
    cancelAnimationFrame(tween.current);
    flying.current = null;
    flightGoal.current = null;
    land(at);
    onCamera(at);
    return at;
  };
  /** Where the camera of a flight with a known target is going (null: no flight, or one whose target is asked). */
  const flightGoal = useRef<Camera | null>(null);

  // ---------- Wheel and drag: drawn straight onto the layer, React told once the camera comes to rest ----------
  // A pan or zoom used to set React's camera on every wheel event: Home, the canvas and every screen were rendered again
  // each time (~260 commits in a 4 s gesture). Now each event moves a target; the layer glides to it in animation frames
  // (one compositor transform, the titles held at their size by scaleTitles), and React gets the camera
  // once, CAMERA_SETTLE_MS after the last move (restAt: at rest at once, drawn sharp at the new zoom).
  const glide = useRef<{
    /** The camera drawn on the layer now. */
    shown: Camera;
    /** Where it is going (each wheel event moves this). */
    target: Camera;
    /** The point the zoom is about, in the canvas's own pixels. */
    px: number;
    py: number;
    raf: number;
    last: number;
    timer: ReturnType<typeof setTimeout> | undefined;
    /** The canvas's box when the move began (read once, not on every event). */
    left: number;
    top: number;
  } | null>(null);
  const zoomLabel = useRef<HTMLSpanElement>(null);
  /** The last wheel event's kind and time (a stream keeps its kind: wheelIntent). */
  const lastWheel = useRef<{ kind: "mouse" | "trackpad"; at: number } | null>(null);
  /** The camera drawn on the layer now: mid-move, mid-flight, or React's. */
  const shownCam = (): Camera => glide.current?.shown ?? flying.current ?? camRef.current;
  /** Where the camera is going: a zoom asked for while one is moving builds on where that one ends. */
  const targetCam = (): Camera => glide.current?.target ?? flightGoal.current ?? flying.current ?? camRef.current;
  /** The titles scaled by scaleTitles, to put back once React has sized them for the zoom it has. */
  const scaled = useRef<HTMLElement[]>([]);
  /**
   * Keep the screen titles and section names their size on screen while the layer is scaled without React: each gets
   * its own `scale`. (A custom property on the layer did it before, but it is inherited by everything in the layer, so
   * every element's style was recomputed on every frame: ~450 ms of style work in a 4 s gesture with 16 screens.)
   */
  const scaleTitles = (zoom: number) => {
    const el = layer.current;
    if (!el) return;
    if (!scaled.current.length) scaled.current = [...el.querySelectorAll<HTMLElement>(TITLES)];
    const k = String(titleScale(zoom) / titleScale(camRef.current.zoom));
    for (const t of scaled.current) t.style.scale = k;
  };
  const clearScaled = () => {
    for (const t of scaled.current) t.style.removeProperty("scale");
    scaled.current = [];
  };
  /** The minimap (E03 SH-5): open until closed. M toggles it. */
  const [mapOpen, setMapOpen] = useState(false);
  /** The canvas menu (E12 SF-3): right-click on empty canvas. `at` is where, on screen; `canvas` is the same point on the canvas. */
  const [canvasMenu, setCanvasMenu] = useState<{ at: { x: number; y: number }; canvas: { x: number; y: number } } | null>(null);
  /** Shift+C: every connector at full strength (E05 FR-12). */
  const [showAllConnectors, setShowAllConnectors] = useState(false);
  /** Who hears the camera move (the minimap's view box): told on every wheel, drag and flight frame, outside React. */
  const camListeners = useRef(new Set<(c: Camera) => void>());
  const subscribeCamera = useCallback((fn: (c: Camera) => void) => {
    camListeners.current.add(fn);
    return () => void camListeners.current.delete(fn);
  }, []);
  /** The dot grid (E03 SH-1): 20 canvas px from 50%, 40 from 25% to 50%, none below 25%; it moves with the camera. */
  const paintGrid = (c: Camera) => {
    for (const fn of camListeners.current) fn(c);
    const el = host.current;
    if (!el) return;
    const g = gridSpacing(c.zoom);
    el.dataset.grid = g ? String(g) : "none";
    if (g) {
      el.style.backgroundSize = `${g * c.zoom}px ${g * c.zoom}px`;
      el.style.backgroundPosition = `${c.x}px ${c.y}px`;
    }
  };
  /** Draw `c` on the layer (and in the zoom menu's label) without React. */
  const paint = (c: Camera) => {
    paintGrid(c);
    const el = layer.current;
    if (el) {
      if (!el.hasAttribute("data-moving")) el.setAttribute("data-moving", "");
      el.style.transform = `translate(${c.x}px, ${c.y}px) scale(${c.zoom})`;
      scaleTitles(c.zoom);
    }
    // The label's one text node, so React's own updates of it keep working.
    const label = zoomLabel.current?.firstChild;
    if (label) label.nodeValue = zoomText(c.zoom);
  };
  /** Stop a move where it is drawn (no React render); returns that camera, or null when none was moving. */
  const endGlide = (): Camera | null => {
    const g = glide.current;
    if (!g) return null;
    cancelAnimationFrame(g.raf);
    if (g.timer !== undefined) clearTimeout(g.timer);
    glide.current = null;
    return g.shown;
  };
  useEffect(() => () => void endGlide(), []);
  /** Start a move (or keep the one going): a flight in progress stops where it got to and the move goes on from there. */
  const beginGlide = () => {
    if (glide.current) return glide.current;
    let from = camRef.current;
    if (flying.current) {
      from = flying.current;
      cancelAnimationFrame(tween.current);
      flying.current = null;
      flightGoal.current = null;
    }
    const r = host.current?.getBoundingClientRect();
    glide.current = { shown: from, target: from, px: 0, py: 0, raf: 0, last: 0, timer: undefined, left: r?.left ?? 0, top: r?.top ?? 0 };
    return glide.current;
  };
  const glideFrame = (now: number) => {
    const g = glide.current;
    if (!g) return;
    const dt = g.last ? Math.min(64, now - g.last) : 16;
    g.last = now;
    g.shown = glideStep(g.shown, g.target, g.px, g.py, 1 - Math.exp(-dt / GLIDE_MS));
    paint(g.shown);
    g.raf = g.shown === g.target ? 0 : requestAnimationFrame(glideFrame);
  };
  /** Hand the camera to React once it has been still for CAMERA_SETTLE_MS. */
  const armRest = () => {
    const g = glide.current;
    if (!g) return;
    if (g.timer !== undefined) clearTimeout(g.timer);
    g.timer = setTimeout(rest, CAMERA_SETTLE_MS);
  };
  const rest = () => {
    const g = glide.current;
    if (!g) return;
    // Still gliding to its target: look again shortly.
    if (g.raf) {
      g.timer = setTimeout(rest, GLIDE_MS);
      return;
    }
    glide.current = null;
    let at = g.target;
    // Soft bounds (E03 SH-2): the content box plus one window; past it the camera eases back once the move ends.
    if (!hostedRef.current) {
      const d = docRef.current;
      const b = [...d.screens.map((s) => ({ x: s.x, y: s.y - TITLE_BAR, w: s.w, h: s.h + TITLE_BAR })), ...extraBounds(d)].reduce<Bounds | null>(
        (acc, x) => {
          if (!acc) return x;
          const x0 = Math.min(acc.x, x.x);
          const y0 = Math.min(acc.y, x.y);
          return { x: x0, y: y0, w: Math.max(acc.x + acc.w, x.x + x.w) - x0, h: Math.max(acc.y + acc.h, x.y + x.h) - y0 };
        },
        null,
      );
      const { w, h } = sizeRef.current;
      const held = w > 0 && h > 0 ? boundCamera(at, b, w, h) : at;
      if (held !== at) {
        flyTo(held, 200);
        return;
      }
      at = held;
    }
    const cur = camRef.current;
    if (at.x === cur.x && at.y === cur.y && at.zoom === cur.zoom) {
      // Back exactly where React's camera is: nothing for React to draw, so put the layer at rest here.
      const el = layer.current;
      clearScaled();
      if (el) el.style.transform = `translate(${Math.round(at.x)}px, ${Math.round(at.y)}px) scale(${at.zoom})`;
      el?.removeAttribute("data-moving");
      const label = zoomLabel.current?.firstChild;
      if (label) label.nodeValue = zoomText(at.zoom);
      return;
    }
    restAt.current = at;
    onCamera(at);
  };
  /** Move toward `target`, zooming about (px, py): gliding there over a few frames (`smooth`), or drawn at once. */
  const glideTo = (target: Camera, px: number, py: number, smooth: boolean) => {
    const g = beginGlide();
    g.target = target;
    g.px = px;
    g.py = py;
    if (!smooth || reducedMotion() || typeof requestAnimationFrame !== "function") {
      cancelAnimationFrame(g.raf);
      g.raf = 0;
      g.shown = target;
      paint(target);
    } else if (!g.raf) {
      g.last = 0;
      g.raf = requestAnimationFrame(glideFrame);
    }
    armRest();
  };
  /** Pan by (dx, dy) screen pixels at once (a pan follows the finger), on top of any zoom still gliding. */
  const panBy = (dx: number, dy: number) => {
    const g = beginGlide();
    g.shown = { ...g.shown, x: g.shown.x + dx, y: g.shown.y + dy };
    glideTo({ ...g.target, x: g.target.x + dx, y: g.target.y + dy }, g.px, g.py, g.raf !== 0);
  };
  /**
   * The prototype's camera move: zoom on a log scale, the centre in a straight line, ease-out cubic. Each frame moves
   * the layer itself (one compositor transform: no React render, so neither the canvas nor the editor laid over it is
   * redrawn mid-flight); React gets the camera once, on landing. `to` may be a function, asked on every frame, for a
   * target that is only known once the editor over the canvas has laid itself out.
   */
  const flyTo = (to: Camera | (() => Camera), dur: number, done?: () => void, from?: Camera, focusFlight = false) => {
    cancelAnimationFrame(tween.current);
    const ask = typeof to === "function" ? to : () => to;
    // A target that is asked (it reads the editor's layout) is asked again at most every GOAL_EVERY_MS, and on landing:
    // no layout read on every frame of the move.
    let asked = -Infinity;
    let target: Camera | null = null;
    const goal = (now?: number): Camera => {
      if (!target || now === undefined || now - asked >= GOAL_EVERY_MS) {
        target = ask();
        if (now !== undefined) asked = now;
      }
      return target;
    };
    const { w, h } = sizeRef.current;
    const el = layer.current;
    // A wheel or drag move still going: the flight starts where it is drawn.
    const glided = endGlide();
    flightGoal.current = typeof to === "function" ? null : to;
    if (!dur || w <= 0 || h <= 0 || !el || reducedMotion() || typeof requestAnimationFrame !== "function") {
      flying.current = null;
      flightGoal.current = null;
      land(null);
      onCamera(goal());
      done?.();
      return;
    }
    const f = from ?? flying.current ?? glided ?? camRef.current;
    flewFromCam.current = from ?? null;
    const c0 = { x: (w / 2 - f.x) / f.zoom, y: (h / 2 - f.y) / f.zoom };
    el.setAttribute("data-moving", "");
    // A focus flight (into a screen or back out) rests the titles for the move instead of resizing them on every frame:
    // a custom property set on the layer restyles (and repaints) everything in it each frame (focus-host.css).
    el.setAttribute("data-tweening", focusFlight ? "focus" : "");
    flying.current = f;
    let t0 = -1;
    const step = (now: number) => {
      if (t0 < 0) t0 = now;
      let k = Math.min(1, (now - t0) / dur);
      k = 1 - Math.pow(1 - k, 3);
      const t = k < 1 ? goal(now) : goal();
      if (k < 1) {
        const c1 = { x: (w / 2 - t.x) / t.zoom, y: (h / 2 - t.y) / t.zoom };
        const z = f.zoom * Math.pow(t.zoom / f.zoom, k);
        const at = { zoom: z, x: w / 2 - (c0.x + (c1.x - c0.x) * k) * z, y: h / 2 - (c0.y + (c1.y - c0.y) * k) * z };
        flying.current = at;
        // Sub-pixel while moving (rounding makes it step); the titles keep their size on screen (focus-host.css).
        el.style.transform = `translate(${at.x}px, ${at.y}px) scale(${z})`;
        paintGrid(at);
        // The titles keep their size on screen, each by its own `scale` (not a property every element inherits).
        if (!focusFlight) scaleTitles(z);
        tween.current = requestAnimationFrame(step);
        return;
      }
      flying.current = null;
      flightGoal.current = null;
      const rest = camRef.current;
      land(t);
      // A zoom animation (not a focus flight) is at rest on landing: React draws it sharp at the new zoom now.
      if (!focusFlight) restAt.current = t;
      onCamera(t);
      // Landed where React's camera already is: it has nothing to redraw, so the layer is at rest now.
      if (t.x === rest.x && t.y === rest.y && t.zoom === rest.zoom) {
        el.removeAttribute("data-moving");
        clearScaled();
      }
      done?.();
    };
    tween.current = requestAnimationFrame(step);
  };
  /**
   * Where focus flies (the prototype's camFor): the whole screen fitted where the editor leaves the canvas clear, with
   * the prototype's 48px margins and its top 24px under the editor's frame bar, so the whole app is in view and only
   * scrolls inside its own frame. A screen far taller than wide is fitted to at least half its width; the canvas then
   * scrolls down it, and stops at its end (`clampToFocus`).
   */
  const focusCamera = (s: Screen): Camera => {
    const area = hostedRef.current?.area?.();
    const own = host.current?.getBoundingClientRect();
    const { w, h } = sizeRef.current;
    // Before the editor has laid itself out: the canvas less the prototype's bars and dock.
    const box =
      area && own && area.width > 0 && area.height > 0
        ? { left: area.left - own.left, top: area.top - own.top, w: area.width, h: area.height }
        : { left: 0, top: 28, w, h: h - 28 - 84 };
    const across = (box.w - 96) / s.w;
    // The screen's options (asked in its editor) sit in a row above it: the camera takes them in too.
    const n = optionsRef.current?.[s.id]?.length ?? 0;
    const top = n ? optionLayout(s, n).y : s.y;
    const down = (box.h - 24 - 48) / (s.y + s.h - top);
    const zoom = Math.max(0.05, Math.min(1, Math.floor(Math.min(across, n ? down : Math.max(down, across / 2)) * 100) / 100));
    return { zoom, x: box.left + (box.w - s.w * zoom) / 2 - s.x * zoom, y: box.top + 24 - top * zoom };
  };
  /** Open a screen: hand it to its editor, which is laid over the canvas at once; the camera then flies into it. */
  const onOpen = (s: Screen, at?: { route?: string; select?: string; pick?: string }) => {
    if (focusing) return;
    beginFocus(s);
    if (at) openEditor(s, at);
    else openEditor(s);
  };
  // Blast radius (#233): what each screen's page renders, its name and thumbnail, for the focused editor's Design panel.
  useCanvasScreenSrcs({
    screens: doc.screens,
    frames,
    hostedId: hosting?.id ?? null,
    title: screenTitle,
    shot: (s) =>
      shotUrl && appUrl && s.branch !== "main"
        ? shotUrl({ route: screenRoute(s, dataStates), w: s.w, h: s.h, theme: shotTheme(s.theme, appTheme), branch: null, v: `${SHOT_BOOT}-${reloadKey}` })
        : null,
    // Focused already (the strip is in the focused editor): switch the editor to that screen; the camera flies there.
    focus: (s) => (hosting ? openEditor(s) : onOpen(s)),
  });
  /** Focus starts: remember where the camera was (Esc flies back there) and quiet the rest of the canvas. */
  const beginFocus = (s: Screen) => {
    flewFrom.current = flying.current ?? camRef.current;
    // Without motion the editor simply opens (and marks the screen focused once it has it).
    if (sizeRef.current.w <= 0 || sizeRef.current.h <= 0 || reducedMotion()) return;
    onFocusStart?.(flewFrom.current);
    setFocusing(s.id);
  };
  // ---------- Focus on the canvas: the editor is laid over it, on the focused screen's own frame ----------
  const hostId = hosting?.id ?? null;
  // Preload (founder: "screens load when i zoom in… preload the damn screens"): every screen runs a live frame from when
  // the canvas opens until it closes, whatever the camera does. A frame is never unmounted, re-keyed or re-pointed by a
  // pan or a zoom (that reloaded the app, a white screen); off-screen ones cost no drawing (content-visibility on the
  // screen body, canvas-home.css). Load perf (./canvasLoad.ts): screens in view start first, then the rest, nearest the
  // middle of the view first; while the camera moves only screens in view start; as many at once as the machine takes
  // (loadConcurrency: its cores, and how long the last frames took), so the app's dev server is not asked for every
  // page at once. A frame that never says it loaded gives its turn up after FRAME_LOAD_WAIT_MS.
  const [started, setStarted] = useState<ReadonlySet<string>>(() => new Set());
  const startedAt = useRef(new Map<string, number>());
  /** How long the last frames took to load, in ms (oldest first): the pace of the next ones. */
  const loadTimes = useRef<number[]>([]);
  /** When the designer last panned or zoomed (a wheel, a drag), by Date.now(). */
  const gestureAt = useRef(0);
  const [loadTick, setLoadTick] = useState(0);
  // Level of detail (E03 SH-3, ./canvasLod.ts): which screens run now. Judged where the camera is at rest (React's), with
  // the focused screen and the ones it links to live at any zoom; a frame that left the camera runs on for 10 s.
  const lodSeen = useRef(new Map<string, number>());
  const [lodTick, setLodTick] = useState(0);
  const lod = useMemo(
    () =>
      planCanvasLod({
        screens: doc.screens,
        arrows: flowArrows(doc).map((a) => ({ from: a.from, to: a.to })),
        camera: cam,
        vw: size.w,
        vh: size.h,
        focused: hostId ?? focusing,
        runnable: (s) => !!(s.branch === "main" ? mainUrl : appUrl),
        seen: lodSeen.current,
        now: Date.now(),
      }),
    [doc.screens, doc.flows, cam.x, cam.y, cam.zoom, size.w, size.h, hostId, focusing, mainUrl, appUrl, lodTick],
  );
  useEffect(() => {
    const now = Date.now();
    for (const id of lod.wanted) lodSeen.current.set(id, now);
    if (lod.wakeAt === null) return;
    const t = setTimeout(() => setLodTick((k) => k + 1), Math.max(0, lod.wakeAt - now) + 20);
    return () => clearTimeout(t);
  }, [lod]);
  const wantLive = doc.screens.filter((s) => !!(s.branch === "main" ? mainUrl : appUrl) && lod.live.has(s.id));
  // A frame that stopped running (it left the camera for good, or the zoom fell to snapshots) shows its picture again and
  // fades in over it the next time, so going live never flashes white (E03 SH-3).
  useEffect(() => {
    const idle = [...started].filter((id) => !lod.live.has(id) && id !== hostId && id !== focusing);
    if (!idle.length) return;
    const drop = (m: ReadonlySet<string>) => {
      const next = new Set(m);
      for (const id of idle) next.delete(`${id}:${reloadKey}`);
      return next.size === m.size ? m : next;
    };
    setStarted((m) => {
      const next = new Set(m);
      for (const id of idle) next.delete(id);
      return next;
    });
    setLoadedFrames(drop);
    setSettled(drop);
  }, [lod]);
  const isLoaded = (id: string) => loadedFrames.has(`${id}:${reloadKey}`);
  /** Screens whose kept screenshot is showing (by id and reload): the canvas is useful before their frames load. */
  const [shotsShown, setShotsShown] = useState<ReadonlySet<string>>(() => new Set());
  const markShot = (key: string) => setShotsShown((m) => (m.has(key) ? m : new Set(m).add(key)));
  /** Frames that have loaded and finished fading in: what was under them (screenshot, ghost) can go. */
  const [settled, setSettled] = useState<ReadonlySet<string>>(() => new Set());
  const frameLoaded = (key: string, id: string) => {
    const t0 = startedAt.current.get(id);
    if (t0 !== undefined && !loadedFrames.has(key)) loadTimes.current = [...loadTimes.current.slice(-5), Date.now() - t0];
    setLoadedFrames((m) => (m.has(key) ? m : new Set(m).add(key)));
    setTimeout(() => setSettled((m) => (m.has(key) ? m : new Set(m).add(key))), LOADING_FADE_MS);
  };
  useEffect(() => {
    const now = Date.now();
    const loading = [...started].filter((id) => !isLoaded(id) && now - (startedAt.current.get(id) ?? now) < FRAME_LOAD_WAIT_MS).length;
    // The designer is panning or zooming: frames off screen wait, so the gesture stays smooth.
    const moving = now - gestureAt.current < MOVING_RECHECK_MS;
    const max = loadConcurrency(typeof navigator !== "undefined" ? navigator.hardwareConcurrency : undefined, loadTimes.current);
    const next = nextFrames(wantLive, started, loading, camRef.current, sizeRef.current.w, sizeRef.current.h, { max, moving });
    if (next.length) {
      for (const id of next) startedAt.current.set(id, now);
      setStarted((cur) => new Set([...cur, ...next]));
    }
    // Moving with screens out of view still waiting: look again once the camera may have come to rest.
    const waiting = moving && wantLive.some((s) => !started.has(s.id) && !next.includes(s.id));
    if (!loading && !next.length && !waiting) return;
    const t = setTimeout(() => setLoadTick((k) => k + 1), waiting ? MOVING_RECHECK_MS : FRAME_LOAD_WAIT_MS);
    return () => clearTimeout(t);
  }, [doc.screens, appUrl, mainUrl, loadedFrames, started, reloadKey, loadTick, lod]);
  // The canvas's loading screen, at the start only: until every screen shows the app (its frame loaded, or its kept
  // screenshot shown while the frame loads under it), or BOOT_WAIT_MS have gone. The frames still loading after it
  // has gone are said by a small note in a corner (`warming`), which never covers the canvas.
  const [booting, setBooting] = useState(true);
  const [warming, setWarming] = useState(true);
  const bootLoaded = wantLive.filter((s) => isLoaded(s.id)).length;
  const useful = canvasUseful(
    wantLive.map((s) => s.id),
    isLoaded,
    (id) => shotsShown.has(`${id}:${reloadKey}`),
  );
  const bootDone = booting && appUrl !== undefined && useful;
  const allLive = warming && appUrl !== undefined && bootLoaded >= wantLive.length;
  useEffect(() => {
    if (bootDone) setBooting(false);
  }, [bootDone]);
  const saidUseful = useRef(false);
  useEffect(() => {
    if (booting || saidUseful.current) return;
    saidUseful.current = true;
    onUseful?.();
  }, [booting]);
  useEffect(() => {
    if (allLive) setWarming(false);
  }, [allLive]);
  useEffect(() => {
    const t = setTimeout(() => {
      setBooting(false);
      setWarming(false);
    }, BOOT_WAIT_MS);
    return () => clearTimeout(t);
  }, []);
  const hostedRef = useRef(hosting);
  hostedRef.current = hosting;
  /** The camera from before flying in, to fly back out to when the editor closes. */
  const flewFrom = useRef<Camera | null>(null);
  const prevHost = useRef<string | null>(hostId);
  useEffect(() => {
    const was = prevHost.current;
    prevHost.current = hostId;
    if (hostId === was) return;
    if (hostId) {
      // The canvas's own sheets and dialogs close: the editor over it has the screen now.
      setReportFor(null);
      setSettingsFor(null);
      setPalette(false);
      // Opened (or switched to another screen): one flight into it, to where the editor leaves the canvas clear. The
      // editor is already mounted (its panels show from the first frame); the target is asked again every frame, in
      // case the editor's layout settles after the flight has started.
      if (!was && !flewFrom.current) flewFrom.current = flying.current ?? camRef.current;
      setFocusing(hostId);
      const s = docRef.current.screens.find((x) => x.id === hostId);
      if (s) flyTo(() => focusTarget(docRef.current.screens.find((x) => x.id === hostId) ?? s), 420, undefined, undefined, true);
      return;
    }
    // Closed: fly back out to where the camera was, and bring the rest of the canvas back.
    const back = flewFrom.current;
    flewFrom.current = null;
    setFocusing(null);
    if (back) flyTo(back, 420, undefined, undefined, true);
  }, [hostId]);
  // The focused screen's options came (asked in its editor) or went (picked, discarded): fit the screen with them.
  const hostedOptions = hostId ? (optionFrames?.[hostId]?.length ?? 0) : 0;
  const lastOptions = useRef(hostedOptions);
  useEffect(() => {
    const was = lastOptions.current;
    lastOptions.current = hostedOptions;
    const s = hostId ? docRef.current.screens.find((x) => x.id === hostId) : undefined;
    if (!s || was === hostedOptions || prevHost.current !== hostId || fullRef.current) return;
    flyTo(focusCamera(s), 260);
  }, [hostedOptions]);
  // The focused screen changed size (its viewport, chosen in the editor): fit it again.
  const hostedScreen = hostId ? doc.screens.find((x) => x.id === hostId) : undefined;
  const hostedSize = hostedScreen ? `${hostedScreen.w}x${hostedScreen.h}` : null;
  const lastSize = useRef(hostedSize);
  useEffect(() => {
    const was = lastSize.current;
    lastSize.current = hostedSize;
    if (!hostedScreen || !was || was === hostedSize || prevHost.current !== hostId) return;
    flyTo(focusCamera(hostedScreen), 260);
  }, [hostedSize]);
  // ---------- Full screen (focusFull.ts): the focused screen's frame fills the editor's clear area, at 1:1 ----------
  const full = !!hostId && !!hosting?.full;
  const fullRef = useRef(full);
  fullRef.current = full;
  /** The editor's clear area now, relative to the canvas (null before the editor has laid itself out). */
  const measureFull = (): FullBox | null => fullBoxIn(hostedRef.current?.area?.(), host.current?.getBoundingClientRect());
  /** Where focus puts the camera on `s`: filling the clear area at 1:1 in full screen, else fitted in it. */
  const focusTarget = (s: Screen): Camera => {
    const box = fullRef.current ? measureFull() : null;
    return box ? fullScreenFit(box, s).camera : focusCamera(s);
  };
  /** The clear area the frame fills; null when not full screen. Measured again when the window or the panels resize. */
  const [fullBox, setFullBox] = useState<FullBox | null>(null);
  useLayoutEffect(() => {
    if (!full) {
      setFullBox(null);
      return;
    }
    let tries = 0;
    let raf = 0;
    const remeasure = () => {
      const next = measureFull();
      setFullBox((cur) => (sameBox(cur, next) ? cur : next));
      // The editor may not have laid out its centre yet: look again on the next frames (a second at most).
      if (!next && tries++ < 60 && typeof requestAnimationFrame === "function") raf = requestAnimationFrame(remeasure);
    };
    remeasure();
    const el = hosting?.areaElement?.();
    const ro = el && typeof ResizeObserver !== "undefined" ? new ResizeObserver(remeasure) : null;
    if (el) ro?.observe(el);
    return () => {
      ro?.disconnect();
      if (raf && typeof cancelAnimationFrame === "function") cancelAnimationFrame(raf);
    };
  }, [full, hostId, size.w, size.h]);
  // Toggled on the same screen: one short flight (transform only) to fill the area, or back to the fitted screen. The
  // frame is only resized, never reloaded. (A screen just focused is flown to by the focus flight above.)
  const fullOn = useRef({ full, hostId });
  useEffect(() => {
    const was = fullOn.current;
    fullOn.current = { full, hostId };
    if (!hostId || was.hostId !== hostId || was.full === full) return;
    flyTo(() => focusTarget(docRef.current.screens.find((x) => x.id === hostId) ?? hostedScreen!), 220, undefined, undefined, true);
  }, [full, hostId]);
  // The area resized (the window, a panel collapsed or dragged): stay filling it, at once.
  useEffect(() => {
    if (!fullBox || !hostedScreen || flying.current) return;
    const at = fullScreenFit(fullBox, hostedScreen).camera;
    const c = camRef.current;
    if (c.x !== at.x || c.y !== at.y || c.zoom !== at.zoom) onCamera(at);
  }, [fullBox]);
  /**
   * Focused, the canvas still scrolls, but only as far as the focused screen's edges (24px in from where the editor
   * leaves the canvas clear): scrolling past the end of the app never runs on into empty canvas.
   */
  const clampToFocus = (c: Camera): Camera => {
    const s = hostedScreen;
    // Full screen: the screen fills the area, so the camera stays put.
    if (s && fullRef.current) {
      const box = measureFull();
      if (box) return fullScreenFit(box, s).camera;
    }
    const area = hostedRef.current?.area?.();
    const own = host.current?.getBoundingClientRect();
    if (!s || !area || !own || area.width <= 0 || area.height <= 0) return c;
    const keep = (pos: number, len: number, lo: number, hi: number) => {
      // It fits: it stays inside [lo, hi]. It is bigger: neither end leaves a gap.
      const min = len <= hi - lo ? lo : hi - len;
      const max = len <= hi - lo ? hi - len : lo;
      return Math.min(Math.max(pos, min), max);
    };
    const left = keep(c.x + s.x * c.zoom, s.w * c.zoom, area.left - own.left + 24, area.right - own.left - 24);
    const top = keep(c.y + s.y * c.zoom, s.h * c.zoom, area.top - own.top + 24, area.bottom - own.top - 24);
    return { ...c, x: left - s.x * c.zoom, y: top - s.y * c.zoom };
  };
  const hostBody = useRef<HTMLDivElement | null>(null);
  const handed = useRef<HostedFrame | null>(null);
  const onHostRef = useRef(onHost);
  onHostRef.current = onHost;
  // After each render: tell the editor when the focused screen's frame or box is (re)made, or gone.
  useEffect(() => {
    const s = hostId ? doc.screens.find((x) => x.id === hostId) : undefined;
    const frame = s ? (frames.current.get(s.id) ?? null) : null;
    const body = s ? hostBody.current : null;
    const cur = handed.current;
    // Full screen: the frame is the area's size, not the screen's.
    const sized = s && fullBox ? fullScreenFit(fullBox, s) : s;
    if (cur?.frame === frame && cur?.body === body && cur?.w === sized?.w && cur?.h === sized?.h) return;
    if (!cur && !(frame && body)) return;
    handed.current = s && sized && frame && body ? { frame, body, w: sized.w, h: sized.h } : null;
    onHostRef.current?.(handed.current);
  });
  useEffect(() => () => onHostRef.current?.(null), []);

  // Back from the editor: the camera is still on the screen; fly out to where it was and bring the rest back.
  const returned = useRef(false);
  useEffect(() => {
    if (!returnFrom || returned.current || size.w <= 0 || size.h <= 0) return;
    returned.current = true;
    const t = setTimeout(() => setFocusing(null), 20);
    flyTo(returnFrom.camera, 420, () => onReturned?.(), undefined, true);
    return () => clearTimeout(t);
  }, [size.w, size.h, returnFrom]);

  // First time the canvas has a size and no saved camera: show everything.
  useEffect(() => {
    if (camera || size.w <= 0 || size.h <= 0) return;
    const fit = fitCamera(doc.screens, size.w, size.h, 48, extraBounds(doc));
    if (!arrive || reducedMotion()) {
      onCamera(fit);
      return;
    }
    // Arriving (the prototype's openProject): start further out, then settle on everything in 820ms.
    const z = fit.zoom * 0.55;
    const from = { zoom: z, x: size.w / 2 - ((size.w / 2 - fit.x) / fit.zoom) * z, y: size.h / 2 - ((size.h / 2 - fit.y) / fit.zoom) * z };
    onCamera(from);
    // Under the splash: the flight waits for it to start leaving (below).
    if (arriveHeldRef.current) heldArrival.current = fit;
    else flyTo(fit, 820, undefined, from);
  }, [camera, size.w, size.h, doc.screens, onCamera]);
  useEffect(() => {
    const fit = heldArrival.current;
    if (arriveHeld || !fit) return;
    heldArrival.current = null;
    flyTo(fit, 820, undefined, camRef.current);
  }, [arriveHeld]);

  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (e.code === "Space" && !isTyping(e.target)) space.current = true;
    };
    const up = (e: KeyboardEvent) => {
      if (e.code === "Space") space.current = false;
    };
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
    };
  }, []);

  // ⌘K / Ctrl+K (#331): the canvas's command palette (Present flow…, New flow), which is the
  // omnibar (#1357); `/` opens it too when no field has focus.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.altKey || e.defaultPrevented) return;
      const slash = e.key === "/" && !e.metaKey && !e.ctrlKey && !isTyping(e.target) && !(e.target as HTMLElement | null)?.closest?.("[role=dialog]");
      if (!slash && (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== "k")) return;
      if (document.querySelector("[data-testid=present]") || hostedRef.current) return;
      // E12 SF-1, one sheet at a time: over another modal sheet (the crit deck, compare), ⌘K does nothing, so the
      // next Esc closes that sheet and not a palette above it. The palette itself still closes on ⌘K.
      if (otherModalOpen()) return;
      e.preventDefault();
      setPalette((p) => !p);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Each screen's frame (#328): on `inspa:ready` say hello (so the overlay reports its themes)
  // and force the screen's theme; collect the app's themes and declared data states.
  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      const msg = e.data as {
        type?: unknown;
        version?: unknown;
        themes?: unknown;
        forced?: unknown;
        current?: unknown;
        dataStates?: unknown;
        url?: unknown;
      } | null;
      if (!msg || typeof msg !== "object" || msg.version !== PROTOCOL_VERSION) return;
      const id = [...frames.current].find(([, f]) => f.contentWindow === e.source)?.[0];
      if (!id) return;
      // #1378: remember the page the frame is on, for "Only screens this session changed".
      const at = msg.type === "inspa:ready" || msg.type === "inspa:route" ? urlPath(msg.url) : null;
      if (at) setLanded((cur) => (cur[id] === at ? cur : { ...cur, [id]: at }));
      if (at && typeof msg.url === "string") frameHref.current.set(id, msg.url);
      const win = e.source as Window;
      if (msg.type === "inspa:ready") {
        const el = frames.current.get(id);
        if (el) setReadyFrames((cur) => (cur.get(id) === el ? cur : new Map(cur).set(id, el)));
        const decl = parseDataStates(msg.dataStates);
        if (decl) setDataStates((cur) => (JSON.stringify(cur) === JSON.stringify(decl) ? cur : decl));
        win.postMessage({ type: "inspa:hello", version: PROTOCOL_VERSION }, "*");
        const theme = docRef.current.screens.find((s) => s.id === id)?.theme ?? null;
        sentTheme.current.set(id, theme);
        if (theme) win.postMessage({ type: "inspa:force-theme", version: PROTOCOL_VERSION, theme }, "*");
      } else if (msg.type === "inspa:themes" && Array.isArray(msg.themes)) {
        const list = msg.themes.filter((t): t is string => typeof t === "string");
        if (list.length) setThemes((cur) => (cur.join("|") === list.join("|") ? cur : list));
        // The theme a System screen's app shows by itself: its screenshots are taken in it (no light/dark flip on focus).
        const own = docRef.current.screens.find((s) => s.id === id)?.theme;
        if (!own && msg.forced == null && typeof msg.current === "string" && msg.current) noteAppTheme(msg.current);
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);
  // A theme picked in the settings: tell that screen's live frame right away.
  useEffect(() => {
    for (const s of doc.screens) {
      const f = frames.current.get(s.id);
      const want = s.theme ?? null;
      if (!f?.contentWindow || !sentTheme.current.has(s.id) || sentTheme.current.get(s.id) === want) continue;
      sentTheme.current.set(s.id, want);
      f.contentWindow.postMessage({ type: "inspa:force-theme", version: PROTOCOL_VERSION, theme: want }, "*");
    }
  }, [doc]);
  // (React calls a fresh ref callback with null, then the element, on every render: keep sentTheme.)
  /**
   * Ink v8 (one canvas): ask the screen's live frame which element is under the pointer, then focus the screen with
   * it selected. A frame that doesn't answer (still loading, a screenshot) just stays selected here.
   */
  const focusAt = (s: Screen, clientX: number, clientY: number) => {
    // A frame with the overlay answers within a few ms; one that doesn't is not waited on for long.
    const hit = Promise.race([hitTest(s, clientX, clientY), new Promise<null>((resolve) => setTimeout(() => resolve(null), HIT_WAIT_MS))]);
    if (focusing) return;
    // The rest of the canvas quiets at once; the editor opens with the answer, and the camera flies in as it does.
    beginFocus(s);
    void hit.then((src) => (src ? openEditor(s, { select: src }) : openEditor(s)));
  };
  /** The element under a point of a screen's live frame (`inspa:hit-test`), or null (a screenshot, no answer). */
  const hitTest = (s: Screen, clientX: number, clientY: number): Promise<string | null> => {
    const f = frames.current.get(s.id);
    const win = f?.contentWindow;
    if (!f || !win) return Promise.resolve(null);
    const r = f.getBoundingClientRect();
    if (!r.width || !r.height) return Promise.resolve(null);
    const x = ((clientX - r.left) * s.w) / r.width;
    const y = ((clientY - r.top) * s.h) / r.height;
    const id = `hit-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
    return new Promise<string | null>((resolve) => {
      const done = (v: string | null) => {
        window.removeEventListener("message", on);
        clearTimeout(t);
        resolve(v);
      };
      const on = (e: MessageEvent) => {
        const m = e.data as { type?: string; id?: string; src?: string | null } | null;
        if (e.source === win && m?.type === "inspa:hit" && m.id === id) done(m.src ?? null);
      };
      const t = setTimeout(() => done(null), 600);
      window.addEventListener("message", on);
      win.postMessage({ type: "inspa:hit-test", version: PROTOCOL_VERSION, x, y, id }, "*");
    });
  };
  /**
   * The `src` for a live frame that should show `want`. A new `src` reloads the app in it (a white flash, its state
   * lost), so the one it has is kept while it already shows that page: handing the frame to the editor and back, or
   * the editor naming the page the frame is on, never reloads it.
   */
  const frameSrcFor = (key: string, id: string, want: string): string => {
    const given = frameSrc.current.get(key);
    const at = frameHref.current.get(id);
    const src = given !== undefined && (samePage(want, given) || (at !== undefined && samePage(want, at))) ? given : want;
    frameSrc.current.set(key, src);
    return src;
  };
  /** Reload this screen's frame only (E04 FR-11, ⌘R on the selected screen). */
  const reloadFrame = (id: string) => {
    try {
      frames.current.get(id)?.contentWindow?.location.reload();
    } catch {
      // A frame on another origin: reload by its address.
      const f = frames.current.get(id);
      if (f) f.setAttribute("src", f.getAttribute("src") ?? "");
    }
  };
  const frameRef = (id: string) => (el: HTMLIFrameElement | null) => {
    if (el) frames.current.set(id, el);
    else if (frames.current.get(id)?.isConnected === false) frames.current.delete(id);
  };

  /** A layout change that Undo can take back. */
  /** Where a new Scratch item goes (Ink v8): to the right of everything on the canvas, so it never lands on a screen. */
  const besideContent = (w: number, h: number) => {
    const all = [boundsOf(doc.screens), ...extraBounds(doc)].filter((b): b is NonNullable<typeof b> => !!b);
    if (!all.length) return { x: (size.w / 2 - cam.x) / cam.zoom, y: (size.h / 2 - cam.y) / cam.zoom };
    const right = Math.max(...all.map((b) => b.x + b.w));
    const top = Math.min(...all.map((b) => b.y));
    return { x: right + SCREEN_GAP + w / 2, y: top + h / 2 };
  };
  /** Put a picture on Scratch (Ink v8): store it, then place it beside everything else at its own shape. */
  const imageInput = useRef<HTMLInputElement>(null);
  const addImageFile = async (file: File) => {
    if (!onUploadImage || !/^image\/(png|jpeg|webp|gif)$/.test(file.type)) return;
    const buf = new Uint8Array(await file.arrayBuffer());
    let bin = "";
    for (let k = 0; k < buf.length; k += 0x8000) bin += String.fromCharCode(...buf.subarray(k, k + 0x8000));
    const url = URL.createObjectURL(file);
    const natural = await new Promise<{ w: number; h: number }>((resolve) => {
      const img = new Image();
      img.onload = () => resolve({ w: img.naturalWidth || 640, h: img.naturalHeight || 400 });
      img.onerror = () => resolve({ w: 640, h: 400 });
      img.src = url;
    });
    URL.revokeObjectURL(url);
    try {
      const name = await onUploadImage(btoa(bin));
      addScratch(addImage(doc.scratch ?? [], besideContent(Math.min(natural.w, 640), Math.min(natural.h, 640)), name, natural).items);
    } catch {
      /* the server said no (not an image, too big): nothing is added */
    }
  };
  // Paste a picture anywhere on the canvas (not into a field) and it lands on Scratch.
  const pasteRef = useRef(addImageFile);
  pasteRef.current = addImageFile;
  useEffect(() => {
    if (!onUploadImage) return;
    const paste = (e: ClipboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t?.closest?.("input, textarea, [contenteditable]") || hostedRef.current) return;
      const f = [...(e.clipboardData?.files ?? [])].find((x) => x.type.startsWith("image/"));
      if (!f) return;
      e.preventDefault();
      void pasteRef.current(f);
    };
    addEventListener("paste", paste);
    return () => removeEventListener("paste", paste);
  }, [onUploadImage]);
  // The editor's Frame and Sticky tools land here (Ink v8): add the draft or the note once per request.
  const doneAction = useRef(0);
  useEffect(() => {
    if (!action || action.n === doneAction.current) return;
    doneAction.current = action.n;
    if (action.kind === "draft") addScratch(addDraft(doc.scratch ?? [], besideContent(DRAFT_SIZE.w, DRAFT_SIZE.h)).items);
    else addScratch(addScratchNote(doc.scratch ?? [], besideContent(NOTE_SIZE.w, NOTE_SIZE.h)).items);
  }, [action?.n]);
  /** #236: a new blank draft beside everything, shown with the rest of the canvas. */
  const fakeCodegen = useMemo(() => fakeDraftCodegen(), []);
  const addBlank = () => {
    const r = addBlankDraft(blankDraftsOf(doc), besideContent(BLANK_DRAFT_SIZE.w, BLANK_DRAFT_SIZE.h));
    const next = withBlankDrafts(doc, r.drafts);
    change(next);
    fitTo(next);
  };
  /** Add a Scratch item and show the whole canvas with it. */
  const addScratch = (items: ScratchItem[]) => {
    const added = items.find((i) => !(doc.scratch ?? []).some((x) => x.id === i.id));
    // A note, draft or image added from the tools goes in the Scratch section (made around it when there is none).
    const next = added ? addToScratch(withScratch(doc, items), added.id) : withScratch(doc, items);
    change(next);
    fitTo(next);
  };
  const change = (next0: WorkspaceDoc) => {
    // Every section is sized for what it holds (a hugging one grows and shrinks with it): the Canvas grouping docs page.
    const next = layoutSections(next0);
    if (next === doc) return;
    setUndo((u) => [...u, doc].slice(-MAX_UNDO));
    onChange(next);
  };
  const undoLast = () => {
    const prev = undo[undo.length - 1];
    if (!prev) return;
    setUndo((u) => u.slice(0, -1));
    onChange(prev);
  };

  const duplicate = (id: string) => {
    const r = duplicateScreen(doc, id);
    if (!r) return;
    change(r.doc);
    setSelected(r.id);
    if (settingsFor) setSettingsFor(r.id);
  };
  const applySettings = (id: string, patch: ScreenSettings) => {
    change(setScreenSettings(doc, id, patch));
    if (patch.branch === "main" && !mainUrl) onNeedMain?.();
  };

  // Focus a screen: select it and bring it into view.
  useEffect(() => {
    if (!focus || size.w <= 0 || size.h <= 0) return;
    const s = docRef.current.screens.find((x) => x.id === focus.id);
    if (!s) return;
    setSelected(s.id);
    onCamera(fitCamera([s], size.w, size.h));
    // Only on a new request (or once the canvas has a size).
  }, [focus, size.w > 0 && size.h > 0]);

  const center = () => ({ x: size.w / 2, y: size.h / 2 });
  // The zoom menu and the + / − keys animate (ZOOM_ANIM_MS), as the focus flight does, instead of jumping; pressed again
  // mid-way, the next step builds on where the last one is going.
  /** ⌘+ / ⌘− and the navigator's − and +: the next preset (4, 10, 25, 50, 75, 100, 150, 200, 400%) from the readout (E03 SH-2). */
  const zoomStep = (dir: 1 | -1) => {
    const t = targetCam();
    flyTo(zoomAt(t, readoutStep(t.zoom, dir) / t.zoom, center().x, center().y), ZOOM_ANIM_MS);
  };
  /** ⇧2: the selected screens fill the view. */
  const zoomToSelection = () => {
    const picked = doc.screens.filter((x) => sel.includes(x.id));
    if (picked.length && size.w > 0 && size.h > 0) flyTo(fitCamera(picked, size.w, size.h), ZOOM_ANIM_MS);
  };
  const zoomToFit = () => flyTo(fitCamera(doc.screens, size.w, size.h, 48, extraBounds(doc)), ZOOM_ANIM_MS);
  /** To a zoom (1 = 100%) about the middle of the view, animated. */
  const zoomTo = (zoom: number) => {
    const t = targetCam();
    flyTo(zoomAt(t, clampZoom(zoom) / t.zoom, center().x, center().y), ZOOM_ANIM_MS);
  };
  /**
   * The canvas's zoom keys, with no key held or with Ctrl/⌘ (which would zoom the browser's page: over the canvas they
   * zoom the canvas instead): + or = in, − out, 0 to 100%; Shift + 1 to fit, Shift + 0 to 100%. True when it took the key.
   */
  const zoomKey = (e: { key: string; code: string; shiftKey: boolean }): boolean => {
    if (e.shiftKey && e.code === "Digit1") zoomToFit();
    else if (e.shiftKey && e.code === "Digit2") zoomToSelection();
    else if (e.shiftKey && e.code === "Digit0") zoomTo(1);
    else if (e.key === "+" || e.key === "=") zoomStep(1);
    else if (e.key === "-" || e.key === "_") zoomStep(-1);
    else if (e.key === "0") zoomTo(1);
    else return false;
    return true;
  };
  const spreadRef = useRef<() => void>(() => undefined);
  const zoomKeyRef = useRef(zoomKey);
  zoomKeyRef.current = zoomKey;
  spreadRef.current = () => {
    const one = doc.screens.find((x) => x.id === (sel.length === 1 ? sel[0] : selected));
    if (one) setStates(one.id, one.states?.length ? null : statesFor(one, dataStates));
  };
  // M opens and closes the minimap (E03 SH-5), from anywhere on the canvas home but a text field.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || e.key.toLowerCase() !== "m") return;
      if (hostedRef.current || pageRef.current === "system" || isTyping(e.target) || document.querySelector("[data-testid=present]")) return;
      e.preventDefault();
      setMapOpen((o) => !o);
    };
    const onConnectors = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || !e.shiftKey || (e.code !== "KeyC" && e.code !== "KeyS")) return;
      if (hostedRef.current || pageRef.current === "system" || isTyping(e.target)) return;
      e.preventDefault();
      // Shift+C shows every connector at full strength (E05); Shift+S spreads the selected screen's states (E04 FR-7).
      if (e.code === "KeyC") setShowAllConnectors((o) => !o);
      else spreadRef.current();
    };
    window.addEventListener("keydown", onConnectors);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("keydown", onConnectors);
    };
  }, []);
  // Ctrl/⌘ + = / − / 0 anywhere on the canvas home zoom the canvas, never the browser's page (not while focused on a
  // screen: the editor has its own zoom, and not while presenting).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || hostedRef.current || document.querySelector("[data-testid=present]")) return;
      if (pageRef.current === "system") return; // the Design system page has a camera of its own
      if (!["=", "+", "-", "_", "0"].includes(e.key)) return;
      e.preventDefault();
      zoomKeyRef.current({ key: e.key, code: e.code, shiftKey: false });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const onWheel = (e: ReactWheelEvent) => {
    gestureAt.current = Date.now();
    if (!hostId) {
      // A mouse wheel, a pinch, or Ctrl/⌘ + wheel glides to the zoom at the pointer; a trackpad's scroll pans at once
      // (wheelIntent tells them apart).
      const now = performance.now();
      const { kind, act } = wheelIntent(e, lastWheel.current, now);
      lastWheel.current = { kind, at: now };
      const g = beginGlide();
      if (act === "zoom") {
        const px = e.clientX - g.left;
        const py = e.clientY - g.top;
        // Direct, no easing (E03 SH-2): the layer is at the zoom the wheel says, this frame.
        glideTo(zoomAt(g.target, wheelZoomFactor(e, kind), px, py), px, py, false);
      } else {
        const line = e.deltaMode === 1 ? 33 : 1;
        // Shift + a mouse wheel: sideways (unless the browser already turned it into deltaX).
        if (kind === "mouse" && e.shiftKey && !e.deltaX) panBy(-e.deltaY * line, 0);
        else panBy(-e.deltaX * line, -e.deltaY * line);
      }
      return;
    }
    // Focused on a screen: the editor over the canvas follows React's camera, so it gets every step.
    const c = stopFlight();
    if (e.ctrlKey || e.metaKey) {
      const r = host.current!.getBoundingClientRect();
      onCamera(zoomAt(c, Math.exp(-e.deltaY * 0.01), e.clientX - r.left, e.clientY - r.top));
    } else {
      const next = { ...c, x: c.x - e.deltaX, y: c.y - e.deltaY };
      onCamera(hostId ? clampToFocus(next) : next);
    }
  };
  // Browsers fire ctrl+wheel for pinch; stop the page itself from zooming.
  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const stop = (e: WheelEvent) => e.preventDefault();
    el.addEventListener("wheel", stop, { passive: false });
    return () => el.removeEventListener("wheel", stop);
  }, []);

  const onBackgroundDown = (e: ReactPointerEvent) => {
    if (e.button !== 0 && e.button !== 1) return;
    const t = e.target as HTMLElement;
    if (!space.current && e.button === 0 && t.closest("[data-screen]")) return;
    // The Section tool: a drag draws a section (the Canvas grouping docs page).
    if (sectionTool && !space.current && e.button === 0) {
      const p = toCanvas(e.clientX, e.clientY);
      gesture.current = { kind: "section", sx: e.clientX, sy: e.clientY, ox: p.x, oy: p.y };
      setSectionDraft({ x: p.x, y: p.y, w: 0, h: 0 });
      host.current?.setPointerCapture?.(e.pointerId);
      return;
    }
    // A drag on empty canvas with the Select tool marquee-selects the screens it touches (E03 SH-1, #330); Space-drag and a
    // middle-button drag pan instead.
    if (!space.current && e.button === 0 && !hostId) {
      const p = toCanvas(e.clientX, e.clientY);
      gesture.current = { kind: "marquee", sx: e.clientX, sy: e.clientY, ox: p.x, oy: p.y, add: e.shiftKey };
      // A click on empty canvas clears the selection; a drag then selects what it touches (Shift adds to it).
      if (!e.shiftKey) {
        setSelected(null);
        setSelSection(null);
      }
      setMarquee({ x: p.x, y: p.y, w: 0, h: 0 });
      host.current?.setPointerCapture?.(e.pointerId);
      return;
    }
    // Space-drag, a middle-button drag, or (focused) any drag: pans the layer directly (panBy, from the last pointer position: sx/sy move with it).
    const c = hostId ? stopFlight() : shownCam();
    gesture.current = { kind: "pan", sx: e.clientX, sy: e.clientY, ox: c.x, oy: c.y };
    if (!t.closest("[data-screen]")) {
      setSelected(null);
      setSelSection(null);
    }
    host.current?.setPointerCapture?.(e.pointerId);
  };
  /** Canvas coordinates of a pointer position. */
  const toCanvas = (clientX: number, clientY: number) => {
    const r = host.current?.getBoundingClientRect();
    const c = shownCam();
    return { x: (clientX - (r?.left ?? 0) - c.x) / c.zoom, y: (clientY - (r?.top ?? 0) - c.y) / c.zoom };
  };
  // Ink v8 H3 (./CanvasSketch.tsx): the Pen draws on empty canvas, into sketch frames in Scratch.
  const sketch = useCanvasSketch({
    doc,
    zoom: cam.zoom,
    toCanvas,
    change,
    panning: () => space.current,
    onBuild: onBuild && canNewScreen ? onBuild : undefined,
    blocked: palette || !!presenting || !!hostId,
    // The sketches' drags through the canvas, so a section's box follows them (the Canvas grouping docs page); the layer
    // is drawn with the Scratch items as shown (`sketch.layer(shown.scratch)` below).
    onItemDrag: (id, dx, dy) => setDrag({ ids: [], scratch: [id], dx, dy }),
    onItemDragEnd: () => setDrag(null),
    onItemDrop: (id, dx, dy) => {
      setDrag(null);
      change(moveItems(docRef.current, { scratch: [id] }, dx, dy));
    },
  });
  // One tool at a time: the Pen turns the Section tool off.
  useEffect(() => {
    if (sketch.active) setSectionTool(false);
  }, [sketch.active]);
  /** Pointer down on a screen: Shift toggles it in the selection; otherwise it's selected (kept in a multi-selection). */
  const pickScreen = (e: ReactPointerEvent, id: string): string[] => {
    let next: string[];
    if (e.shiftKey) next = sel.includes(id) ? sel.filter((x) => x !== id) : [...sel, id];
    else next = sel.includes(id) ? [...sel.filter((x) => x !== id), id] : [id];
    setSel(next);
    setSelSection(null);
    return next;
  };
  const onTitleDown = (e: ReactPointerEvent, s: Screen) => {
    if (e.button !== 0 || space.current || renaming === s.id || linkFrom) return;
    e.stopPropagation();
    const next = pickScreen(e, s.id);
    if (!next.includes(s.id)) return;
    gesture.current = {
      kind: "move",
      ids: next,
      sx: e.clientX,
      sy: e.clientY,
      ox: 0,
      oy: 0,
      ...(!e.shiftKey && next.length > 1 ? { clickSelects: s.id } : {}),
    };
    host.current?.setPointerCapture?.(e.pointerId);
  };
  const onSectionDown = (e: ReactPointerEvent, id: string) => {
    if (e.button !== 0 || space.current || renamingSection === id) return;
    e.stopPropagation();
    setSel([]);
    setSelSection(id);
    const sec = sectionsOf(doc).find((x) => x.id === id);
    gesture.current = { kind: "move", ids: sec?.screens ?? [], section: id, sx: e.clientX, sy: e.clientY, ox: 0, oy: 0 };
    host.current?.setPointerCapture?.(e.pointerId);
  };
  const onPointerMove = (e: ReactPointerEvent) => {
    const g = gesture.current;
    if (!g) return;
    gestureAt.current = Date.now();
    const dx = e.clientX - g.sx;
    const dy = e.clientY - g.sy;
    if (g.kind === "pan" && !hostId) {
      g.sx = e.clientX;
      g.sy = e.clientY;
      if (dx || dy) panBy(dx, dy);
    } else if (g.kind === "pan") onCamera(clampToFocus({ ...cam, x: g.ox + dx, y: g.oy + dy }));
    else if (g.kind === "marquee") setMarquee({ x: g.ox, y: g.oy, w: dx / cam.zoom, h: dy / cam.zoom });
    else if (g.kind === "section") setSectionDraft({ x: g.ox, y: g.oy, w: dx / cam.zoom, h: dy / cam.zoom });
    else setDrag({ ids: g.ids ?? [], ...(g.section ? { section: g.section } : {}), dx: dx / cam.zoom, dy: dy / cam.zoom });
  };
  const onPointerUp = () => {
    const g = gesture.current;
    gesture.current = null;
    if (g?.kind === "marquee") {
      const marquee = viewApi.getState().marquee;
      if (marquee && (Math.abs(marquee.w) > 2 || Math.abs(marquee.h) > 2)) {
        const hit = screensInRect(doc, marquee);
        setSel((cur) => (g.add ? [...cur.filter((x) => !hit.includes(x)), ...hit] : hit));
        setSelSection(null);
      }
      setMarquee(null);
    }
    if (g?.kind === "section") {
      const r = viewApi.getState().sectionDraft;
      setSectionDraft(null);
      setSectionTool(false);
      if (r) {
        // A click (no drag) makes a section of the usual size there.
        const tiny = Math.abs(r.w) * cam.zoom < 8 && Math.abs(r.h) * cam.zoom < 8;
        const made = drawSection(doc, tiny ? { x: r.x - EMPTY_SECTION.w / 2, y: r.y - EMPTY_SECTION.h / 2, ...EMPTY_SECTION } : r);
        change(made.doc);
        setSel([]);
        setSelSection(made.id);
        setRenamingSection(made.id);
      }
    }
    const drag = viewApi.getState().drag;
    const moved = !!drag && (Math.round(drag.dx) !== 0 || Math.round(drag.dy) !== 0);
    if (g?.kind === "move" && drag && moved) {
      change(g.section ? moveSection(doc, g.section, drag.dx, drag.dy) : moveScreens(doc, drag.ids, drag.dx, drag.dy));
    } else if (g?.kind === "move" && g.clickSelects) setSelected(g.clickSelects);
    setDrag(null);
  };

  /** Selected screens that still exist, in canvas order. */
  const selIds = doc.screens.filter((s) => sel.includes(s.id)).map((s) => s.id);
  const align = (mode: AlignMode) => change(alignScreens(doc, selIds, mode));
  const distribute = (axis: DistributeAxis) => change(distributeScreens(doc, selIds, axis));
  const onKeyDown = (e: ReactKeyboardEvent) => {
    // Focused: the editor over the canvas has the keyboard.
    if (hostId) return;
    if (isTyping(e.target)) return;
    const sel = doc.screens.find((s) => s.id === selected);
    if (e.key === "Escape" && linkFrom) {
      setLinkFrom(null);
    } else if (e.key === "Escape" && (selIds.length > 1 || selSection)) {
      setSel([]);
      setSelSection(null);
    } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
      e.preventDefault();
      undoLast();
    } else if (sel && (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "d") {
      e.preventDefault();
      duplicate(sel.id);
    } else if (sel && e.key === "Enter" && !isControl(e.target, e.currentTarget)) {
      e.preventDefault();
      onOpen(sel);
    } else if (selIds.length > 1 && (e.key === "Delete" || e.key === "Backspace")) {
      e.preventDefault();
      change(selIds.reduce(removeScreen, doc));
      setSelected(null);
      if (settingsFor && selIds.includes(settingsFor)) setSettingsFor(null);
    } else if (sel && (e.key === "Delete" || e.key === "Backspace")) {
      e.preventDefault();
      change(removeScreen(doc, sel.id));
      setSelected(null);
      if (settingsFor === sel.id) setSettingsFor(null);
    } else if (!sel && selSection && (e.key === "Delete" || e.key === "Backspace")) {
      e.preventDefault();
      change(removeSection(doc, selSection));
      setSelSection(null);
    } else if (sel && e.key === "F2") {
      e.preventDefault();
      setRenaming(sel.id);
    } else if (!e.metaKey && !e.ctrlKey && !e.altKey && zoomKey(e)) e.preventDefault();
  };

  // The Link banner says "Esc cancels", wherever focus is (#15): Link is picked from an outline row's or a screen's
  // ⋯ menu, which keep focus outside the canvas space. An open menu takes its Esc first (it stops it in capture), and
  // a field being typed in keeps it; Esc on the canvas space is handled by `onKeyDown` above.
  useViewEffect((s) => !!s.linkFrom, () => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || isTyping(e.target) || hostedRef.current) return;
      setLinkFrom(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // ---- Flows and Present (#331) ----
  const finishLink = (to: string) => {
    const from = linkFrom;
    setLinkFrom(null);
    if (!from || from === to) return;
    const r = connectScreens(doc, from, to);
    if (r) change(r.doc);
    setSelected(to);
  };
  const newFlow = () => {
    // From the selected screens, in the order they were selected.
    const r = createFlow(
      doc,
      nextFlowName(doc),
      sel.filter((id) => doc.screens.some((s) => s.id === id)),
    );
    change(r.doc);
    setFlowsOpen(true);
  };
  const present = (flowId: string) => {
    setPalette(false);
    setLinkFrom(null);
    setPresenting({ flow: flowId });
    loadNotes?.().then(setPresentNotes, () => setPresentNotes([]));
  };
  const linkScreen = linkFrom ? doc.screens.find((s) => s.id === linkFrom) : undefined;
  const presentFlow = presenting ? flowsOf(doc).find((f) => f.id === presenting.flow) : undefined;
  const pinTarget = hostId ?? (sel.length === 1 && doc.screens.some((s) => s.id === sel[0]) ? sel[0]! : null);
  // P1-6: a crit deck of the selected screens (canvas order); from a screen's ⋯ menu, the selection when it is in it.
  const selScreens = critScreensOf(doc, sel);
  const critDeck = (ids: string[], title?: string) => {
    if (!onCritDeck || !ids.length) return;
    setPalette(false);
    onCritDeck(ids, title);
  };
  const critFromMenu = (id: string) => critDeck(sel.includes(id) && selScreens.length > 1 ? selScreens.map((s) => s.id) : [id]);
  const paletteCommands: Command[] = [
    ...(onCritDeck && selScreens.length
      ? [
          {
            id: "crit-deck",
            title: critCommandTitle(selScreens.length),
            group: "Canvas",
            keywords: "crit review deck feedback comments share present slides",
            run: () => critDeck(selScreens.map((s) => s.id)),
          },
        ]
      : []),
    // With nothing selected: one per flow, its screens in flow order.
    ...(onCritDeck && !sel.length
      ? flowsOf(doc)
          .filter((f) => flowScreens(doc, f).length)
          .map((f) => ({
            id: `crit-deck-${f.id}`,
            title: `Make a crit deck from ${f.name}`,
            group: "Flows",
            keywords: "crit review deck feedback comments share flow",
            run: () =>
              critDeck(
                flowScreens(doc, f).map((s) => s.id),
                f.name,
              ),
          }))
      : []),
    ...flowsOf(doc).map((f) => ({
      id: `present-${f.id}`,
      title: `Present flow… ${f.name}`,
      group: "Flows",
      keywords: "present presenter mode slideshow prototype play",
      disabled: !flowScreens(doc, f).length,
      run: () => present(f.id),
    })),
    {
      id: "flow-new",
      title: sel.length ? `New flow from ${sel.length} selected screen${sel.length === 1 ? "" : "s"}` : "New flow",
      group: "Flows",
      run: newFlow,
    },
    { id: "flows-panel", title: "Show flows", group: "Flows", run: () => setFlowsOpen(true) },
    // #1379: a flow's report.
    ...flowsOf(doc).map((f) => ({
      id: `report-${f.id}`,
      title: `Flow report… ${f.name}`,
      group: "Flows",
      keywords: "report states missing dead end branches off-system audit",
      run: () => openReport(f.id),
    })),
    // #1375: the selected screen's states beside it.
    ...(sel.length === 1 && doc.screens.some((s) => s.id === sel[0])
      ? [
          {
            id: "screen-states",
            title: doc.screens.find((s) => s.id === sel[0])?.states?.length ? "Hide this screen's states" : "Show this screen's states",
            group: "Canvas",
            keywords: "states empty loading error missing",
            run: () => toggleStates(sel[0]!),
          },
        ]
      : []),
    // #234: pin what is open in the selected (or focused) screen as a named frame.
    ...(pinTarget
      ? [
          {
            id: "pin-state",
            title: "Pin this state",
            group: "Canvas",
            keywords: "pin modal drawer dialog wizard step open state frame",
            run: () => startPin(pinTarget),
          },
        ]
      : []),
    // #1377: put a library component on the canvas.
    ...(library && library.harness
      ? library.list
          .filter((c) => c.shared || c.uses >= 2)
          .map((c) => ({
            id: `component-${c.file}#${c.name}`,
            title: `Add component to canvas… ${c.name}`,
            group: "Components",
            keywords: "component library system variants grid",
            run: () => addNode(c),
          }))
      : []),
    {
      id: "blank-draft-new",
      title: "New blank draft",
      group: "Canvas",
      keywords: "empty draft frame drag components library arrange layout make code",
      run: addBlank,
    },
    { id: "zoom-fit", title: "Zoom to fit", group: "Canvas", run: () => zoomToFit() },
    // The wheel's Open, for the keyboard (#1360): into the selected screen, or up to every session.
    {
      id: "open-screen",
      title: "Open the selected screen",
      group: "Canvas",
      keywords: "go in one level editor enter",
      disabled: sel.length !== 1,
      ...(sel.length !== 1 ? { reason: "Select one screen" } : {}),
      run: () => {
        const s = doc.screens.find((x) => x.id === sel[0]);
        if (s) onOpen(s);
      },
    },
    ...(onSessions ? [{ id: "sessions", title: "All sessions", group: "Session", keywords: "go up one level status switch", run: onSessions }] : []),
    // Find (#1357): every screen on the canvas; running one selects it and brings it into view.
    ...doc.screens.map((s) => ({
      id: `screen-${s.id}`,
      title: screenTitle(s),
      group: "Screens",
      keywords: `screen page ${s.route} ${viewportLabel(s)}`,
      section: "find" as const,
      kind: "screen" as const,
      detail: viewportLabel(s),
      run: () => {
        setSelected(s.id);
        if (size.w > 0 && size.h > 0) onCamera(fitCamera([s], size.w, size.h));
      },
    })),
  ];
  // The omnibar's chips (#1357): the session, then the screen when exactly one is selected.
  const chipScreen = sel.length === 1 ? doc.screens.find((s) => s.id === sel[0]) : undefined;
  const omniChips = targetChips({ session: sessionName ?? "Canvas", ...(chipScreen ? { screen: screenTitle(chipScreen) } : {}) });
  // On the Design system page, a selected token or component is the omnibar's target: asking changes it at its definition.
  const systemChips: OmnibarChip[] | null =
    page === "system" && sysTarget
      ? [
          { level: "session", label: sessionName ?? "Canvas" },
          { level: "element", label: targetLabel(sysTarget), detail: targetDetail(sysTarget) },
        ]
      : null;

  // T and the held Q (#1359, #1360, ./CanvasVerbs.tsx): the omnibar's verbs on the screen under the pointer, or the session.
  const verbsLayer = useCanvasVerbs({
    screens: doc.screens,
    sessionName: sessionName ?? "Canvas",
    selected: chipScreen,
    blocked: palette || !!presenting || !!hostId,
    ask: (s) => {
      if (s) setSelected(s.id);
      else {
        setSel([]);
        setSelSection(null);
      }
      setPalette(true);
    },
    open: onOpen,
    ticket: onCreateTicket ? (s) => onCreateTicket({ text: "", level: s ? "screen" : "session" }, s) : undefined,
    up: onSessions,
    check: onHandOff && changeCount > 0 ? onHandOff : undefined,
  });

  const settingsScreen = settingsFor ? doc.screens.find((s) => s.id === settingsFor) : undefined;
  const routeOptions = [...new Set(["/", ...routes.filter((r) => !r.dynamic).map((r) => r.path)])];
  const addOne = () => {
    const { doc: next, id } = addScreen(doc, addRoute, addViewport);
    change(next);
    setSelected(id);
    // As in the prototype, the camera goes to what was just made, so it is never off screen or under a panel.
    if (size.w > 0 && size.h > 0) flyTo(fitCamera(next.screens, size.w, size.h, 48, extraBounds(next)), 420);
  };
  const addAll = () => {
    const next = addAllPages(doc, routeOptions, addViewport);
    change(next);
    if (size.w > 0 && size.h > 0) flyTo(fitCamera(next.screens, size.w, size.h, 48, extraBounds(next)), 420);
  };
  const canAddAll = !(routeOptions.length < 2 && doc.screens.some((s) => s.route === "/" && s.viewport === (resolveSize(addViewport)?.viewport ?? "desktop")));
  /** The omnibar on the session, whatever is selected: where "Describe a new screen" is asked (#1358). */
  const askSession = () => {
    setSel([]);
    setSelSection(null);
    setPalette(true);
  };

  // ---- States beside a screen (#1375), components on the canvas (#1377), flow report (#1379) ----
  /** The States control: on with every state the app declares plus Loading and Request error; off with null. */
  const setStates = (id: string, states: string[] | null) => change(setScreenStates(doc, id, states));
  const toggleStates = (id: string) => {
    const s = doc.screens.find((x) => x.id === id);
    if (s) setStates(id, s.states?.length ? null : statesFor(s, dataStates));
  };
  // #234: pin what is open in a screen's live frame (a modal, a drawer, a wizard step) as a named frame in its state row.
  const [pinning, setPinning] = useState<PinStateRequest | null>(null);
  const startPin = (id: string) => {
    const s = doc.screens.find((x) => x.id === id);
    if (!s) return;
    setPalette(false);
    setPinning({ kind: "pin", screen: s, frame: () => frames.current.get(id)?.contentWindow ?? null, route: routeOf(frameHref.current.get(id)) ?? s.route });
  };
  /** Open the editor on a screen with a state forced (a state frame, or a cell of the flow report). */
  const openState = (s: Screen, state: string | null) => (state ? onOpen(s, { route: stateRoute(s, state, dataStates) }) : onOpen(s));
  const openReport = (flowId: string) => {
    setPalette(false);
    setReportFor(flowId);
  };
  /** Put a component on the canvas: where it was dropped, else in free space (then brought into view). */
  const addNode = (c: { name: string; file: string; props: CatalogComponent["props"]; extends: string[] }, at?: { x: number; y: number }) => {
    const box = newNodeSize(c);
    const r = addComponent(doc, c, box, at && { x: Math.round(at.x - box.w / 2), y: Math.round(at.y) });
    change(r.doc);
    setSel([]);
    setSelSection(null);
    setNodeFocus({ id: r.id });
    const node = componentsOf(r.doc).find((n) => n.id === r.id);
    if (at || !node || size.w <= 0 || size.h <= 0) return;
    // Show the node with the screens, so its instances on them can be seen; on a canvas too big
    // for that (the screens would be too small to run live), the node alone.
    const all = fitCamera(r.doc.screens, size.w, size.h, 48, extraBounds(r.doc));
    onCamera(all.zoom >= MIN_LIVE_ZOOM ? all : fitCamera([], size.w, size.h, 48, [componentBox(node)]));
  };
  // ---- The System tab (SystemView.tsx): the components and tokens, and the design check over every screen. ----
  const libraryList = library?.list;
  const loadSystemComponents = useMemo(() => (libraryList ? async () => libraryList : null), [libraryList]);
  const loadSystemTokens = library?.loadTokens ?? checks?.loadTokens ?? null;
  const checkedScreens = doc.screens.filter((s) => screenChecks.counts[s.id] != null);
  const offTotal = checkedScreens.reduce((n, s) => n + (screenChecks.counts[s.id] ?? 0), 0);
  const worstScreen = checkedScreens.reduce<Screen | null>(
    (w, s) => ((screenChecks.counts[s.id] ?? 0) > (w ? (screenChecks.counts[w.id] ?? 0) : 0) ? s : w),
    null,
  );
  // Opening the check: focus the screen with the most off-system values, then open its check once its editor is up.
  const liveCheck = useLiveCheck();
  const [checkWanted, setCheckWanted] = useState<{ from: LiveCheck | null } | null>(null);
  useEffect(() => {
    if (!checkWanted || !liveCheck || liveCheck === checkWanted.from) return;
    showScreenCheck(liveCheck);
    setCheckWanted(null);
  }, [checkWanted, liveCheck]);
  const systemHealth = checkedScreens.length
    ? {
        off: offTotal,
        title: worstScreen
          ? `${offTotal} off-system ${offTotal === 1 ? "value" : "values"} on ${checkedScreens.filter((s) => screenChecks.counts[s.id]).length} of ${checkedScreens.length} screens. Open ${screenTitle(worstScreen)}, the screen with the most, and its design check`
          : `Every value on the ${checkedScreens.length} checked ${checkedScreens.length === 1 ? "screen" : "screens"} uses your tokens`,
        ...(worstScreen
          ? {
              onOpen: () => {
                if (worstScreen.id === hosting?.id && liveCheck) return showScreenCheck(liveCheck);
                setCheckWanted({ from: liveCheck });
                onOpen(worstScreen);
              },
            }
          : {}),
      }
    : null;
  // The Design tab with nothing selected (#146): every checked screen's findings, by kind; Review is the health's open.
  const canvasFindings = sumFindings(checkedScreens.map((s) => screenChecks.findings[s.id]));
  // The System tab leads with what the selected (or focused) screen is made of.
  const contextScreen = doc.screens.find((x) => x.id === (hosting?.id ?? (sel.length === 1 ? sel[0] : undefined)));
  const contextRoute = contextScreen ? routes.find((r) => r.path === routePath(contextScreen.route)) : undefined;
  const systemContext = useMemo(() => (contextRoute ? { route: contextRoute, routes } : null), [contextRoute, routes]);
  const systemActions: ComponentAction[] = library
    ? [
        {
          id: "canvas",
          label: "Show on canvas",
          run: (c) => {
            const node = componentsOf(doc).find((n) => n.name === c.name && n.file === c.file);
            if (!node) return addNode(c);
            setNodeFocus({ id: node.id });
            if (size.w > 0 && size.h > 0) onCamera(fitCamera([], size.w, size.h, 120, [componentBox(node)]));
          },
        },
        { id: "edit", label: "Edit component", run: (c) => library.onOpen({ name: c.name, file: c.file }) },
      ]
    : [];

  // ---- Shared by the title buttons on the canvas and the Screens sidebar (#1365) ----
  const fitTo = (next: WorkspaceDoc) => {
    if (size.w > 0 && size.h > 0) onCamera(fitCamera(next.screens, size.w, size.h, 48, extraBounds(next)));
  };
  const showScreen = (s: Screen) => {
    setSelected(s.id);
    if (size.w > 0 && size.h > 0) onCamera(fitCamera([s], size.w, size.h));
  };
  const showSection = (id: string) => {
    const sec = sectionsOf(doc).find((x) => x.id === id);
    if (!sec) return;
    setSel([]);
    setSelSection(id);
    if (size.w > 0 && size.h > 0) onCamera(fitCamera([], size.w, size.h, 48, [sec]));
  };
  const deleteScreen = (id: string) => {
    change(removeScreen(doc, id));
    setSel((cur) => cur.filter((x) => x !== id));
    if (settingsFor === id) setSettingsFor(null);
  };
  const toggleSettings = (id: string) => {
    setSelected(id);
    setSettingsFor((cur) => (cur === id ? null : id));
  };
  const ungroup = (id: string) => {
    change(removeSection(doc, id));
    if (selSection === id) setSelSection(null);
  };
  const deleteSection = (id: string) => {
    const gone = sectionsOf(doc).find((s) => s.id === id)?.screens ?? [];
    change(removeSectionAndScreens(doc, id));
    setSel((cur) => cur.filter((x) => !gone.includes(x)));
    if (selSection === id) setSelSection(null);
    if (settingsFor && gone.includes(settingsFor)) setSettingsFor(null);
  };

  // ---- Auto layout (#1374): Tidy, the pages not on the canvas yet, routes that need an example ----
  /** Arrange by flow (E05 FR-15): the screens in navigation order, no overlaps; one canvas step. */
  const tidy = (reset: boolean) => {
    const next = tidyCanvas(doc, routes, { reset });
    // Already tidy: nothing to undo.
    if (JSON.stringify(next) !== JSON.stringify(doc)) change(next);
    fitTo(next);
  };
  const missing = missingPages(doc, routes);
  const needsExample = routesNeedingExample(doc, routes);
  // New screens go after the others, on their top line.
  const addMissing = () => {
    const next = addRoutesGrouped(doc, missing, routes);
    change(next);
    fitTo(next);
  };
  const addExample = (_pattern: string, path: string) => {
    const next = addRoutesGrouped(doc, [path], routes);
    change(next);
    const added = next.screens.find((s) => !doc.screens.some((x) => x.id === s.id));
    if (added) {
      setSelected(added.id);
      if (size.w > 0 && size.h > 0) onCamera(fitCamera([added], size.w, size.h));
    }
  };
  const changed = new Set(changedRoutes?.length ? doc.screens.filter((s) => !s.branch && changedRoutes.includes(routePath(s.route))).map((s) => s.id) : []);

  // The first run's link scan: real URLs for routes with parameters become screens (free
  // frames), and links between screens become arrows. One change, so one Undo takes it back.
  const scanning = firstRun?.scan === "pending" && !!appUrl;
  const [scanPaths] = useState(() => [...new Set(doc.screens.map((s) => routePath(s.route)))]);
  const onScanned = (pages: PageLinks) => {
    if (!firstRun || firstRun.scan !== "pending") return;
    const cur = docRef.current;
    const examples = examplesFromLinks(cur, routes, pages);
    const withExamples = examples.length
      ? addRoutesGrouped(
          cur,
          examples.map((e) => e.path),
          routes,
        )
      : cur;
    const linked = flowsFromLinks(withExamples, pages);
    if (linked.doc !== cur) {
      change(linked.doc);
      if (examples.length) fitTo(linked.doc);
    }
    onFirstRun?.({ ...firstRun, scan: "done", arrows: linked.arrows, examples: linked.doc.screens.length - cur.screens.length });
  };
  // No app to ask: the scan is over before it starts.
  useEffect(() => {
    if (firstRun?.scan === "pending" && appUrl === null) onFirstRun?.({ ...firstRun, scan: "done" });
  }, [firstRun, appUrl, onFirstRun]);
  const undoFirstRun = () => {
    if (!firstRun) return;
    change(firstRun.before);
    setSel([]);
    setSelSection(null);
    setSettingsFor(null);
    onFirstRun?.(null);
    fitTo(firstRun.before);
  };

  return (
    // Focused, this is the canvas under the editor, not the canvas home view.
    <div
      className="ip-home"
      data-testid={hostId ? "canvas-under-editor" : "canvas-home"}
      data-arrive={(arrive && !arriveHeld) || undefined}
      data-hosted={hostId ? "" : undefined}
      data-full={fullBox ? "" : undefined}
    >
      {/* Focused, the editor's top bar is over this one: keep its height, none of its contents (no doubled names or ids). */}
      {hostId ? null : (
        <>
        <header className="ip-islands ip-canvas-bar" role="toolbar" aria-label="Canvas">
        <div className="v-isl v-tl ip-isl" role="group" aria-label="Project" data-testid="project-island">
          {/* The logo goes home, to the Inspa launcher (the projects home). */}
          <InspaHome />
          <nav className="ip-crumbs" aria-label="Where you are">
            {project && (
              <>
                <span className="ip-crumb ip-crumb--static ip-crumb-project" data-testid="project-name">
                  {project}
                </span>
                <span className="ip-crumb-sep" aria-hidden="true">
                  /
                </span>
              </>
            )}
            {/* #1378: with the Sessions view available, the session name opens it. */}
            {onSessions ? (
              <button
                type="button"
                className="ip-crumb ip-crumb--current"
                data-testid="canvas-crumb"
                aria-haspopup="dialog"
                title="All sessions and their status"
                onClick={onSessions}
              >
                {sessionName ?? "Canvas"}
                {sessionName && (
                  <span className="ip-crumb-badge" aria-hidden="true">
                    Draft
                  </span>
                )}
                <Icon name="chevron-down" />
              </button>
            ) : (
              <strong className="ip-crumb ip-crumb--static ip-crumb--current" data-testid="canvas-crumb">
                {sessionName ?? "Canvas"}
              </strong>
            )}
          </nav>
          {crumbExtra}
          {/* The canvas's pages, like Figma's: the screens, or the Design system (the Design system canvas docs page). */}
          <span className="ip-seg ip-seg--sm ip-canvas-pages" role="group" aria-label="Canvas page" data-testid="canvas-pages">
            <button type="button" aria-pressed={page === "screens"} data-testid="canvas-page-screens" onClick={() => showPage("screens")}>
              Screens
            </button>
            <button type="button" aria-pressed={page === "system"} data-testid="canvas-page-system" onClick={() => showPage("system")}>
              Design system
            </button>
          </span>
        </div>
        <div className="v-isl v-tr ip-isl" role="group" aria-label="People" data-testid="people-island">
          {people}
          {share}
          {
            <MakeItReal testId="canvas-make-it-real" changeCount={changeCount} disabled={!changeCount} onHandoff={onHandOff}>
              <button
                type="button"
                className="ip-handoff v-tb v-tb--primary"
                data-testid="canvas-handoff"
                disabled={!changeCount || !onHandOff}
                onClick={onHandOff}
                title="Review this session's changes and send them to dev"
              >
                Send to dev
                {changeCount ? (
                  <span className="ip-handoff-count n" aria-label={`${changeCount} ${changeCount === 1 ? "change" : "changes"}`}>
                    {changeCount}
                  </span>
                ) : null}
              </button>
            </MakeItReal>
          }
        </div>
        </header>
        {/* E03: the navigator island, bottom right: zoom out, the level, zoom in. */}
        <div className="v-isl v-br ip-isl ip-navigator" role="group" aria-label="Navigator">
          {/* Ink v8: the zoom is "− 55% ▾ +": a step either way, and the menu (steps, fit, 50 / 100 / 200%, the gestures). */}
          <span className="ip-zoom-control" data-testid="canvas-zoom-control" hidden={page === "system"}>
            <button
              type="button"
              className="ip-hbtn ip-zoom-step"
              data-testid="canvas-zoom-out"
              aria-label="Zoom out one step"
              title="Zoom out (−)"
              onClick={() => zoomStep(-1)}
            >
              −
            </button>
            <ShellMenu
              label="Canvas zoom"
              testId="canvas-zoom-menu"
              triggerClass="ip-zoom-trigger"
              align="end"
              value={
                <span ref={zoomLabel} className="ip-zoom-label" data-testid="canvas-zoom">
                  {zoomText(cam.zoom)}
                </span>
              }
            >
              <span className="ip-zoom-menu">
                <button type="button" className="ip-link-btn" aria-label="Zoom in" onClick={() => zoomStep(1)}>
                  Zoom in <kbd className="ip-kbd">+</kbd>
                </button>
                <button type="button" className="ip-link-btn" aria-label="Zoom out" onClick={() => zoomStep(-1)}>
                  Zoom out <kbd className="ip-kbd">−</kbd>
                </button>
                <button type="button" className="ip-link-btn" aria-label="Zoom to fit" onClick={zoomToFit}>
                  Zoom to fit <kbd className="ip-kbd">⇧1</kbd>
                </button>
                <button type="button" className="ip-link-btn" aria-label="Zoom to selection" disabled={!sel.length} onClick={zoomToSelection}>
                  Zoom to selection <kbd className="ip-kbd">⇧2</kbd>
                </button>
                {ZOOM_PRESETS.map((z) => (
                  <button key={z} type="button" className="ip-link-btn" aria-label={`Zoom to ${z * 100}%`} onClick={() => zoomTo(z)}>
                    {Math.round(z * 100)}%{z === 1 ? <kbd className="ip-kbd">0</kbd> : null}
                  </button>
                ))}
                <span className="ip-zoom-help" data-testid="canvas-zoom-help">
                  Mouse wheel: zoom at the pointer
                  <br />
                  Trackpad: pinch to zoom, two fingers to pan
                  <br />
                  Space + drag, or middle-drag: pan
                  <br />
                  Ctrl / ⌘ + = − 0 zoom the canvas, not the page
                </span>
              </span>
            </ShellMenu>
            <button
              type="button"
              className="ip-hbtn ip-zoom-step"
              data-testid="canvas-zoom-in"
              aria-label="Zoom in one step"
              title="Zoom in (+)"
              onClick={() => zoomStep(1)}
            >
              +
            </button>
          </span>
          <span className="v-div" aria-hidden="true" />
          <button type="button" className="v-ib" data-testid="canvas-fit-all" aria-label="Fit all" title="Fit all (⇧1)" hidden={page === "system"} onClick={zoomToFit}>
            <Icon name="zoom-fit" />
          </button>
          <button
            type="button"
            className={mapOpen ? "v-ib v-ib--on" : "v-ib"}
            data-testid="canvas-minimap-toggle"
            aria-label="Minimap (M)"
            aria-pressed={mapOpen}
            title="Minimap (M)"
            hidden={page === "system"}
            onClick={() => setMapOpen((o) => !o)}
          >
            <Icon name="minimap" />
          </button>
        </div>
        {canvasMenu && !hostId && (
          <CanvasMenu
            at={canvasMenu.at}
            onClose={() => setCanvasMenu(null)}
            items={[
              { label: "Add a note", keys: "N", run: () => addScratch(addScratchNote(doc.scratch ?? [], canvasMenu.canvas).items) },
              ...(canNewScreen ? [{ label: "Add a draft", keys: "", run: () => addScratch(addDraft(doc.scratch ?? [], canvasMenu.canvas).items) }] : []),
              { label: "Arrange by flow", keys: "", run: () => tidy(true), disabled: !doc.screens.length },
              { label: "Fit all", keys: "⇧1", run: zoomToFit, disabled: !doc.screens.length },
              { label: showAllConnectors ? "Hide extra connectors" : "Show all connectors", keys: "⇧C", run: () => setShowAllConnectors((o) => !o) },
            ]}
          />
        )}
        {mapOpen && page !== "system" && (
          <CanvasMinimap
            boxes={doc.screens.map((s) => ({ id: s.id, x: s.x, y: s.y - TITLE_BAR, w: s.w, h: s.h + TITLE_BAR }))}
            size={size}
            getCamera={shownCam}
            subscribe={subscribeCamera}
            moveTo={(c) => glideTo(c, 0, 0, false)}
            onInput={() => void stopFlight()}
            you={null}
          />
        )}
        </>
      )}
      {warning && (
        <div className="ip-canvas-warning" role="alert">
          {warning}
        </div>
      )}
      {firstRun && <FirstRunBar info={firstRun} onUndo={undoFirstRun} onDismiss={() => onFirstRun?.(null)} />}
      {scanning && (
        <LinkScan
          appUrl={appUrl}
          paths={scanPaths}
          follow={(pages) => examplesFromLinks(docRef.current, routes, pages).map((e) => e.path)}
          onDone={onScanned}
        />
      )}
      {linkFrom && (
        <div className="ip-canvas-linking" role="status" data-testid="canvas-linking">
          Click the screen that comes after <strong>{linkScreen ? screenTitle(linkScreen) : "this one"}</strong>. Esc cancels.
          <button type="button" className="ip-link-btn" onClick={() => setLinkFrom(null)}>
            Cancel
          </button>
        </div>
      )}
      <div className="ip-home-main" data-page={page}>
        {/* The session's outline (ui-revamp §10.6, #1365): its screens under their sections, then its flows. */}
        <CanvasOutline
          inactive={!!hostId}
          doc={doc}
          scratch={(doc.scratch ?? []).map((x) => ({ id: x.id, kind: x.kind, label: scratchLabel(x) }))}
          onFocusScratch={(id) => {
            const x = (doc.scratch ?? []).find((i) => i.id === id);
            if (x) onCamera(fitCamera([], size.w, size.h, 120, [{ x: x.x, y: x.y, w: x.w, h: x.h }]));
          }}
          onFocusComponent={(id) => {
            const c = componentsOf(doc).find((n) => n.id === id);
            if (c && size.w > 0 && size.h > 0) onCamera(fitCamera([], size.w, size.h, 120, [componentBox(c)]));
          }}
          {...(loadSystemComponents || loadSystemTokens
            ? {
                system: (
                  <SystemView
                    loadComponents={loadSystemComponents}
                    loadTokens={loadSystemTokens}
                    appUrl={appUrl ?? null}
                    thumbnails={!!library?.harness}
                    health={systemHealth}
                    {...(library ? { onOpenComponent: (c: CatalogComponent) => library.onOpen({ name: c.name, file: c.file }) } : {})}
                    componentActions={systemActions}
                    dragComponents={!!library}
                    {...(loadTokenRefs ? { loadRefs: loadTokenRefs } : {})}
                    loadAudit={system?.loadAudit ?? null}
                    fixSystem={system?.fix}
                    context={systemContext}
                    {...(shotUrl ? { shotUrl } : {})}
                  />
                ),
              }
            : {})}
          selected={sel}
          selectedSection={selSection}
          {...(options ? { options } : {})}
          changed={changed}
          {...(changedRoutes
            ? {
                filter: (
                  // #1378: the session filter. It dims the screens the session didn't change; nothing is hidden.
                  <label className="ip-outline-filter" data-testid="canvas-only-changed">
                    <input type="checkbox" checked={onlyChanged} onChange={(e) => setOnlyChanged(e.target.checked)} />
                    <span>Only screens this session changed</span>
                  </label>
                ),
                dimmed: (id: string) => {
                  const s = doc.screens.find((x) => x.id === id);
                  return !!s && dimmed(s);
                },
              }
            : {})}
          missing={missing}
          needsExample={needsExample}
          routeOptions={routeOptions}
          addRoute={addRoute}
          onAddRoute={setAddRoute}
          addViewport={addViewport}
          onAddViewport={setAddViewport}
          onAddScreen={addOne}
          onAddAll={addAll}
          canAddAll={canAddAll}
          {...(canNewScreen && onAsk ? { onNewScreen: askSession } : {})}
          onAddMissing={addMissing}
          onAddExample={addExample}
          onSelect={showScreen}
          onSelectSection={showSection}
          onOpen={onOpen}
          onRename={(id, label) => change(renameScreen(doc, id, label))}
          onSettings={(id) => {
            setSelected(id);
            setSettingsFor(id);
          }}
          onLink={(id) => {
            setSelected(id);
            setLinkFrom(id);
          }}
          onDuplicate={duplicate}
          onDelete={deleteScreen}
          onRenameSection={(id, name) => change(renameSection(doc, id, name))}
          onUngroup={ungroup}
          onDeleteSection={deleteSection}
          onMoveToSection={(ids, sec) => change(putInSection(doc, ids, sec))}
          view={outlineView}
          onView={setOutlineView}
          flows={
            <CanvasFlows
              doc={doc}
              selectedCount={sel.length}
              onNewFlow={newFlow}
              onRename={(id, name) => change(renameFlow(doc, id, name))}
              onPresent={present}
              onReport={openReport}
              onDelete={(id) => change(removeFlow(doc, id))}
              onAdd={(id, screenId) => change(addToFlow(doc, id, screenId))}
              onRemove={(id, screenId) => change(removeFromFlow(doc, id, screenId))}
              onMove={(id, screenId, dir) => change(moveInFlow(doc, id, screenId, dir))}
            />
          }
        />
        <div
          ref={host}
          className="ip-canvas-space"
          data-testid="canvas-space"
          data-focusing={focusing ? "" : undefined}
          tabIndex={0}
          aria-label="Canvas. Drag to select screens, Space + drag to pan, Ctrl or Command + scroll to zoom."
          data-sketching={sketch.tool ?? undefined}
          data-section-tool={sectionTool || undefined}
          onPointerDownCapture={sketch.onPointerDownCapture}
          onPointerDown={onBackgroundDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
          onWheel={onWheel}
          onContextMenu={(e) => {
            // Right-click on empty canvas opens the canvas menu; on a screen or a control the browser's own menu stays out of it.
            if (hostId || (e.target as HTMLElement).closest("[data-screen], button, input, textarea")) return;
            e.preventDefault();
            setCanvasMenu({ at: { x: e.clientX, y: e.clientY }, canvas: toCanvas(e.clientX, e.clientY) });
          }}
          // The canvas never scrolls (the camera moves it): a focused frame, or an element the app scrolls into view,
          // must not shift the whole layer and leave empty canvas under the app (the prototype's rule).
          onScroll={(e) => {
            const el = e.currentTarget;
            if (el.scrollTop || el.scrollLeft) {
              el.scrollTop = 0;
              el.scrollLeft = 0;
            }
          }}
          onKeyDown={onKeyDown}
          // #1377: a component dragged from + Component lands where it is dropped.
          onDragOver={(e) => {
            if (library && isComponentDrag(e)) e.preventDefault();
          }}
          onDrop={(e) => {
            const c = library ? readComponentDrag(e.dataTransfer) : null;
            const entry = c && library?.list.find((x) => x.name === c.name && x.file === c.file);
            if (!entry) return;
            e.preventDefault();
            addNode(entry, toCanvas(e.clientX, e.clientY));
          }}
        >
          {!doc.screens.length && <p className="ip-canvas-nothing">No screens yet. Add one with + Screen.</p>}
          {wantLive.length > 0 && <CanvasLoadingCard shown={booting} loaded={bootLoaded} total={wantLive.length} />}
          {/* Load perf: the canvas shows the app (kept screenshots) while frames still load under them: said in a corner. */}
          {!booting && warming && !hostId && wantLive.length > 0 && bootLoaded < wantLive.length && (
            <CanvasLoading loaded={bootLoaded} total={wantLive.length} quiet />
          )}
          {/* Focus for the selected screen, outside the zoomed layer: one readable size at any zoom (a title shrinks
            with the canvas below 25%), just above the screen's top-right corner so it never covers the app. Hidden
            while the camera moves (the layer then moves on its own), back in place when it settles.
            From here to the end of the layer, the layout is drawn as a move shows it (#15: only this re-renders mid-drag). */}
          <CanvasDragged doc={doc} resizing={resizing}>
            {({ shown, drag, dropOn }) => {
              /** The screens as they are drawn: a drag's offset applied. */
              const drawn = shown.screens;
              return (
                <>
                  {(() => {
                    const s = !hostId && sel.length === 1 ? drawn.find((x) => x.id === selected) : undefined;
                    if (!s) return null;
                    const right = cam.x + (s.x + s.w) * cam.zoom;
                    const top = cam.y + (s.y - TITLE_BAR) * cam.zoom;
                    return (
                      <button
                        type="button"
                        className="ip-focus-float"
                        data-testid="canvas-focus-float"
                        aria-label={`Focus ${screenTitle(s)}`}
                        title="Focus (double-click, or Enter)"
                        style={{ left: Math.round(right), top: Math.round(top) }}
                        onPointerDown={(e) => e.stopPropagation()}
                        onClick={() => onOpen(s)}
                      >
                        <Icon name="open" />
                        Focus
                      </button>
                    );
                  })()}
                  {doc.screens.length === 0 && !(doc.scratch?.length) && page !== "system" && (
                    <div className="ip-canvas-nothing" role="status" data-testid="canvas-empty">
                      <span className="t">No screens on the canvas</span>
                      <span>
                        {missing.length ? "Your app has pages that are not on the canvas yet. Add them, or start a draft." : "Start a draft, or ask for a new screen."}
                      </span>
                      <div className="a">
                        {missing.length > 0 && (
                          <button type="button" className="ip-btn" data-testid="canvas-empty-add" onClick={addMissing}>
                            Add {missing.length} {missing.length === 1 ? "page" : "pages"}
                          </button>
                        )}
                        <button type="button" className="ip-btn" data-testid="canvas-empty-draft" onClick={() => addScratch(addDraft(doc.scratch ?? [], besideContent(DRAFT_SIZE.w, DRAFT_SIZE.h)).items)}>
                          Start a draft
                        </button>
                      </div>
                    </div>
                  )}
                  <div
                    ref={layer}
                    className="ip-canvas-layer"
                    data-testid="canvas-layer"
                    data-focusing={focusing ? "" : undefined}
                    style={{ transform: `translate(${Math.round(cam.x)}px, ${Math.round(cam.y)}px) scale(${cam.zoom})` }}
                  >
                    {/* Sections (the Canvas grouping docs page): named boxes that hold screens, nodes and Scratch items. */}
                    <CanvasSections
                      doc={shown}
                      zoom={cam.zoom}
                      chrome={chrome}
                      selected={selSection}
                      renaming={renamingSection}
                      dropOn={dropOn}
                      onLabelDown={onSectionDown}
                      onStartRename={setRenamingSection}
                      onRename={(id, name) => change(renameSection(doc, id, name))}
                      onFit={(id) => change(fitSection(doc, id))}
                      onUngroup={ungroup}
                      onDelete={deleteSection}
                      onResizing={(id, box) => {
                        setSel([]);
                        setSelSection(id);
                        setResizing(box ? { id, box } : null);
                      }}
                      onResize={(id, box) => {
                        setResizing(null);
                        change(resizeSection(doc, id, box));
                      }}
                    />
                    <CanvasSectionDraft />
                    {/* The flow arrows and the screens (#145: ./CanvasScreens.tsx); their gestures, camera and drops stay here. */}
                    <CanvasScreens
                      doc={doc}
                      drag={drag}
                      zoom={cam.zoom}
                      chrome={chrome}
                      appUrl={appUrl}
                      mainUrl={mainUrl}
                      mainNote={mainNote}
                      onNeedMain={onNeedMain}
                      hostId={hostId}
                      hosting={hosting}
                      focusing={focusing}
                      lod={lod}
                      showAllConnectors={showAllConnectors}
                      reloadFrame={reloadFrame}
                      setDataState={(id, state) => applySettings(id, { dataState: state })}
                      started={started}
                      loadedFrames={loadedFrames}
                      settled={settled}
                      reloadKey={reloadKey}
                      shotUrl={shotUrl}
                      dataStates={dataStates}
                      appTheme={appTheme}
                      fullBox={fullBox}
                      sel={sel}
                      dimmed={dimmed}
                      working={working}
                      renaming={renaming}
                      linkFrom={linkFrom}
                      settingsFor={settingsFor}
                      screenChecks={screenChecks}
                      changed={changed}
                      beforeShots={beforeShots}
                      options={options}
                      screenExtra={screenExtra}
                      space={space}
                      hostBody={hostBody}
                      frameRef={frameRef}
                      frameSrcFor={frameSrcFor}
                      forgetFrameSrc={(key) => frameSrc.current.delete(key)}
                      frameLoaded={frameLoaded}
                      markShot={markShot}
                      finishLink={finishLink}
                      pickScreen={pickScreen}
                      setSelected={setSelected}
                      onTitleDown={onTitleDown}
                      onOpen={onOpen}
                      onRename={(id, name) => change(renameScreen(doc, id, name))}
                      setRenaming={setRenaming}
                      setLinkFrom={setLinkFrom}
                      setStates={setStates}
                      onPinState={startPin}
                      {...(onCritDeck ? { onCritDeck: critFromMenu } : {})}
                      toggleSettings={toggleSettings}
                      deleteScreen={deleteScreen}
                      setFocusing={setFocusing}
                      openEditor={openEditor}
                      focusAt={focusAt}
                    />
                    {/* Ink v8 (B9): a screen's options, as frames above it. */}
                    {optionFrames &&
                      drawn.map((s0) =>
                        optionFrames[s0.id]?.length ? (
                          <CanvasOptions
                            key={`opts-${s0.id}`}
                            screen={s0}
                            route={screenRoute(s0, dataStates)}
                            options={optionFrames[s0.id]!}
                            live
                            chrome={chrome}
                            focused={s0.id === hostId}
                            phone={optionsView === "phone" && s0.id === hostId}
                            onPick={(x, letter) => (x.id === hostId && onPickOption ? onPickOption(x, letter) : onOpen(x, { pick: letter }))}
                            {...(onDiscardOptions ? { onDiscard: onDiscardOptions } : {})}
                          />
                        ) : null,
                      )}
                    {/* #1375: each screen's states, in a row beside it. */}
                    <CanvasStates
                      screens={drawn}
                      appUrl={appUrl}
                      mainUrl={mainUrl}
                      dataStates={dataStates}
                      cam={cam}
                      size={size}
                      chrome={chrome}
                      reloadKey={reloadKey}
                      shotUrl={shotUrl}
                      ready={(id) => !booting || isLoaded(id)}
                      onOpen={openState}
                      onSetStates={(x, states) => setStates(x.id, states)}
                      onSelect={() => {
                        setSel([]);
                        setSelSection(null);
                      }}
                    />
                    {/* #234: each screen's pinned states, after its states in the row. */}
                    <CanvasPinned
                      screens={drawn}
                      appUrl={appUrl}
                      mainUrl={mainUrl}
                      cam={cam}
                      size={size}
                      chrome={chrome}
                      reloadKey={reloadKey}
                      shotUrl={shotUrl}
                      ready={(id) => !booting || isLoaded(id)}
                      onOpen={(x, pin) => onOpen(x, { route: pin.route })}
                      onRename={(x, pin) => setPinning({ kind: "rename", screen: x, pinId: pin.id, name: pin.name })}
                      onRemove={(x, pin) => change(removePinnedState(doc, x.id, pin.id))}
                      onSelect={() => {
                        setSel([]);
                        setSelSection(null);
                      }}
                    />
                    {/* #1369: hold \ over a changed screen for its before shot. */}
                    {beforeShots && <CanvasPeek screens={drawn} changed={changed} before={beforeShots} selected={selected} chrome={chrome} />}
                    {/* #1377: component nodes, and the outlines of the selected one's instances on the live screens. */}
                    {library && (
                      <CanvasComponentNodes
                        nodes={componentsOf(doc)}
                        sections={sectionsOf(doc)}
                        sectionDrag={drag?.section ? { section: drag.section, dx: drag.dx, dy: drag.dy } : null}
                        screens={drawn}
                        frames={() => frames.current}
                        library={library}
                        appUrl={appUrl}
                        cam={cam}
                        chrome={chrome}
                        reloadKey={reloadKey}
                        focus={nodeFocus}
                        onSelect={() => {
                          setSel([]);
                          setSelSection(null);
                        }}
                        onMove={(id, dx, dy) => change(moveComponent(doc, id, dx, dy))}
                        onRemove={(id) => change(removeComponent(doc, id))}
                        onRows={(id, rows, s) => change(setComponentRows(doc, id, rows, s))}
                        onResize={(id, s) => {
                          const next = resizeComponent(docRef.current, id, s);
                          if (next !== docRef.current) onChange(next);
                        }}
                      />
                    )}
                    {/* Ink v8: Scratch notes and drafts, never in the repo. */}
                    <CanvasScratch
                      items={shown.scratch ?? []}
                      zoom={cam.zoom}
                      onChange={(items) => change(withScratch(doc, items))}
                      onDrag={(id, dx, dy) => setDrag({ ids: [], scratch: [id], dx, dy })}
                      onDragEnd={() => setDrag(null)}
                      onDrop={(id, dx, dy) => {
                        setDrag(null);
                        change(moveItems(doc, { scratch: [id] }, dx, dy));
                      }}
                      {...(onBuild && canNewScreen
                        ? {
                            onBuild: (d: ScratchItem) => {
                              // Ink v8: a ghost of the draft lifts and drops away as it goes to the agent to become code.
                              void ghost(document.querySelector(`[data-scratch="${d.id}"]`));
                              onBuild(draftPrompt(d), d.name?.trim() || undefined);
                              change(withScratch(doc, removeItem(doc.scratch ?? [], d.id)));
                            },
                          }
                        : {})}
                    />
                    {/* #236: blank drafts, library components arranged freely, then Make code. Inside the zoomed layer, but drawn
                      from `doc`: a canvas move never carries them, so they don't need `shown`/`drag`/`dropOn`. */}
                    <CanvasBlankDrafts
                      drafts={blankDraftsOf(doc)}
                      zoom={cam.zoom}
                      appUrl={appUrl}
                      resolve={(c) => {
                        const e = library?.harness ? library.list.find((x) => x.name === c.name && x.file === c.file) : undefined;
                        return e ? { component: e.name, import: e.file, props: initialProps(e) } : null;
                      }}
                      onChange={(drafts) => change(withBlankDrafts(doc, drafts))}
                      codegen={draftCodegen ?? fakeCodegen}
                    />
                    {/* Component proposals: a sheet of each one's variants, in Scratch (never in the repo until Promote). */}
                    {proposals && (
                      <CanvasProposals
                        items={shown.scratch ?? []}
                        proposals={proposals}
                        appUrl={appUrl ?? null}
                        zoom={cam.zoom}
                        selected={selProposal}
                        reloadKey={reloadKey}
                        onSelect={(name) => {
                          setSel([]);
                          setSelSection(null);
                          setSelProposal(name);
                        }}
                        onDrag={(id, dx, dy) => setDrag({ ids: [], scratch: [id], dx, dy })}
                        onDragEnd={() => setDrag(null)}
                        onDrop={(id, dx, dy) => {
                          setDrag(null);
                          change(moveItems(doc, { scratch: [id] }, dx, dy));
                        }}
                      />
                    )}
                    {sketch.layer(shown.scratch ?? [])}
                    <CanvasMarquee zoom={cam.zoom} />
                  </div>
                </>
              );
            }}
          </CanvasDragged>
          {sketch.bar}
        </div>
        {systemSeen && !hostId && (
          <SystemCanvas
            appUrl={appUrl}
            library={library}
            api={system ?? {}}
            routes={routes}
            reloadKey={reloadKey}
            selected={sysTarget}
            onSelect={setSysTarget}
            {...(system?.onAsk ? { onAsk: askSystem } : {})}
            run={sysRun}
            appTheme={appTheme}
            hidden={page !== "system"}
            {...(shotUrl ? { shotUrl } : {})}
            routeShot={(route) => {
              // The picture the Screens page keeps of this route (same size, theme and version: a cache hit once taken).
              const s = doc.screens.find((x) => routePath(x.route) === routePath(route) || x.route === route);
              if (!s || !shotUrl || !appUrl || s.branch === "main") return null;
              return shotUrl({
                route: screenRoute(s, dataStates),
                w: s.w,
                h: s.h,
                theme: shotTheme(s.theme, appTheme),
                branch: null,
                v: `${SHOT_BOOT}-${reloadKey}`,
              });
            }}
            onShowRoute={(route) => {
              const s = doc.screens.find((x) => routePath(x.route) === routePath(route) || x.route === route);
              showPage("screens");
              if (s) {
                setSelected(s.id);
                if (size.w > 0 && size.h > 0) onCamera(fitCamera([s], size.w, size.h));
              }
            }}
          />
        )}
        {/* Focused, the editor's right panel is the one shown (and the only one with its ids). */}
        {!hostId && (
          <CanvasPanel
            doc={doc}
            screen={sel.length === 1 ? (doc.screens.find((x) => x.id === sel[0]) ?? null) : null}
            sessionName={sessionName}
            steps={steps}
            changedRoutes={changedRoutes}
            themes={themes}
            dataStates={dataStates?.values ?? []}
            loadNotes={loadNotes}
            onSettings={applySettings}
            onFocus={(s) => onOpen(s)}
            onSelect={(id) => {
              setSelected(id);
              const s = doc.screens.find((x) => x.id === id);
              if (s && size.w > 0 && size.h > 0) flyTo(fitCamera([s], size.w, size.h), 420);
            }}
            onHandOff={onHandOff}
            {...(onChangeAct ? { onAct: onChangeAct } : {})}
            cur={changeCount}
            {...(projectApi && !sel.length && !selSection
              ? {
                  empty: (
                    <DesignEmptyProject
                      api={projectApi}
                      check={canvasFindings}
                      allClear={canvasAllClear(checkedScreens.length)}
                      {...(systemHealth?.onOpen ? { onReview: systemHealth.onOpen } : {})}
                    />
                  ),
                }
              : {})}
            selectedView={(() => {
              const p = selProposal && proposalActions ? proposals?.find((x) => x.name === selProposal) : undefined;
              if (!p || !proposalActions) return undefined;
              // The selection follows a rename, and ends with a Promote or Discard.
              const actions: ProposalActions = {
                ...proposalActions,
                rename: async (n, to) => {
                  await proposalActions.rename(n, to);
                  setSelProposal(to);
                },
                discard: async (n) => {
                  await proposalActions.discard(n);
                  setSelProposal(null);
                },
                promote: async (n, also) => {
                  await proposalActions.promote(n, also);
                  setSelProposal(null);
                },
              };
              return <ProposalPanel proposal={p} actions={actions} onClose={() => setSelProposal(null)} />;
            })()}
          />
        )}
      </div>
      {/* The dock (Ink v8): the canvas tools and the resting bar (#1358) in one bar at the bottom centre, then the wheel
          (#1360). Inspa's own surfaces, over the canvas. */}
      {!presenting && (
        <div className="ip-dock ip-dock--home" data-testid="canvas-dock" data-page={page} inert={!!hostId || undefined}>
          <div className="ip-dockbar">
            {/* Ink v8 (the canvas prototype): the same seven tools as in focus. Everything you add lives under Insert. */}
            <div className="ip-tools ip-tools--home" role="toolbar" aria-label="Tools" data-testid="canvas-tools">
              <button
                type="button"
                className="ip-toggle ip-tool-btn"
                aria-pressed="true"
                title="Select: click a screen, or an element in it to focus that screen with the element selected (V)"
              >
                <Icon name="select" />
                <span className="ip-sr-only">Select</span>
              </button>
              <button
                type="button"
                className="ip-toggle ip-tool-btn"
                data-testid="scratch-add-draft"
                title="Frame: a new screen to block out, then Build into a real route (F)"
                onClick={() => addScratch(addDraft(doc.scratch ?? [], besideContent(DRAFT_SIZE.w, DRAFT_SIZE.h)).items)}
              >
                <Icon name="section" />
                <span className="ip-sr-only">+ Draft</span>
              </button>
              <button
                type="button"
                className="ip-toggle ip-tool-btn"
                data-testid="scratch-add-note"
                title="Sticky note for the team (N)"
                onClick={() => addScratch(addScratchNote(doc.scratch ?? [], besideContent(NOTE_SIZE.w, NOTE_SIZE.h)).items)}
              >
                <Icon name="sticky" />
                <span className="ip-sr-only">+ Note</span>
              </button>
              <button
                type="button"
                className="ip-toggle ip-tool-btn"
                data-testid="canvas-sketch"
                aria-pressed={sketch.active}
                title="Pen: draw on empty canvas and a sketch starts there, in Scratch until you Build it (P; then 1–4: pen, box, arrow, note)"
                onClick={sketch.toggle}
              >
                <Icon name="draw" />
                <span className="ip-sr-only">Sketch</span>
              </button>
              <ShellMenu
                label="Insert"
                testId="canvas-insert"
                triggerClass="ip-toggle ip-tool-btn"
                title="Insert: a screen from a page, every page, a new screen, a component or an image"
                value={<Icon name="plus" />}
                plain
              >
                <div className="ip-insert-pop" data-testid="canvas-insert-pop">
                  <p className="ip-menu-label">A screen from a page</p>
                  <span className="ip-canvas-add" role="group" aria-label="Add a screen">
                    {/* Kit Select (#1051): themed listbox; same values and behaviour as the native selects it replaced. */}
                    <Select<string>
                      aria-label="Page to add"
                      value={addRoute}
                      onValueChange={setAddRoute}
                      options={routeOptions.map((r) => ({ value: r, label: r }))}
                    />
                    <Select<ScreenSizeId> aria-label="Viewport for the new screen" value={addViewport} onValueChange={setAddViewport} options={SIZE_OPTIONS} />
                    <button type="button" className="ip-toggle" data-menu-close="" onClick={addOne} title="Add the page to the canvas at this viewport">
                      + Screen
                    </button>
                  </span>
                  <div className="ip-menu-sep" />
                  <button
                    type="button"
                    className="ip-live-pop-item"
                    data-menu-close=""
                    onClick={addAll}
                    disabled={!canAddAll}
                    title="Add every page the app has"
                  >
                    <Icon name="frame" />
                    <span>Add all pages</span>
                  </button>
                  {canNewScreen && onAsk && (
                    // #1358: the omnibar on the session replaces the form this button opened (ui-revamp §11.4).
                    <button
                      type="button"
                      className="ip-live-pop-item"
                      data-menu-close=""
                      aria-haspopup="dialog"
                      title="Describe a page that doesn't exist yet in the omnibar; your agent builds it from the app's components"
                      onClick={askSession}
                    >
                      <Icon name="new-screen" />
                      <span>+ New screen</span>
                    </button>
                  )}
                  <button
                    type="button"
                    className="ip-live-pop-item"
                    data-menu-close=""
                    data-testid="canvas-add-blank-draft"
                    title="An empty draft: drag components into it, arrange them, then Make code"
                    onClick={addBlank}
                  >
                    <Icon name="frame" />
                    <span>+ Blank draft</span>
                  </button>
                  {onUploadImage && (
                    <button
                      type="button"
                      className="ip-live-pop-item"
                      data-menu-close=""
                      data-testid="scratch-add-image"
                      title="A reference picture beside the screens (or paste one)"
                      onClick={() => imageInput.current?.click()}
                    >
                      <Icon name="image" />
                      <span>+ Image</span>
                    </button>
                  )}
                  <button
                    type="button"
                    className="ip-live-pop-item"
                    data-menu-close=""
                    data-testid="canvas-tidy"
                    disabled={!doc.screens.length}
                    onClick={(e) => tidy(e.shiftKey)}
                    title="Arrange the screens left to right in the order a person goes through them, one column per step, 80 px apart. One Undo puts them back."
                  >
                    <Icon name="grid" />
                    <span>Arrange by flow</span>
                  </button>
                </div>
              </ShellMenu>
              {/* #1377: components on the canvas. */}
              {library && (
                <ComponentPicker
                  library={library}
                  has={(c) => componentsOf(doc).some((n) => n.name === c.name && n.file === c.file)}
                  onAdd={(c) => addNode(c)}
                />
              )}
              {selIds.length > 1 && (
                <span className="ip-seg ip-canvas-arrange" role="group" aria-label="Arrange selected screens" data-testid="canvas-arrange">
                  <span className="ip-canvas-count">{selIds.length} selected</span>
                  <button type="button" className="ip-toggle" onClick={() => align("left")}>
                    Align left
                  </button>
                  <button type="button" className="ip-toggle" onClick={() => align("top")}>
                    Align top
                  </button>
                  <button type="button" className="ip-toggle" onClick={() => distribute("horizontal")} title="Even horizontal spacing">
                    Distribute horizontally
                  </button>
                  <button type="button" className="ip-toggle" onClick={() => distribute("vertical")} title="Even vertical spacing">
                    Distribute vertically
                  </button>
                </span>
              )}
            </div>
            {onUploadImage && (
              <input
                ref={imageInput}
                type="file"
                accept="image/png,image/jpeg,image/webp,image/gif"
                hidden
                data-testid="scratch-image-input"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  e.target.value = "";
                  if (f) void addImageFile(f);
                }}
              />
            )}
            <span className="ip-undo-redo" role="group" aria-label="History">
              <button type="button" className="ip-icon-btn" onClick={undoLast} disabled={!undo.length} title="Undo the last canvas change (Ctrl/⌘+Z)">
                <Icon name="undo" />
                <span className="ip-sr-only">Undo</span>
              </button>
            </span>
            {restingBar && <span className="ip-toolbar-sep" aria-hidden="true" />}
            {restingBar?.({
              chips: systemChips ?? omniChips,
              open: () => setPalette(true),
              ...(systemChips && sysTarget && system?.onAsk
                ? { ask: (ask: OmnibarAsk) => askSystem(sysTarget, ask.text) }
                : onAsk
                  ? { ask: (ask: OmnibarAsk) => onAsk(ask, ask.level === "screen" ? (chipScreen ?? null) : null) }
                  : {}),
              blocked: (level, options) => (askBlocked ? askBlocked(level, options) : onAsk ? null : "Open a screen to ask for a change"),
              ...(onCreateTicket ? { ticket: (ticket: OmnibarTicket) => onCreateTicket(ticket, ticket.level === "screen" ? (chipScreen ?? null) : null) } : {}),
            })}
          </div>
        </div>
      )}
      {verbsLayer}
      {palette && !presenting && (
        <CommandPalette
          commands={moreCommands?.length ? [...paletteCommands, ...moreCommands] : paletteCommands}
          mac={isMac()}
          onClose={() => setPalette(false)}
          chips={omniChips}
          {...(issues ? { issues } : {})}
          {...(onAsk ? { onAsk: (ask: OmnibarAsk) => onAsk(ask, ask.level === "screen" ? (chipScreen ?? null) : null) } : {})}
          askBlocked={(level, options) => (askBlocked ? askBlocked(level, options) : onAsk ? null : "Open a screen to ask for a change")}
          {...(onCreateTicket
            ? { onCreateTicket: (ticket: OmnibarTicket) => onCreateTicket(ticket, ticket.level === "screen" ? (chipScreen ?? null) : null) }
            : {})}
        />
      )}
      {pinning && (
        <PinStateDialog
          request={pinning}
          onPin={(x, pin) => {
            const r = pinState(docRef.current, x.id, pin);
            if (r) change(r.doc);
          }}
          onRename={(x, pinId, name) => change(renamePinnedState(docRef.current, x.id, pinId, name))}
          onClose={() => setPinning(null)}
        />
      )}
      {/* #1379: a flow's report. */}
      {reportFor && flowsOf(doc).some((f) => f.id === reportFor) && (
        <FlowReportSheet
          doc={doc}
          flow={flowsOf(doc).find((f) => f.id === reportFor)!}
          appUrl={appUrl}
          dataStates={dataStates}
          shotUrl={shotUrl}
          reloadKey={reloadKey}
          {...(changedRoutes ? { changedRoutes } : {})}
          {...(sinceHandoff ? { sinceHandoff } : {})}
          checks={checks}
          onOpenCell={(s, state, decl) => (state ? onOpen(s, { route: stateRoute(s, state, dataStates ?? decl) }) : onOpen(s))}
          onClose={() => setReportFor(null)}
        />
      )}
      {screenChecks.probe}
      {presenting && (
        <Present
          name={presentFlow?.name ?? "Flow"}
          screens={presentFlow ? flowScreens(doc, presentFlow) : []}
          appUrl={appUrl}
          mainUrl={mainUrl ?? null}
          dataStates={dataStates}
          notes={presentNotes}
          onExit={() => {
            setPresenting(null);
            requestAnimationFrame(() => host.current?.focus());
          }}
        />
      )}
      {settingsScreen && (
        <CanvasScreenSettings
          screen={settingsScreen}
          themes={themes}
          dataStates={dataStates}
          onChange={(patch) => applySettings(settingsScreen.id, patch)}
          onDuplicate={() => duplicate(settingsScreen.id)}
          onClose={() => setSettingsFor(null)}
        />
      )}
    </div>
  );
}

function isTyping(t: EventTarget | null): boolean {
  const el = t as HTMLElement | null;
  return !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable);
}

/**
 * A button, link or menu item inside the canvas (a screen's ⋯ › Crit deck, the Focus float) has the key: Enter
 * activates it, it does not also open the selected screen (which would cancel the button's own click).
 */
function isControl(t: EventTarget | null, canvas: EventTarget | null): boolean {
  const el = t instanceof Element ? t : null;
  if (!el || el === canvas) return false;
  return !!el.closest("button, a[href], summary, [role=button], [role=menuitem], [role=option], [role=checkbox], [role=tab]");
}

/** A modal sheet other than the command palette is open (E12 SF-1: one at a time, Esc closes the top one). */
function otherModalOpen(): boolean {
  return Array.from(document.querySelectorAll('[aria-modal="true"]')).some((el) => el.getAttribute("data-testid") !== "command-palette");
}
