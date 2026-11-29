import { useEffect, useRef, type DragEvent as ReactDragEvent, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import type { HostedFrame } from "../Canvas.js";
import { viewportPreset } from "../viewport.js";
import type { CheckItem } from "../designCheckModel.js";
import type { BoardState } from "../App.js";
import type { InspaApi } from "../api.js";
import { Board, BoardPending, type BoardProps } from "../Board.js";
import { DrawLayer } from "../DrawLayer.js";
import { CompareBar, type CompareMainView, type CompareStatus, MainFrame } from "../CompareMain.js";
import { ContrastMatrix, type ContrastMatrixProps } from "../ContrastMatrixSheet.js";
import type { CatalogComponent, ComponentView } from "../components.js";
import { ExportImage, type ExportTarget } from "../ExportImage.js";
import { Eyedropper, type EyedropperProps } from "../Eyedropper.js";
import { LayerBreadcrumbs } from "../LayersPanel.js";
import { MockBar, MockLayer, type useMockOverlay } from "../MockOverlay.js";
import { PageAudit, type PageAuditProps } from "../PageAudit.js";
import { DesignCheckList, useDesignCheck } from "../DesignCheck.js";
import { chipText } from "../designCheckModel.js";
import { PendingChanges, type PendingChangesProps } from "../PendingChanges.js";
import { PlanEditor, type PlanEditorProps } from "../PlanEditor.js";
import type { DataStates, LayerNode, Selection, StressMode, UiToOverlayMessage } from "../protocol.js";
import { ReplaceImage } from "../ReplaceImage.js";
import { ReplaceText } from "../ReplaceText.js";
import { RequestStateBar, type RequestStatus } from "../RequestStates.js";
import { StressTest } from "../StressTest.js";
import { SwapPicker, type SwapPickerProps } from "../SwapPicker.js";
import type { InsertSpec } from "../library.js";
import type { Token } from "../tokens.js";
import type { useDrawing } from "../useDrawing.js";
import { MAX_OPTIONS, type VariantsClient } from "../variantsApi.js";
import { frameLayout, type Breakpoint, type ViewportId } from "../viewport.js";
import { Icon } from "../Icon.js";
import { useDockOpen } from "../dockOpen.js";
import { dataStateLabel } from "../Inspector.js";
import { AppFrame, BreakpointsCanvas, CanvasToolbar } from "../Workspace.js";
import { DockFocusChip } from "./DockFocusChip.js";
import { InSlot, Menu } from "./Menu.js";
import { LandWash, type Land } from "./LandWash.js";
import { useView } from "../stores/viewStore.js";

/** Canvas modes: Select (click selects), Design (handles, #190), Interact (the app's own clicks). */
export type CanvasMode = "edit" | "design" | "off";

/** A popover's edit that landed as a step (swap, replace image/text, selection colours). */
export interface LandedEdit {
  message: string;
  files: string[];
  diffs?: unknown;
}

export interface CanvasAreaProps {
  /** Ink v8 focus: leave the screen for the whole canvas (the frame header's Exit focus, as Esc). */
  onExitFocus?: () => void;
  /** Ink Dock: the focused screen's name on the dock's focus chip (its label); omitted = its route. */
  focusLabel?: string | undefined;
  /** Full screen in focus (focusFull.ts): the frame fills the space between the editing tools. Omitted = no toggle. */
  full?: boolean;
  onFull?: (on: boolean) => void;
  /** The session's last landing, undo or redo (useLand): the frame's kit wash, .k-landed or .k-undone (#289). */
  land?: Land;
  /**
   * Ink v8 focus: fit a device preset's width to the canvas (at most 100%) while the view store's `zoomAuto` is on,
   * that is until the zoom is picked by hand. CanvasArea reads `zoomAuto` itself. Omitted = never fit.
   */
  autoFit?: (zoom: number) => void;
  api: InspaApi;
  /** The dock (Ink v8): the composer, docked beside the tools at the bottom of the canvas, whatever view is showing. */
  composer?: ReactNode;
  /** The session's Undo and Redo, at the end of the dock's tools. */
  undoRedo?: ReactNode;
  /** The agent's activity pane (Ink v8), under the dock. */
  activity?: ReactNode;
  /** More strips above the dock's bar (Ink v8: Keep / Discard while the agent's changes wait for the designer). */
  strips?: ReactNode;
  variantsClient: VariantsClient;
  appUrl: string | null | undefined;
  appOrigin: string | null;
  route: string | null;
  routeField: () => { route?: string };
  send: (msg: UiToOverlayMessage) => void;
  broadcast: (msg: UiToOverlayMessage) => void;
  /** An edit is running. */
  busy: boolean;

  /** The options board (#10) over the canvas, which stays mounted behind it. */
  board: BoardState;
  boardShown: boolean;
  originalUrl: string | null;
  onPlanCancel: PlanEditorProps["onCancel"];
  onPlanCreate: PlanEditorProps["onCreate"];
  onPicked: NonNullable<BoardProps["onContinue"]>;

  /** Canvas toolbar: mode buttons and tools. */
  mode: CanvasMode;
  onMode: (m: CanvasMode) => void;
  notesApi: boolean;
  noteTool: boolean;
  noteToolOn: boolean;
  onNoteTool: () => void;
  eyedropper: boolean;
  onEyedropper: () => void;
  /** Ink v8 tools that act on the overview: a new frame, a sticky note; and Insert opens the kit. */
  onFrameTool?: () => void;
  onStickyTool?: () => void;
  onInsertTool?: () => void;
  /** Draw on the page (#734): marks over the single canvas, sent with the next prompt. */
  draw: ReturnType<typeof useDrawing>;
  canDraw: boolean;
  focusOrder: boolean;
  onFocusOrder: (on: boolean) => void;
  auditOpen: boolean;
  onAudit: (on: boolean) => void;
  stressOpen: boolean;
  stressModes: StressMode[];
  onStress: (open: boolean) => void;
  onStressModes: (modes: StressMode[]) => void;
  viewport: ViewportId;
  onViewport: (v: ViewportId) => void;
  zoom: number;
  onZoom: (z: number) => void;
  bpOn: boolean;
  onBpOn: (on: boolean) => void;
  grid: boolean;
  onGrid: (on: boolean) => void;
  compareOn: boolean;
  compareBlocked: string | undefined;
  onCompare: (on: boolean) => void;
  mockOverlay: ReturnType<typeof useMockOverlay>;
  themes: string[];
  theme: string | null;
  onTheme: (t: string | null) => void;

  /** Tickets (#1359): the chips of the tickets filed from this screen, drawn in the frame header. */
  frameTickets?: ReactNode;
  /** Tickets (#1359): the design check's open items for this screen changed (null = not known), for a ticket's findings. */
  onCheckItems?: (items: CheckItem[] | null) => void;
  /** The wheel's Check slice (#1360): bump to open the design check popover. */
  checkOpenRequest?: number;

  /** Popovers anchored under the toolbar. */
  selection: Selection | null;
  /** The Eyedropper's target line: the selection's label (`+N more` with a multi-selection). */
  eyedropperTarget: string | null;
  loadTokens: () => Promise<{ tokens: Token[] }>;
  onEyedropperPick: EyedropperProps["onUse"];
  onCloseEyedropper: () => void;
  onShowInspector: () => void;
  onAuditFix: NonNullable<PageAuditProps["onFix"]>;
  swapOpen: boolean;
  swapTarget: SwapPickerProps["target"] | null;
  catalog: readonly CatalogComponent[] | null;
  onCloseSwap: () => void;
  /** After a swap: select the swapped element once hot reload renders it. */
  onSwapped: (src: string, tag: string) => void;
  exportOpen: ExportTarget | null;
  onCloseExport: () => void;
  iframeRef: RefObject<HTMLIFrameElement | null>;
  /** Ink v8 focus on the canvas: the frame is the focused screen's own, on the canvas; the layers go in its box. */
  host?: HostedFrame;
  /**
   * Focus on the canvas, the screen's frame not handed over yet (the first moment of the flight in): the centre stays
   * empty and see-through, the canvas's live frame showing under it. No frame of its own (a second load of the app)
   * and no "Connecting…" sheet over the screen.
   */
  awaitingHost?: boolean;
  /** Ink v8 (B9): an option picked from its frame on the canvas, for the board to pick. */
  pickLetter?: string;
  /** Peek before (#1369): the before shot over the app frame while B is held (`PeekLayer`), else null. */
  peekLayer?: ReactNode;
  /** The element bar (in-place editing): quick options next to the selection, over the app frame (`ElementBar`). */
  elementBar?: ReactNode;
  imageOpen: boolean;
  imageTarget: { src: string; tag: string } | null;
  onCloseImage: () => void;
  /** Icon picker (#473): the open picker sheet, or null. */
  iconPicker: ReactNode;
  contrastOpen: boolean;
  onCloseContrast: () => void;
  onWhereUsed: NonNullable<ContrastMatrixProps["onWhereUsed"]>;
  tokenUsage: ContrastMatrixProps["usage"];
  replaceOpen: boolean;
  onCloseReplace: () => void;
  /** Show a popover's edit like any other edit; `at` re-anchors the result on that element. */
  onLanded: (res: LandedEdit, at?: string) => void;

  /** Strips under the toolbar. */
  compareMain: CompareStatus;
  compareView: CompareMainView;
  onCompareView: (v: CompareMainView) => void;
  compareOpacity: number;
  onCompareOpacity: (n: number) => void;
  compareDiff: boolean;
  onCompareDiff: (on: boolean) => void;
  inserting: InsertSpec | null;
  onCancelInsert: () => void;
  componentView: ComponentView | null;
  /** The frame header (ui-revamp §10.2, §10.7): the forced data state and the Live / Options switch. */
  dataStates: DataStates | null;
  dataState: string | null;
  onDataState: (v: string | null) => void;
  /** Off-system values this session's landed changes added (§10.5); null before the first checked change. */
  designCheck: { off: number } | null;
  hasBoard: boolean;
  boardCount: number;
  onToggleBoard: () => void;
  onLeaveComponentView: () => void;
  requests: RequestStatus;
  onStopRequests: () => void;
  layerTree: { nodes: LayerNode[]; truncated: boolean } | null;
  selectedNode: string | null;
  onSelectNode: (id: string) => void;
  /** The dropped-asset sheet (#296). */
  assetSheet: ReactNode;

  /** The frames. */
  fileDrag: boolean;
  onCanvasDrop: (ev: ReactDragEvent<HTMLElement>) => void;
  canvasUrl: string | null | undefined;
  frameUrl: string | null | undefined;
  breakpoints: Breakpoint[];
  onBreakpointWidth: (i: number, width: number) => void;
  setFrame: (i: number, el: HTMLIFrameElement | null) => void;
  activeFrame: number;
  sessionWindow: () => Window | null;

  /** Under the canvas. */
  pendingDesign: PendingChangesProps["groups"];
  onApplyDesign: () => void;
  onDiscardDesign: () => void;
  structureNote: string | null;
  onDismissStructureNote: () => void;
  moveNote: { message: string; prompt?: string } | null;
  onMoveToPrompt: () => void;
  onDismissMoveNote: () => void;
}

/**
 * Between the panels (#895): the options board, and the canvas with its toolbar, popovers, strips
 * and frames. A new canvas toolbar button, popover or strip goes here, not in App.
 */
export function CanvasArea(p: CanvasAreaProps) {
  const { api, appUrl, appOrigin, board, busy, selection, compareMain, compareView, viewport, zoom, mockOverlay, theme, themes } = p;
  const sideBySide = compareMain.kind === "ready" && compareView === "side";
  // The design check (#1376): the chip counts this screen's off-system values, the same items its
  // popover lists and, while it is open, the page shows as outlines with tags.
  const check = useDesignCheck({
    enabled: !!appUrl,
    appOrigin,
    send: p.send,
    loadTokens: p.loadTokens,
    api,
    auditElsewhere: p.auditOpen || p.contrastOpen,
    busy,
    onFix: p.onAuditFix,
    onLanded: p.onLanded,
    route: p.routeField,
  });
  const checkCount = check.view?.open.length ?? 0;
  // Tickets (#1359): the app shell reads the open items for a ticket's "design check findings".
  const { onCheckItems, checkOpenRequest } = p;
  const openItems = check.view?.open ?? null;
  useEffect(() => onCheckItems?.(openItems), [onCheckItems, openItems]);
  // The wheel's Check slice (#1360) opens the popover the chip opens.
  const setCheckOpen = check.setOpen;
  useEffect(() => {
    if (checkOpenRequest) setCheckOpen(true);
  }, [checkOpenRequest, setCheckOpen]);

  // Ink v8 (the canvas prototype): one row of tools, the same in focus and on the overview: Select, Frame, Note,
  // Pen, Insert, Interact, Comment. Design handles, the eyedropper and locks stay on their keys (D, I, L).
  const tool = (
    key: string,
    icon: Parameters<typeof Icon>[0]["name"],
    label: string,
    title: string,
    pressed: boolean,
    onClick: (() => void) | undefined,
    testId: string,
    disabled = false,
  ) =>
    onClick ? (
      <button type="button" className="ip-toggle" data-testid={testId} aria-pressed={pressed} title={title} onClick={onClick} disabled={disabled} key={key}>
        <Icon name={icon} />
        <span className="ip-sr-only">{label}</span>
      </button>
    ) : null;
  const modeButtons = (
    <>
      {tool(
        "select",
        "select",
        "Select",
        "Select: click an element to change it (V)",
        p.mode === "edit" && !p.draw.on && !p.noteTool && !p.eyedropper,
        () => p.onMode("edit"),
        "tool-select",
        !appUrl,
      )}
      {tool("frame", "section", "Frame", "Frame: draw a new screen on the canvas, then Build it (F)", false, p.onFrameTool, "tool-frame")}
      {tool("sticky", "sticky", "Sticky note", "Sticky note for the team", false, p.onStickyTool, "tool-sticky")}
      {tool(
        "pen",
        "draw",
        "Draw",
        "Pen: sketch boxes, arrows and notes over the page; they go with your next prompt (P)",
        p.draw.on,
        p.draw.toggle,
        "draw-tool",
        !p.canDraw,
      )}
      {tool("insert", "plus", "Insert a component", "Insert a component from your kit, written as code", false, p.onInsertTool, "tool-insert")}
      {tool(
        "interact",
        "play",
        "Interact",
        "Interact: use your app normally (Alt/Option-click still selects)",
        p.mode === "off",
        () => p.onMode("off"),
        "tool-interact",
        !appUrl,
      )}
      {p.notesApi && tool("comment", "comment", "Comment", "Comment: pin a note to an element (N)", p.noteTool, p.onNoteTool, "note-tool", !p.noteToolOn)}
      {p.eyedropper && (
        <span className="ip-sr-only" data-testid="eyedropper-tool" aria-pressed="true">
          Eyedropper on
        </span>
      )}
    </>
  );

  // Live / Options (ui-revamp §10.7): options are a view of the screen, switched from its frame header.
  const viewSwitch = p.hasBoard ? (
    <span className="ip-seg ip-viewswitch" role="group" aria-label="View of this screen">
      <button
        type="button"
        className="ip-toggle"
        aria-pressed={!p.boardShown}
        onClick={p.boardShown ? p.onToggleBoard : undefined}
        {...(p.boardShown ? { "data-testid": "board-toggle" } : {})}
      >
        Live
      </button>
      <button
        type="button"
        className="ip-toggle"
        aria-pressed={p.boardShown}
        onClick={p.boardShown ? undefined : p.onToggleBoard}
        {...(p.boardShown ? {} : { "data-testid": "board-toggle" })}
      >
        Options ({p.boardCount})
      </button>
    </span>
  ) : null;

  // Ink v8 focus: the screen fitted to the canvas with the prototype's 48px margin, as the canvas left it.
  const scrollRef = useRef<HTMLDivElement>(null);
  // Ink v8: the dock fills when you write in its composer (dockOpen.ts).
  const dockRef = useRef<HTMLDivElement>(null);
  useDockOpen(dockRef);
  const zoomAuto = useView((s) => s.zoomAuto);
  const autoFit = zoomAuto ? p.autoFit : undefined;
  const presetWidth = viewportPreset(viewport)?.width;
  useEffect(() => {
    const el = scrollRef.current;
    if (!autoFit || !el || !presetWidth || p.bpOn) return;
    const fit = () => {
      const w = el.clientWidth;
      if (w <= 0) return;
      autoFit(Math.max(25, Math.min(100, Math.floor(((w - 96) / presetWidth) * 100))));
    };
    // A ResizeObserver reports the first size itself, after the browser's own layout (perf: reading it here forced one
    // synchronous layout of the whole editor as focus opened it).
    if (typeof ResizeObserver === "undefined") return fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, [autoFit, presetWidth, p.bpOn]);
  const exitFocus = p.onExitFocus ? (
    <button type="button" className="ip-hbtn ip-exit-focus" data-testid="exit-focus" title="Back to the whole canvas (Esc)" onClick={p.onExitFocus}>
      <Icon name="close" />
      Exit focus
    </button>
  ) : null;

  const fullToggle =
    p.onFull && p.host ? (
      <button
        type="button"
        className="ip-hbtn ip-full-toggle"
        data-testid="full-screen"
        aria-pressed={!!p.full}
        aria-label="Full screen"
        title="Full screen (F)"
        onClick={() => p.onFull?.(!p.full)}
      >
        <Icon name={p.full ? "minimize" : "maximize"} />
      </button>
    ) : null;

  // The layers laid over the app's frame: in the editor's own frame box, or (focused on the canvas) in the screen's.
  const layerStyle = p.host ? { width: `${p.host.w}px`, height: `${p.host.h}px` } : frameLayout(viewport, zoom).frame;
  const frameLayers = (
    <>
      {/* A change landed on this screen (a blue wash), or Undo or Redo moved it (a neutral one). */}
      {p.land ? <LandWash key={p.land.key} kind={p.land.kind} /> : null}
      {compareMain.kind === "ready" && compareView === "overlay" ? (
        <MainFrame
          url={compareMain.url}
          route={p.route}
          sessionWindow={p.sessionWindow}
          sessionOrigin={appOrigin}
          frameStyle={layerStyle}
          overlay
          opacity={p.compareOpacity}
          difference={p.compareDiff}
        />
      ) : null}
      {mockOverlay.mock ? <MockLayer mock={mockOverlay.mock} frameStyle={layerStyle} sessionWindow={p.sessionWindow} sessionOrigin={appOrigin} /> : null}
      {p.peekLayer}
      {p.elementBar}
      {p.canDraw && (p.draw.on || p.draw.marks.length > 0) ? (
        <DrawLayer
          frameStyle={layerStyle}
          marks={p.draw.marks}
          active={p.draw.on}
          tool={p.draw.tool}
          onTool={p.draw.setTool}
          onAdd={p.draw.add}
          onUndo={p.draw.undo}
          onRedo={p.draw.redo}
          onClear={p.draw.clear}
          onDone={() => p.draw.setOn(false)}
          canUndo={p.draw.canUndo}
          canRedo={p.draw.canRedo}
        />
      ) : null}
    </>
  );

  return (
    <div className="ip-center" data-focus={p.onExitFocus ? "" : undefined} data-hosted={p.host ? "" : undefined} data-full={p.host && p.full ? "" : undefined}>
      {p.boardShown && (
        <main className="ip-stage ip-stage--board" data-testid="board-view">
          <div className="ip-framehead ip-framehead--board" data-testid="frame-header-board">
            <span className="ip-framehead-spacer" />
            {viewSwitch}
          </div>
          {board.kind === "pending" ? (
            <BoardPending branches={board.branches} originalUrl={p.originalUrl} {...(board.names ? { names: board.names } : {})} />
          ) : board.kind === "plan" ? (
            <PlanEditor
              directions={board.directions}
              {...(board.note ? { note: board.note } : {})}
              max={MAX_OPTIONS}
              onCancel={p.onPlanCancel}
              onCreate={p.onPlanCreate}
            />
          ) : board.kind === "ready" ? (
            <Board
              variants={board.variants}
              client={p.variantsClient}
              prompt={board.prompt}
              originalUrl={p.originalUrl}
              highlight={board.highlight}
              {...(board.inspect ? { inspect: board.inspect } : {})}
              {...(board.beforeStyles ? { beforeStyles: board.beforeStyles } : {})}
              {...(board.beforeA11y ? { beforeA11y: board.beforeA11y } : {})}
              {...(board.planNote ? { planNote: board.planNote } : {})}
              {...(board.uncommittedNote ? { uncommittedNote: board.uncommittedNote } : {})}
              onContinue={p.onPicked}
              {...(p.pickLetter ? { pickLetter: p.pickLetter } : {})}
            />
          ) : null}
        </main>
      )}
      {/* Kept mounted behind the board so the overlay connection and selection survive. */}
      <main className="ip-stage ip-canvas" hidden={p.boardShown}>
        <CanvasToolbar
          {...(p.host ? { frameWidth: p.host.w, frameHeight: p.host.h } : {})}
          {...(p.route && !p.componentView ? { name: p.route } : {})}
          frameStart={
            <>
              {p.dataStates && !p.componentView ? (
                <Menu
                  label="Data state"
                  testId="data-menu"
                  closeOnSelect
                  value={
                    p.dataState ? (
                      <span data-testid="data-state-chip">
                        <span className="ip-sr-only">Data: </span>
                        {dataStateLabel(p.dataState)}
                      </span>
                    ) : (
                      "Live data"
                    )
                  }
                  {...(p.dataState ? { title: `The canvas shows ?${p.dataStates.query}=${p.dataState}` } : {})}
                >
                  <span className="ip-seg" role="group" aria-label="Data state">
                    <button type="button" className="ip-toggle" aria-pressed={!p.dataState} aria-label="Back to live data" onClick={() => p.onDataState(null)}>
                      Live data
                    </button>
                    {p.dataStates.values.map((v) => (
                      <button key={v} type="button" className="ip-toggle" aria-pressed={p.dataState === v} onClick={() => p.onDataState(v)}>
                        {dataStateLabel(v)}
                      </button>
                    ))}
                  </span>
                </Menu>
              ) : null}
              {p.frameTickets}
            </>
          }
          {...(check.view
            ? {
                check: (
                  <span data-testid="check-chip" data-state={checkCount ? "warn" : "ok"}>
                    <Icon name={checkCount ? "warn" : "ok"} />
                    {chipText(checkCount)}
                  </span>
                ),
                checkState: checkCount ? ("warn" as const) : ("ok" as const),
              }
            : {})}
          onCheckOpen={check.setOpen}
          checkDetail={
            <>
              <DesignCheckList check={check} busy={busy} />
              {p.designCheck && (
                <p className="ip-menu-note ip-check-session" data-testid="check-detail">
                  {p.designCheck.off
                    ? `${p.designCheck.off} off-system ${p.designCheck.off === 1 ? "value" : "values"} in this session's changes. Each one is listed on its change, with the token to use.`
                    : "Every change in this session uses your tokens and components."}
                </p>
              )}
            </>
          }
          frameEnd={
            <>
              {viewSwitch}
              {fullToggle}
              {exitFocus}
            </>
          }
          focusOrder={p.focusOrder}
          onFocusOrder={p.onFocusOrder}
          audit={p.auditOpen}
          onAudit={p.onAudit}
          stress={p.stressOpen}
          stressCount={p.stressModes.length}
          onStress={p.onStress}
          viewport={viewport}
          onViewport={p.onViewport}
          zoom={zoom}
          onZoom={p.onZoom}
          disabled={!appUrl}
          breakpoints={p.bpOn}
          onBreakpoints={p.onBpOn}
          grid={p.grid}
          onGrid={p.onGrid}
          {...(api.compareMain ? { compare: p.compareOn, onCompare: p.onCompare } : {})}
          {...(p.compareBlocked ? { compareBlocked: p.compareBlocked } : {})}
          mock={mockOverlay.on}
          onMock={mockOverlay.toggle}
          {...(mockOverlay.blocked ? { mockBlocked: mockOverlay.blocked } : {})}
          themes={themes.length || !theme ? themes : [theme]}
          theme={theme}
          onTheme={p.onTheme}
        />
        {p.eyedropper && appUrl && (
          <div className="ip-audit-anchor">
            <Eyedropper
              appOrigin={appOrigin}
              broadcast={p.broadcast}
              loadTokens={p.loadTokens}
              target={p.eyedropperTarget}
              busy={busy}
              onUse={p.onEyedropperPick}
              onClose={p.onCloseEyedropper}
            />
          </div>
        )}
        {p.auditOpen && appUrl && (
          <div className="ip-audit-anchor">
            <PageAudit
              appOrigin={appOrigin}
              send={p.send}
              loadTokens={p.loadTokens}
              onPick={p.onShowInspector}
              onFix={p.onAuditFix}
              busy={busy}
              {...(api.listIntentional ? { listIntentional: api.listIntentional } : {})}
              onClose={() => p.onAudit(false)}
            />
          </div>
        )}
        {p.stressOpen && appUrl && (
          <div className="ip-audit-anchor">
            <StressTest
              appOrigin={appOrigin}
              send={p.send}
              modes={p.stressModes}
              onModes={p.onStressModes}
              onPick={p.onShowInspector}
              onClose={() => p.onStress(false)}
            />
          </div>
        )}
        {p.swapOpen && p.swapTarget && api.planSwap && api.swap && (
          <div className="ip-audit-anchor">
            <SwapPicker
              target={p.swapTarget}
              catalog={p.catalog}
              planSwap={api.planSwap}
              swap={api.swap}
              route={p.routeField}
              busy={busy}
              onApplied={(res) => {
                p.onCloseSwap();
                p.onLanded(res, res.src);
                // Select the swapped element once hot reload renders it (as Insert does).
                p.onSwapped(res.src, res.plan.toTag);
              }}
              onClose={p.onCloseSwap}
            />
          </div>
        )}
        {p.exportOpen && api.exportImage && (
          <div className="ip-audit-anchor">
            <ExportImage
              key={p.exportOpen}
              selection={
                selection
                  ? { src: selection.src, tag: selection.tag, component: selection.component, ...(selection.usage ? { usage: selection.usage } : {}) }
                  : null
              }
              exportImage={api.exportImage}
              route={p.routeField}
              viewport={() => (p.iframeRef.current ? { width: p.iframeRef.current.clientWidth, height: p.iframeRef.current.clientHeight } : null)}
              initialTarget={p.exportOpen}
              onClose={p.onCloseExport}
            />
          </div>
        )}
        {p.iconPicker && <div className="ip-audit-anchor">{p.iconPicker}</div>}
        {p.imageOpen && p.imageTarget && api.imageSource && api.listImages && api.imageUrl && api.replaceImage && (
          <div className="ip-audit-anchor">
            <ReplaceImage
              target={p.imageTarget}
              imageSource={api.imageSource}
              listImages={api.listImages}
              imageUrl={api.imageUrl}
              replaceImage={api.replaceImage}
              route={p.routeField}
              busy={busy}
              onApplied={(res) => {
                p.onCloseImage();
                p.onLanded(res, res.src);
              }}
              onClose={p.onCloseImage}
            />
          </div>
        )}
        {p.contrastOpen && (
          <div className="ip-audit-anchor">
            <ContrastMatrix
              loadTokens={p.loadTokens}
              appOrigin={appOrigin}
              send={p.send}
              keepAudit={p.auditOpen}
              themes={themes.length || !theme ? themes : [theme]}
              theme={theme}
              onTheme={p.onTheme}
              onWhereUsed={p.onWhereUsed}
              usage={p.tokenUsage}
              onClose={p.onCloseContrast}
            />
          </div>
        )}
        {p.replaceOpen && appUrl && api.findText && api.replaceText && (
          <div className="ip-audit-anchor">
            <ReplaceText
              findText={api.findText}
              replaceText={api.replaceText}
              send={p.send}
              route={p.routeField}
              busy={busy}
              onApplied={(res) => p.onLanded(res)}
              onClose={p.onCloseReplace}
            />
          </div>
        )}
        <CompareBar
          status={compareMain}
          view={compareView}
          onView={p.onCompareView}
          opacity={p.compareOpacity}
          onOpacity={p.onCompareOpacity}
          difference={p.compareDiff}
          onDifference={p.onCompareDiff}
          onRetry={() => p.onCompare(true)}
          onClose={() => p.onCompare(false)}
        />
        {mockOverlay.on && appUrl && (
          <MockBar
            mock={mockOverlay.mock}
            route={p.route}
            onPick={mockOverlay.set}
            onChange={mockOverlay.update}
            onClose={() => mockOverlay.toggle(false)}
            {...(api.listImages && api.imageUrl ? { listImages: api.listImages, imageUrl: api.imageUrl } : {})}
          />
        )}
        {p.inserting && (
          <div className="ip-compview-bar ip-insert-banner" role="status" data-testid="insert-banner">
            <span>
              Click where <code>{`<${p.inserting.name}>`}</code> goes: before, after or inside the element under the pointer.
            </span>
            <button type="button" className="ip-link-btn" onClick={p.onCancelInsert}>
              Cancel
            </button>
          </div>
        )}
        {p.componentView && appUrl && (
          <div className="ip-compview-bar" data-testid="component-view-bar">
            <span>
              Component view: <code>{`<${p.componentView.name}>`}</code> <span className="ip-muted">{p.componentView.file}</span>
            </span>
            <button type="button" className="ip-link-btn" onClick={p.onLeaveComponentView}>
              Back to app
            </button>
          </div>
        )}
        {!p.componentView && <RequestStateBar status={p.requests} onStop={p.onStopRequests} />}
        {/* The selection's ancestors open from the breadcrumb's last part (ui-revamp §10.1). */}
        <InSlot slot="ip-path-slot">
          <LayerBreadcrumbs tree={p.layerTree?.nodes ?? null} selectedId={p.selectedNode} onSelect={p.onSelectNode} />
        </InSlot>
        {p.assetSheet}
        {/* Focusable so keyboard users can scroll it: the app iframe inside is its own focus scope (#1003). */}
        <div
          ref={scrollRef}
          className={`ip-canvas-scroll ip-asset-host${sideBySide ? " ip-canvas-scroll--compare" : ""}`}
          role="region"
          aria-label="App canvas"
          tabIndex={0}
          data-testid="canvas-scroll"
        >
          {api.addAsset && p.fileDrag && (
            <div
              className="ip-asset-dropzone"
              data-testid="asset-dropzone"
              onDragOver={(ev) => {
                ev.preventDefault();
                if (ev.dataTransfer) ev.dataTransfer.dropEffect = "copy";
              }}
              onDrop={p.onCanvasDrop}
            >
              <span>Drop an icon or image to add it to your app{selection ? " or use it on the selection" : ""}</span>
            </div>
          )}
          {p.canvasUrl && p.bpOn ? (
            <BreakpointsCanvas
              url={p.frameUrl ?? p.canvasUrl}
              breakpoints={p.breakpoints}
              onWidth={p.onBreakpointWidth}
              frameRef={p.setFrame}
              active={p.activeFrame}
            />
          ) : p.canvasUrl && p.host ? (
            createPortal(frameLayers, p.host.body)
          ) : p.awaitingHost && appUrl !== null ? null : p.canvasUrl ? (
            <>
              <AppFrame
                url={p.frameUrl ?? p.canvasUrl}
                viewport={viewport}
                zoom={zoom}
                iframeRef={p.iframeRef}
                {...(sideBySide && viewport === "fit" ? { boxStyle: { width: "calc(50% - 8px)" } } : {})}
              >
                {frameLayers}
              </AppFrame>
              {compareMain.kind === "ready" && compareView === "side" ? (
                <div
                  className="ip-frame-box ip-cmp-box"
                  style={{ ...frameLayout(viewport, zoom).box, ...(viewport === "fit" ? { width: "calc(50% - 8px)" } : {}) }}
                  data-viewport={viewport}
                  data-testid="compare-main-box"
                >
                  <MainFrame
                    url={compareMain.url}
                    route={p.route}
                    sessionWindow={p.sessionWindow}
                    sessionOrigin={appOrigin}
                    frameStyle={frameLayout(viewport, zoom).frame}
                  />
                </div>
              ) : null}
            </>
          ) : appUrl === null ? (
            <div className="ip-empty" role="alert">
              <p>No app to show.</p>
              <p>
                Run <code>npx inspa</code> in your app, or open this page with <code>?app=http://localhost:5173</code>.
              </p>
            </div>
          ) : (
            <div className="ip-empty">Connecting…</div>
          )}
        </div>
      </main>
      {/* The dock (Ink v8, ui-revamp §12.1): strips for modal states above, then one bar with the tools and the composer.
          It is the last row of the canvas column, under the canvas and the options board alike, so it never covers them. */}
      <div className={p.onExitFocus ? "ip-dock ip-dock--focus" : "ip-dock"} data-testid="dock" ref={dockRef}>
        <div className="ip-dock-stack">
          <PendingChanges groups={p.pendingDesign} onApply={p.onApplyDesign} onDiscard={p.onDiscardDesign} busy={busy} />
          {p.structureNote && (
            <div className="ip-text-note ip-move-note" role="status" data-testid="structure-note">
              <span className="ip-text-note-msg">{p.structureNote}</span>{" "}
              <button type="button" className="ip-chip-x" aria-label="Dismiss" onClick={p.onDismissStructureNote}>
                ×
              </button>
            </div>
          )}
          {p.moveNote && (
            <div className="ip-text-note ip-move-note" role="status" data-testid="move-note">
              <span className="ip-text-note-msg">{p.moveNote.message}</span>{" "}
              {p.moveNote.prompt && (
                <button type="button" data-testid="move-note-prompt" onClick={p.onMoveToPrompt} disabled={busy}>
                  Reorder the data
                </button>
              )}
              <button type="button" className="ip-chip-x" aria-label="Dismiss" onClick={p.onDismissMoveNote}>
                ×
              </button>
            </div>
          )}
          {p.strips}
          <div className="ip-dockbar">
            {/* Ink Dock: in focus the bar starts with the focus chip, the screen's name and the Esc that leaves it. */}
            {p.onExitFocus && <DockFocusChip name={p.focusLabel || (p.componentView ? p.componentView.name : p.route) || "/"} onExit={p.onExitFocus} />}
            <div className="ip-tools" role="toolbar" aria-label="Tools" data-testid="tools">
              {modeButtons}
              {p.undoRedo}
            </div>
            {p.composer && <span className="ip-toolbar-sep" aria-hidden="true" />}
            {p.composer}
          </div>
        </div>
      </div>
      {p.activity}
    </div>
  );
}
