import {
  type ClipboardEvent as ReactClipboardEvent,
  type DragEvent as ReactDragEvent,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { HostedFrame } from "./Canvas.js";
import type { AddFontRequest } from "./FontLibrary.js";
import {
  ApiError,
  STALE_SOURCE,
  createApi,
  describeEvent,
  type InspaApi,
  parseDiffs,
  parseFindings,
  resolveAppUrl,
  type EditRequest,
  type TailwindEditRequest,
  type TailwindInfo,
  tailwindNeedsAgent,
} from "./api.js";
import { EditResult } from "./EditResult.js";
import { AgentFailureBanner, describeAgentFailure, failureReportOf, NO_CHANGE_FAILURE, streamErrorKind, useAgentFailure } from "./AgentFailure.js";
import { useRevertElement } from "./RevertElement.js";
import { useSettingsSheet } from "./Settings.js";
import { useIconSwap } from "./IconPicker.js";
import { fixPrompt, fixSelection, type FixBatch } from "./pageAuditModel.js";
import { SessionHandoffSheet } from "./SessionHandoff.js";
import { SessionsSheet } from "./SessionsView.js";
import { DiffDialog } from "./DiffViewer.js";
import { ThreadEntryItem, ThreadView } from "./Thread.js";
import { Menu } from "./shell/Menu.js";
import { Icon } from "./Icon.js";
import { DockAsk } from "./DockAsk.js";
import { PromptInput } from "./PromptInput.js";
import { levelOf } from "./palette/omnibar.js";
import { enqueue, moveQueued, removeQueued, takeNext, waitReason, type EditQueue, type QueuedEdit } from "./editQueue.js";
import { useSelectionSync } from "./selection-sync.js";
import { parseGroupResults } from "./editGroups.js";
import { MultiScopeChoice } from "./MultiScopeChoice.js";
import { multiOptionsBlocked, multiScopeTarget, selectedComponents, targetComponents, useComponentUses, type MultiScope } from "./multiScope.js";
import { PeekLayer } from "./Peek.js";
import { TicketChips, ticketsOfSession, ticketsOnRoute, useTickets } from "./TicketDraft.js";
import { type KeyPointer, parseKeyPointer } from "./protocol.js";
import type { OmnibarIssue } from "./CommandPalette.js";
import { frameLayout } from "./viewport.js";
import { AgentOnlyLabel, DirectChip, useAgentOnly, useDirectPlan, writeDirect } from "./DirectChip.js";
import type { DirectPlan } from "./directWrite.js";
import { selectionEdited } from "./writeTarget.js";
import { WriteFooter } from "./WriteFooter.js";
import { uploadRequest, type DroppedAsset } from "./assets.js";
import { findFigmaLink } from "./figma.js";
import { IMAGE_TYPES, MAX_IMAGES, imageFiles, imageProblem, readImageFile, requestImages, type PromptImage } from "./images.js";
import { eventAction, hasRunning, promptHistory, rerunMove, type ThreadEntry, type ThreadSelection, walkHistory } from "./threadModel.js";
import { VisualCompare } from "./VisualCompare.js";
import {
  chipLabel,
  usageNote,
  editTarget,
  type EditScope,
  type EditSelection,
  isInspaMessage,
  type MultiEditSelection,
  PROTOCOL_VERSION,
  SELECTION_LOST_HINT,
  alsoTarget,
  matchingNote,
  type MatchingResult,
  selectionSignature,
  multiChipLabel,
  multiItemLabel,
  selectedNodeIds,
  selectionFromMessage,
  selectionsFromMessage,
  shortLocation,
  type Selection,
  type A11yFacts,
  type StyleChange,
  type ForcedState,
  type StateRule,
  type AriaState,
  isAriaState,
  withDataState,
  type SelectSrcMessage,
  type UiToOverlayMessage,
  type ReorderPreviewMessage,
  type LayerNode,
  usesLabel,
  selectionName,
} from "./protocol.js";
import { STRESS_TEXT_REASON, stressTextOn } from "./StressTest.js";
import {
  addReorderPreview,
  listMovePrompt,
  moveNeedsAgent,
  moveRequest,
  addStyle,
  addStylePreview,
  changeKey,
  designPrompt,
  designSelection,
  groupKey,
  type PendingGroup,
  removeStyle,
} from "./design.js";
import { editStateOf, stateTarget, type StateScope } from "./stateScope.js";
import { canvasWidth, chooseBreakpoint, isNarrow, scopePrompt, type ScopeInfo, type SizeScope } from "./breakpointScope.js";
import { ScopeChip } from "./ScopeChip.js";
import { isA11yFacts, regression } from "./a11yModel.js";
import { sharedStyles } from "./multiselect.js";
import { optionsPrompt, tokenChange } from "./inspectorModel.js";
import type { MakeTokenApi } from "./MakeToken.js";
import { Recipes } from "./Recipes.js";
import { RunStrip } from "./RunStrip.js";
import type { BoardProps, InspectTarget } from "./Board.js";
import { EditPlanSheet } from "./EditPlanSheet.js";
import { suggestPlan } from "./planFirst.js";
import type { HighlightTarget } from "./VariantFullscreen.js";
import { insertAt, type Token } from "./tokens.js";
import { nudgeOf, nudgeStep } from "./nudge.js";
import { pasteLead } from "./styleClipboard.js";
import { libraryMatch, variantAdded } from "./library.js";
import type { AddVariantInput, AddVariantOutcome } from "./AddVariant.js";
import { type CatalogDetail, type ComponentView, harnessUrl } from "./components.js";
import { canBack, canForward, routeOf } from "./pages.js";
import { ComponentPreviewSheet, type PreviewState } from "./ComponentPreview.js";
import {
  createVariantsClient,
  type ApprovedPlan,
  type Direction,
  type EditPlanInfo,
  MAX_OPTIONS,
  optionsFromPrompt,
  slugify,
  type VariantInfo,
  type VariantsClient,
  variantBranches,
} from "./variantsApi.js";
import { type ViewportId } from "./viewport.js";
import { useWorkspaceKeys } from "./Workspace.js";
import { Shell } from "./shell/Shell.js";
import { TopBar, UndoRedo } from "./shell/TopBar.js";
import { useLand } from "./shell/LandWash.js";
import { useControls } from "./app/useControls.js";
import { useProposalMarkers } from "./app/useProposals.js";
import type { ProposalInfo } from "./api/proposals.js";
import { Tour, TourDemo, useTour } from "./Tour.js";
import { Activity } from "./Activity.js";
import { ShareMenu } from "./shell/Share.js";
import { SendToEngineers } from "./shell/SendToEngineers.js";
import { QuickDesign } from "./QuickDesign.js";
import { ElementBar } from "./ElementBar.js";
import { People } from "./shell/People.js";
import { usePresenceFrames } from "./app/usePresence.js";
import { LeftPanel } from "./shell/LeftPanel.js";
import { type CanvasMode, CanvasArea, type LandedEdit } from "./shell/CanvasArea.js";
import { RightPanel } from "./shell/RightPanel.js";
import { boardFrames } from "./CanvasOptions.js";
import { OptionsTab, type OptionsView } from "./OptionsTab.js";
import { CheatSheet, useShortcuts } from "./CommandPalette.js";
import { perfMark } from "./perf.js";
import { isMac, type KeyLike, type ShortcutId } from "./commands.js";
import { appCommands, type AppCommandContext } from "./palette/index.js";
import { useAssets } from "./app/useAssets.js";
import { useCanvasTools } from "./app/useCanvasTools.js";
import { useProjectDepth } from "./app/useProjectDepth.js";
import { useDepthFlags } from "./modes/index.js";
import { useCompareMain } from "./app/useCompareMain.js";
import { useEyedropper } from "./app/useEyedropper.js";
import { useRecipes } from "./app/useRecipes.js";
import { useRequestStates } from "./app/useRequestStates.js";
import { useInsert } from "./app/useInsert.js";
import { useInstanceProps } from "./app/useInstanceProps.js";
import { PaletteLayer } from "./app/PaletteLayer.js";
import { useLayers } from "./app/useLayers.js";
import { useMentions } from "./app/useMentions.js";
import { useNotes } from "./app/useNotes.js";
import { useOmnibar } from "./app/useOmnibar.js";
import { usePages } from "./app/usePages.js";
import { usePanels } from "./app/usePanels.js";
import { SessionScope, useSession, useSessionCommands } from "./stores/session.js";
import { useViewApi, useViewEffect, ViewScope, ViewSlice } from "./stores/viewStore.js";
import { useViewport } from "./app/useViewport.js";
import { chainOf, useSessionHistory } from "./app/useSessionHistory.js";
import { useSetup } from "./app/useSetup.js";
import { useSignInGate } from "./app/useSignInGate.js";
import { useShots } from "./app/useShots.js";
import { useStress } from "./app/useStress.js";
import { useStructureEdits } from "./app/useStructureEdits.js";
import { useStyleClipboard } from "./app/useStyleClipboard.js";
import { textWhere, useTextEditing } from "./app/useTextEditing.js";
import { useTicketDraft } from "./app/useTicketDraft.js";
import { useTidy } from "./app/useTidy.js";
import type { EditLanding, EditState } from "./app/types.js";
import { useSwapTools } from "./app/useSwapTools.js";
import { useDataStates } from "./app/useDataStates.js";
import { useThemes } from "./app/useThemes.js";
import { useVerbWheel } from "./app/useVerbWheel.js";
import { useTokens } from "./app/useTokens.js";
import {
  collectSlices,
  dispatchMessage,
  frameReadyHandlers,
  runShortcutHandler,
  type FrameReadyHandler,
  type MessageHandlers,
  type ShortcutHandlers,
} from "./app/dispatch.js";
import type { CatalogComponent } from "./components.js";
import { useMockOverlay } from "./MockOverlay.js";
import { recordRecent } from "./recentTokensModel.js";
import { MENTION_LIST_ID, MentionPopup, mentionOptionId } from "./MentionPopup.js";
import { isClientBoundary } from "./diff.js";
import { drawingChip, drawSelection, type DrawnMark } from "./drawModel.js";
import { useDrawing } from "./useDrawing.js";
import { currentLiveCheck, showScreenCheck } from "./designCheckBus.js";
import "./styles.css";

/** The System tab's health summary: open the screen's design check (its chip's popover, values outlined on the page). */
function openScreenCheck(): void {
  const check = currentLiveCheck();
  if (check) showScreenCheck(check);
}

/** What the board compares (#188): the selected element and its styles before the options. */
interface Comparison {
  inspect?: InspectTarget;
  beforeStyles?: Selection["styles"];
  /** Accessibility facts of the selected element before the options (#281), to flag a contrast regression. */
  beforeA11y?: A11yFacts;
}

/** The variant board (#10): nothing yet, directions to review (#188), agents running, or live variants to pick from. */
/**
 * The options board of this editor: nothing, a plan to review (#188), N options generating, or N
 * options ready. Owned here, or by the canvas home view per screen (#521, `AppProps.board`).
 */
export type BoardState =
  | { kind: "none" }
  | ({
      kind: "plan";
      prompt: string;
      n: number;
      sel: EditSelection;
      directions: Direction[];
      note?: string;
    } & Comparison)
  | {
      kind: "pending";
      branches: string[];
      names?: string[];
      /** What was asked, and of what (`<InvoiceSummary>`): the Options tab's header while the options are written. */
      prompt?: string;
      target?: string;
    }
  | ({
      kind: "ready";
      variants: VariantInfo[];
      prompt: string;
      /** What the options change (`<InvoiceSummary>`), for the Options tab's header. */
      target?: string;
      planNote?: string;
      uncommittedNote?: string;
      highlight: HighlightTarget | null;
    } & Comparison);

function modeMessage(mode: CanvasMode): UiToOverlayMessage {
  // Plain `on` for Select/Interact so older overlays understand it; `design` falls back to edit there.
  return mode === "design"
    ? { type: "inspa:mode", version: PROTOCOL_VERSION, on: true, mode: "design" }
    : { type: "inspa:mode", version: PROTOCOL_VERSION, on: mode === "edit" };
}

export interface AppProps {
  api?: InspaApi;
  /** Variants + handoff client. Defaults to the local server. */
  variantsClient?: VariantsClient;
  /** Defaults to `window.location.search`. */
  search?: string;
  /** Canvas home view (#327): the page the editor opens on (the screen's route). */
  initialRoute?: string;
  /** Canvas home view (#327): the device preset the editor opens at (the screen's viewport). */
  initialViewport?: ViewportId;
  /** Canvas home view (#327): back to the canvas (the "Canvas" button and Esc with nothing selected). */
  onCanvas?: () => void;
  /** Ink v8 focus: opened from a screen on the canvas, so the editor is that screen, zoomed in (fit, Exit focus). */
  focused?: boolean;
  /** Ink Dock: the focused screen's name on the dock's focus chip (the screen's label); omitted = its route. */
  focusLabel?: string | undefined;
  /** Ink v8: the Frame and Sticky tools work on the overview: go there and add a draft frame or a note. */
  onCanvasAction?: (action: "draft" | "note") => void;
  /** Ink v8 (one canvas): select this source location once the screen's frame is ready (clicked on the overview). */
  initialSelect?: string;
  /** Components on the canvas (#1377): the editor opens on this component's isolated view (a node was double-clicked). */
  initialComponent?: ComponentView;
  /** Components on the canvas (#1377): the Library's "Add to canvas"; says whether the node is new. Omitted = not offered. */
  onAddToCanvas?: (c: CatalogDetail) => "added" | "exists";
  /** Component proposals (Ink's Scratch rule): Make component made one; the canvas puts its sheet in Scratch. */
  onProposal?: (p: ProposalInfo) => void;
  /**
   * Options stay in the editor (#521): the board state of this screen, owned by the caller (the
   * canvas home view keeps one per screen) so a run survives closing and reopening the editor.
   * The editor opens on the board when there is one. Pass both or neither.
   */
  board?: BoardState;
  onBoard?: (next: BoardState) => void;
  /**
   * Ink v8 focus on the canvas: the editor is laid over the canvas, and its frame is the focused screen's own live
   * frame there (no new screen, no reload). Its layers (sweep, compare, mock, peek, marks) go in that frame's box.
   */
  host?: HostedFrame | null;
  /** Focused on the canvas: the page the editor wants in the screen's frame (a data state, a component view). */
  onHostSrc?: (url: string | null) => void;
  /** Focused on the canvas: the screen's viewport chosen in the editor (the screen on the canvas changes size). */
  onHostViewport?: (v: ViewportId) => void;
  /** Ink v8 (B9): an option picked from its frame on the canvas: the editor opens on the board and picks it. */
  initialPick?: string;
  /**
   * Focused on the canvas: an option picked from its frame above the screen (CanvasOptions); `n` tells two picks of
   * the same letter apart. The editor keeps it as the board's Pick does, with no board.
   */
  pickRequest?: { letter: string; n: number };
  /**
   * Focused on the canvas: the Options tab's View (#148), Side by side or Phone, kept by the canvas that draws the
   * option frames, and changing it. Omitted = the tab offers no View.
   */
  optionsView?: OptionsView;
  onOptionsView?: (v: OptionsView) => void;
  /** Focused on the canvas: its camera zoom in percent (the editor's zoom shows and steps it), and setting it. */
  hostZoom?: number;
  onHostZoom?: (pct: number) => void;
  /** Focused on the canvas: the app's URL as the canvas already knows it, so the editor talks to its frame at once. */
  initialAppUrl?: string;
  /**
   * Focused on the canvas: full screen (focusFull.ts), the frame filling the space between the editing tools, and
   * turning it on or off (the frame header's toggle, F; Esc leaves it before it leaves focus). Omitted = no full screen.
   */
  full?: boolean;
  onFull?: (on: boolean) => void;
}

/** A frame of one of the canvas's screens (the canvas stays under a focused screen's editor), other than the editor's own. */
function isOtherCanvasFrame(source: MessageEventSource): boolean {
  if (typeof document === "undefined") return false;
  for (const f of document.querySelectorAll<HTMLIFrameElement>(".ip-home iframe")) {
    if (f.contentWindow === source) return true;
  }
  return false;
}

function originOf(url: string): string | null {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

/**
 * The editor. Each one opens its own view scope (stores/viewStore.tsx) and session scope (stores/session.tsx): its
 * panels and menus, and its mirror of the session, live as long as it does, so a screen's editor opens with them as new.
 */
export function App(props: AppProps) {
  return (
    <ViewScope>
      <SessionScope>
        <Editor {...props} />
      </SessionScope>
    </ViewScope>
  );
}

function Editor({
  api: apiProp,
  variantsClient: variantsProp,
  search,
  initialRoute,
  initialViewport,
  onCanvas,
  focused,
  focusLabel,
  onCanvasAction,
  initialSelect,
  initialComponent,
  onAddToCanvas,
  onProposal,
  board: boardProp,
  onBoard,
  host,
  onHostSrc,
  onHostViewport,
  hostZoom,
  onHostZoom,
  initialPick,
  pickRequest,
  optionsView,
  onOptionsView,
  initialAppUrl,
  full = false,
  onFull,
}: AppProps) {
  /** Focused on the canvas (Ink v8): a screen's options are frames above it on the canvas, not a board over the editor. */
  const optionsOnCanvas = !!onHostSrc;
  /** The editor's view store (#15): panels and menus; its setters never change. */
  const viewApi = useViewApi();
  const api = useMemo(() => apiProp ?? createApi(), [apiProp]);
  /**
   * The session store (#16): the session, its runs and the selection, mirrored read-only. Only these commands change
   * it: the session endpoints, and the feed for what the overlay and the edit stream report. They never change.
   */
  const session$ = useSessionCommands(api);
  const variantsClient = useMemo(() => variantsProp ?? createVariantsClient(), [variantsProp]);
  const [appUrl, setAppUrl] = useState<string | null | undefined>(initialAppUrl);
  const [mode, setMode] = useState<CanvasMode>("edit");
  /** Design-mode drags not yet in the code (#190). */
  const [pendingDesign, setPendingDesign] = useState<PendingGroup[]>([]);
  const selection = useSession((s) => s.selection);
  const { setSelection, setMulti, setSelectionLost } = session$;
  /**
   * Multi-select (#257): every selected element, oldest first (`selection` is the last),
   * when the designer shift-clicked more than one; empty for a single selection.
   */
  const multi = useSession((s) => s.multi);
  const multiOn = multi.length > 1;
  /** Select matching (#445): what the last ⌥⌘A found; cleared by any other selection. */
  const [matching, setMatching] = useState<MatchingResult | null>(null);
  /** The overlay couldn't re-find the selection after a hot reload (#128). */
  const selectionLost = useSession((s) => s.selectionLost);
  const [scope, setScope] = useState<EditScope>("instance");
  /** Several elements (#1368): each at its own place, or the selected instances' components. */
  const [multiScope, setMultiScope] = useState<MultiScope>("instances");
  /** Component scope (#260): the edit previewed across usages before it is kept. */
  const [preview, setPreview] = useState<PreviewState | null>(null);
  /** `location.href` of the app on the canvas (from the overlay), for the preview's usage close-ups. */
  const appHref = useRef<string | null>(null);
  useSelectionSync(selection, multi, appHref.current); // MCP get_selection (#591)
  const [uses, setUses] = useState<number | undefined>(undefined);
  const [prompt, setPrompt] = useState("");
  const [edit, setEdit] = useState<EditState>({ kind: "idle" });
  /** Ask before keeping (Ink v8): each landed change gets its own number, so the Keep / Discard strip is per change. */
  const lastEditRef = useRef<EditState>(edit);
  const tour = useTour();
  useProjectDepth(api); // Simple or Pro on project open (#53)
  // The project's name, the top bar's first crumb (Ink v8).
  const [projectName, setProjectName] = useState<string | undefined>(undefined);
  useEffect(() => {
    let live = true;
    api.getConfig?.().then(
      (c) => live && setProjectName(c.project),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [api]);
  // The agent controls' scope chip sits in the composer, which is built before the controls hook runs (Ink v8).
  const controlsMenuRef = useRef<ReactNode>(null);
  /** The tour's demo video: only the left panel's footer reads whether it is open (`ViewSlice` below, #15). */
  const setTourDemo = viewApi.getState().setTourDemo;
  /**
   * The agent's activity pane (Ink v8): the session's runs as the agent's terminal shows them. Only the top bar's
   * button and the pane read whether it is open (`ViewSlice` below), so toggling it doesn't render the editor (#15).
   */
  const setActivityOpen = viewApi.getState().setActivityOpen;
  const landedSeq = useRef(0);
  // #1509: the last failed edit, shown on the live mark (and as a banner when it blocks every edit).
  const agentFailure = useAgentFailure<Pick<ThreadEntry, "selection" | "prompt" | "images">>();
  const failed = agentFailure.shown;
  const pending = edit.kind === "pending";
  /** Prompt thread (#256): the session's prompts with progress and results (server list + this tab's edit). */
  const thread = useSession((s) => s.runs);
  const dispatchThread = session$.run;
  /** "Edit and rerun": the entry the next submit replaces. */
  const [rerunOf, setRerunOf] = useState<ThreadEntry | null>(null);
  /** Queued edits (#733): prompts sent while an edit runs; each runs as its own step when the previous ends. */
  const [queue, setQueue] = useState<EditQueue>([]);
  const queuedIds = useRef(0);
  /** The selection of the edit runEdit is running (null otherwise): only those edits take a queue. */
  const [runningSel, setRunningSel] = useState<ThreadSelection | null>(null);
  /**
   * Stop with a queue (#733): ask whether to keep or drop the queued prompts. Only the thread reads it (`ViewSlice`
   * below) and the queue waits on it (`useViewEffect`), so asking doesn't render the editor (#15).
   */
  const setStopAsk = viewApi.getState().setStopAsk;
  /** Reference images (#269) attached in the composer, sent with the next prompt. */
  const [attached, setAttached] = useState<PromptImage[]>([]);
  const [imageNote, setImageNote] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  /** ↑ / ↓ prompt history: the index being shown, or null. */
  const historyAt = useRef<number | null>(null);
  const localIds = useRef(0);
  const panels = usePanels();
  const { setRightTab, setLeftCollapsed, setRightCollapsed, showLeft, showRight } = panels;
  // Breakpoints mode (#263): the app at 2–3 widths; widths are remembered per viewer.
  const [bpOn, setBpOn] = useState(false);
  // Style inspector (#189): computed values from the overlay; its changes live in `pendingDesign`.
  /** By `groupKey` (src + usage), so several selected instances of one component keep their own values (#257). */
  const [computed, setComputed] = useState<Record<string, Record<string, string>>>({});
  /** Accessibility facts (#281) from the overlay, by `groupKey`. */
  const [a11y, setA11y] = useState<Record<string, A11yFacts>>({});
  /**
   * The last facts of each element while it had no pending (previewed) change and no edit
   * was running: the "before" an edit's contrast is compared with (#281).
   */
  const a11yBase = useRef(new Map<string, A11yFacts>());
  /** The edited element's facts when the current edit started (#281). */
  const [editA11y, setEditA11y] = useState<A11yFacts | undefined>(undefined);
  /** Re-reads of the facts after an edit, while hot reload lands (#281). */
  const a11yTimers = useRef<Array<ReturnType<typeof setTimeout>>>([]);
  const pendingDesignRef = useRef<PendingGroup[]>([]);
  const editingRef = useRef(false);
  // Tickets (#1359, ./TicketDraft.tsx): the remembered issues.
  const tickets = useTickets(api);
  useEffect(
    () => () => {
      for (const t of a11yTimers.current) clearTimeout(t);
    },
    [],
  );
  /** `groupKey|prop` of pending changes the inspector made (the overlay previews those, not drags). */
  const [inspectorOwned, setInspectorOwned] = useState<string[]>([]);
  /** States (#265): the interaction state forced on the selection in the canvas, or null. */
  const [forcedState, setForcedState] = useState<ForcedState | null>(null);
  const forcedRef = useRef<ForcedState | null>(null);
  forcedRef.current = forcedState;
  /** The stylesheet rules styling each forced state, by element (`groupKey`) then state, from the overlay. */
  const [stateRules, setStateRules] = useState<Record<string, Partial<Record<ForcedState, StateRule[]>>>>({});
  /** State scope (#453): each element's resting class rule (null: inline styles only), and whether edits go to the forced state or the rest. */
  const [stateBases, setStateBases] = useState<Record<string, StateRule | null>>({});
  const [stateScope, setStateScope] = useState<StateScope>("state");
  const stateTargetNow =
    selection && forcedState ? stateTarget(forcedState, stateRules[groupKey(selection)]?.[forcedState], stateBases[groupKey(selection)]) : null;
  /** The state the Inspector's edits go to: the forced one, unless the scope is Rest or it can't be scoped. */
  const editState = editStateOf(forcedState, stateScope, stateTargetNow);
  /** ARIA/form states (#368) the overlay offers for each element (`groupKey`). */
  const [ariaStates, setAriaStates] = useState<Record<string, AriaState[]>>({});
  /** What each element's inspector preview in the overlay currently is (JSON of its changes). */
  const previewSent = useRef(new Map<string, string>());
  /** Options count from the control; a prompt like "give me 3 options" overrides it. Until the person sets it, the
   * depth's default (#53): ×3 in Simple, one edit in Pro. */
  // Simple hides file paths too (#31): the selection chip is a plain name.
  const { defaultOptions: depthOptions, filePaths } = useDepthFlags();
  const [optionsChoice, setOptions] = useState<number | null>(null);
  const options = optionsChoice ?? depthOptions;
  const [boardLocal, setBoardLocal] = useState<BoardState>({ kind: "none" });
  /** The board: the caller's per-screen one when given (#521), else this editor's own. */
  const board = boardProp ?? boardLocal;
  const onBoardRef = useRef(onBoard);
  onBoardRef.current = onBoard;
  const controlledBoard = boardProp !== undefined;
  // Stable, and it keeps working after this editor is closed mid-run: the caller's state outlives it.
  const setBoard = useCallback(
    (next: BoardState) => {
      if (controlledBoard) onBoardRef.current?.(next);
      else setBoardLocal(next);
    },
    [controlledBoard],
  );
  /** The board as it is now, for an answer that arrives after it changed (More like this, #148). */
  const boardRef = useRef(board);
  boardRef.current = board;
  /** Options tab (#148): More like this running (the option it keeps and the ones it replaces), and the last error. */
  const [moreRun, setMoreRun] = useState<{ base: string; ids: string[] } | null>(null);
  const [optionsNote, setOptionsNote] = useState<string | null>(null);
  /** "Review directions first" (#188): plan, let the designer edit, then create. Off = one click. */
  const [reviewFirst, setReviewFirst] = useState(false);
  /** Plan first (#736): ask the agent for a plan and questions before it edits anything. */
  const [planOn, setPlanOn] = useState(false);
  /** The plan being reviewed (#736), with the prompt and selection it was made for. */
  const [editPlan, setEditPlan] = useState<{ prompt: string; sel: MultiEditSelection; plan: EditPlanInfo; n: number } | null>(null);
  // Opened from a canvas screen that has options (#521): straight to its board.
  const [view, setView] = useState<"app" | "board">(() => (boardProp && boardProp.kind !== "none" && !optionsOnCanvas ? "board" : "app"));
  /** The `src` the last finished edit targeted, to label its changed files `path:line`. */
  const [anchor, setAnchor] = useState<string | undefined>(undefined);
  /** Whether the board covers the app (the overlay's messages are ignored while it does). */
  const boardShownRef = useRef(false);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  /** Breakpoints mode (#263): every frame's iframe, the one the selection came from, and the
   *  frames we just told to select (their `inspa:select` echo is not a new click). */
  const bpFrames = useRef<Array<HTMLIFrameElement | null>>([]);
  const bpOnRef = useRef(bpOn);
  bpOnRef.current = bpOn;
  const [activeFrame, setActiveFrame] = useState(0);
  const activeRef = useRef(0);
  const echoes = useRef(new Set<number>());
  const selectionRef = useRef<Selection | null>(null);
  selectionRef.current = selection;
  /** Frames that (re)load because the canvas layout changed: they get the current selection. */
  const relayout = useRef(new Set<number>());
  const setFrame = useCallback((i: number, el: HTMLIFrameElement | null) => {
    bpFrames.current[i] = el;
  }, []);
  const inputRef = useRef<HTMLInputElement>(null);
  /**
   * Where the caret goes after a programmatic prompt change (a mention or token pick), applied in the
   * same commit as the new value (#514). A requestAnimationFrame here raced fast typing: keys typed
   * before the frame landed at the end, then the late frame moved the caret back in front of them.
   */
  const caretAfter = useRef<{ value: string; at: number } | null>(null);
  useLayoutEffect(() => {
    const want = caretAfter.current;
    const el = inputRef.current;
    if (!want || !el) return;
    caretAfter.current = null;
    if (el.disabled || el.value !== want.value) return;
    if (document.activeElement !== el) el.focus();
    el.setSelectionRange(want.at, want.at);
  }, [prompt]);
  const modeRef = useRef(mode);
  modeRef.current = mode;

  useEffect(() => {
    let live = true;
    void resolveAppUrl(api, search ?? window.location.search).then((u) => live && setAppUrl(u));
    return () => {
      live = false;
    };
  }, [api, search]);

  // Handoff (#437): the sheet's "New screens" list.
  const loadPrototypesForHandoff = useCallback(() => (api.listPrototypes ? api.listPrototypes() : Promise.resolve([])), [api]);
  const history = useSessionHistory({ api, commands: session$, pending, setEdit, tickets });
  const {
    chain,
    setChain,
    sessionApi,
    session,
    historyBusy,
    setHistoryBusy,
    historyNote,
    setHistoryNote,
    sessions,
    setUndoable,
    undoing,
    undoNote,
    setUndoNote,
    refreshSession,
    compare,
    setCompare,
    handoffOpen,
    setHandoffOpen,
    stepDiff,
    setStepDiff,
    viewStepDiff,
    moveSession,
    undoEdit,
    canHandoffSession,
    canUndo,
    canRedo,
    undoAny,
    redoAny,
    tryUndo,
    tryRedo,
    sessionsOpen,
    setSessionsOpen,
    starStep,
    sessionsChanged,
    startFromIssue,
    actOnSession,
  } = history;

  /** Prompt thread (#256): re-read the server's list (it outlives this tab). */
  const refreshThread = useCallback(() => session$.refreshThread(), [session$]);
  // On load, and whenever the session's steps move (step numbers and "undone" follow them).
  useEffect(() => {
    void refreshThread();
  }, [refreshThread, session]);

  const sessionId = session?.id ?? null;
  /** Drag to reorder (#340): a drop or ⌘/Ctrl+Alt+↑/↓ in the app (see `reorderRef.current` below). */
  const reorderRef = useRef<(msg: ReorderPreviewMessage) => void>(() => {});
  /**
   * Command palette / cheat sheet (#270): the view store's open menu. The editor doesn't subscribe to it (#15): the
   * menus render themselves (`PaletteLayer`, `ViewSlice`), and keys and effects read it when they run. A key the
   * palette handles itself (Enter, Esc) comes from inside its dialog, which the shortcuts and Esc below skip.
   */
  const setOverlayUi = viewApi.getState().setMenu;
  const menuOpen = () => viewApi.getState().menu !== null;
  const keyRef = useRef<(e: KeyLike) => boolean>(() => false);
  /** Peek before (#1369): the held state, for the message handler. */
  const peekRef = useRef<{ release: () => void }>({ release: () => {} });
  /** The wheel (#1360): `Q` held with focus inside the app reaches it through `inspa:key`. */
  const wheelRef = useRef<{ hold: (at?: { x: number; y: number } | null, hint?: KeyPointer) => void; release: () => void }>({
    hold: () => {},
    release: () => {},
  });
  /** Delete (#381) just cleared the selection: the overlay's `inspa:deselect` echo keeps the result. */
  const deletedRef = useRef(false);
  const promptForm = useRef<HTMLFormElement>(null);
  const [catalog, setCatalog] = useState<CatalogComponent[] | null>(null);
  const { setup, notices } = useSetup(api);
  // #1453: the agent's sign-in is asked at the first edit that needs it, not when Inspa opens.
  const signInGate = useSignInGate(api.getSetup);
  // #1633: the failure banner's actions come right after the composer in the tab order.
  const composerField = useCallback(() => inputRef.current, []);

  const appOrigin = appUrl ? originOf(appUrl) : null;

  // A shared component (it has a call site): default to "this instance" and count its uses.
  const shared = selection?.usage ? selection : null;
  useEffect(() => {
    setScope("instance");
    setUses(undefined);
    if (!shared || !api.usages) return;
    let live = true;
    api.usages(shared.component).then(
      (n) => live && setUses(n),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [api, shared]);
  // Several elements (#257): each at its own call site, the others in `also`; or, when the designer
  // chose "Their components" (#1368), each distinct component once at its definition.
  const multiComps = useMemo(() => (multiOn ? selectedComponents(multi) : []), [multiOn, multi]);
  const multiCompNames = useMemo(() => multiComps.map((c) => c.component), [multiComps]);
  const multiUses = useComponentUses(api.usages, multiCompNames);
  const multiSig = multiOn ? multi.map(groupKey).join(",") : "";
  useEffect(() => setMultiScope("instances"), [multiSig]); // a new multi-selection starts at "These instances"
  const multiByComponent = multiOn && multiScope === "components" && multiComps.length > 0;
  const target = multiOn
    ? multiScopeTarget(multi, multiByComponent ? "components" : "instances", multiUses)
    : selection
      ? editTarget(selection, scope, uses)
      : null;
  /** Why options can't be made for this multi-selection (its elements are in several files), or null. */
  const multiBlocked = multiOn ? multiOptionsBlocked(target) : null;
  // Draw on the page (#734): marks over the single canvas, sent with the next prompt.
  const draw = useDrawing({ frameWindow: useCallback(() => iframeRef.current?.contentWindow ?? null, []), appOrigin });
  const canDraw = !!appUrl && !bpOn;
  const hasDrawing = draw.marks.length > 0;
  useEffect(() => {
    if (!canDraw) draw.setOn(false);
  }, [canDraw]); // draw.setOn is a stable state setter

  /** The overlay windows on the canvas: one, or one per breakpoint frame (#263). */
  const frameWindows = useCallback((): Array<Window | null> => {
    if (!bpOnRef.current) return [iframeRef.current?.contentWindow ?? null];
    return bpFrames.current.map((f) => f?.contentWindow ?? null);
  }, []);
  const sendTo = useCallback(
    (win: Window | null | undefined, msg: UiToOverlayMessage) => {
      if (win && appOrigin) win.postMessage(msg, appOrigin);
    },
    [appOrigin],
  );
  /** To the frame the selection lives in (Layers, Inspector and text editing follow it). */
  const send = useCallback(
    (msg: UiToOverlayMessage) => {
      const wins = frameWindows();
      sendTo(wins[activeRef.current] ?? wins[0], msg);
    },
    [frameWindows, sendTo],
  );
  /** To every frame: mode, clearing, and live style previews show at every width. */
  const broadcast = useCallback(
    (msg: UiToOverlayMessage) => {
      for (const w of frameWindows()) sendTo(w, msg);
    },
    [frameWindows, sendTo],
  );
  const canvasView = useViewport({ initialViewport, appUrl, bpOn, broadcast, sendTo });
  const { viewport, setViewport, zoom, setZoom, grid, chooseGrid, breakpoints, setBreakpointWidth, singleCanvas } = canvasView;
  /** Ink v8: a new step landed in the session (its count went up): the frame gets one foil sweep. */
  /**
   * Ink v8 focus: the frame is fitted to the canvas until the zoom is picked by hand (the view store's `zoomAuto`,
   * which CanvasArea reads itself). Picking a zoom or a viewport turns it off.
   */
  const setZoomAuto = viewApi.getState().setZoomAuto;
  /** The note over the canvas (a move that needs the agent, a refused edit), with an optional prompt to use instead. */
  const [moveNote, setMoveNote] = useState<{ message: string; prompt?: string } | null>(null);
  const themesUi = useThemes({ sendTo, broadcast });
  const { themes: themeChoices, theme, themeRef, forcedProps, forceTheme } = themesUi;
  const requestsUi = useRequestStates({ broadcast });
  const { requests, requestMatch, setRequestMatch, requestErrorMode, setRequestErrorMode, chooseRequestHold } = requestsUi;
  const stress = useStress({ send, sendTo, setMoveNote });
  const { stressOpen, stressModes, stressRef, stressText, setStress, toggleStress } = stress;
  // Ink v8 (I4): the element the running agent edit touches wears a faint spark glint in every frame.
  const glintSrc = runningSel?.src ?? null;
  const glintSent = useRef<string | null>(null);
  useEffect(() => {
    if (glintSrc === glintSent.current) return;
    glintSent.current = glintSrc;
    frameWindows().forEach((w) => w && sendTo(w, { type: "inspa:glint", version: PROTOCOL_VERSION, src: glintSrc }));
  }, [glintSrc, frameWindows, sendTo]);
  /** Select the same element in every other frame (by call site, so it's the same instance). */
  const mirrorSelection = useCallback(
    (from: number, sel: Selection) => {
      const src = sel.usage ?? sel.src;
      frameWindows().forEach((w, i) => {
        if (i === from || !w) return;
        echoes.current.add(i);
        sendTo(w, { type: "inspa:select-src", version: PROTOCOL_VERSION, src });
      });
    },
    [frameWindows, sendTo],
  );
  const dataStatesUi = useDataStates({ sendTo });
  const { dataStates, dataState, dataStatesRef, keepDataState, chooseDataState } = dataStatesUi;
  // Isolated component view (#211): the canvas shows the harness page instead of the app.
  const [componentView, setComponentView] = useState<ComponentView | null>(initialComponent ?? null);
  const pages = usePages({ api, initialRoute, appUrl, componentView, bpOnRef, frameWindows, sendTo, send, broadcast, appHref, keepDataState, showLeft });
  const { nav, routes, visited, route, routeRef, routeField, seenUrl, frameRoutes, syncRoute, openRoute, goBack, goForward, protoSlug } = pages;
  const canvasTools = useCanvasTools({ api, appUrl, componentView, broadcast, sendTo });
  const { focusOrder, toggleFocusOrder, auditOpen, setAuditOpen, replaceOpen, setReplaceOpen, contrastOpen, setContrastOpen, exportOpen, setExportOpen } =
    canvasTools;
  const shotsUi = useShots({
    api,
    variantsClient,
    session,
    setCompare,
    iframeRef,
    themeRef,
    theme,
    routeField,
    route,
    appUrl,
    bpOn,
    view,
    viewport,
    zoom,
    setup,
    singleCanvas,
  });
  const { viewField, boardClient, openCompare, changeShots, peekTarget, peek } = shotsUi;
  peekRef.current = peek;
  // A new canvas layout starts from the first frame, with no echoes in flight.
  const firstLayout = useRef(true);
  useEffect(() => {
    activeRef.current = 0;
    setActiveFrame(0);
    echoes.current.clear();
    frameRoutes.current = [];
    if (firstLayout.current) firstLayout.current = false;
    else relayout.current = new Set([0, 1, 2]);
  }, [bpOn]);

  /** The overlay messages this file still handles itself; feature hooks bring their own (app/dispatch.ts). */
  const coreMessages = {
    "inspa:ready": (msg, from) => {
      const { source, idx } = from;
      appHref.current = msg.url;
      dataStatesUi.readDeclared(msg);
      keepDataState(source, msg.url);
      seenUrl(msg.url);
      syncRoute(idx, msg.url);
      // Hello first (#179): the overlay then sends page text (inline text editing, #236) only to this origin.
      sendTo(source, { type: "inspa:hello", version: PROTOCOL_VERSION });
      sendTo(source, { type: "inspa:get-tree", version: PROTOCOL_VERSION });
      for (const resend of frameReady) resend(from);
    },
    "inspa:select": (msg) => {
      // A different element (not the same one re-found after a hot reload): back to its resting state (#265).
      if (!msg.restored && forcedRef.current && selectionRef.current && groupKey(selectionRef.current) !== groupKey(msg)) {
        forcedRef.current = null;
        setForcedState(null);
        for (const w of frameWindows()) sendTo(w, { type: "inspa:force-state", version: PROTOCOL_VERSION, state: null });
      }
      setSelectedNode(typeof msg.nodeId === "string" ? msg.nodeId : null);
      setSelection(selectionFromMessage(msg));
      {
        const all = selectionsFromMessage(msg);
        setMulti(all.length > 1 ? all : []);
        setSelectedNodes(selectedNodeIds(msg));
        // Select matching (#445): its answer says so. A hot reload or a re-send of the same
        // selection (e.g. for the Inspector) keeps it; any other selection ends it.
        const sig = selectionSignature(msg);
        if (msg.matching)
          setMatching({ scope: msg.matching.scope === "component" ? "component" : "line", total: Number(msg.matching.total) || 1, seed: groupKey(msg), sig });
        else if (!msg.restored) setMatching((m) => (m && m.sig === sig ? m : null));
      }
      setSelectionLost(false);
      // Insert (#339): the inserted element showed up after hot reload; its props are in the Inspector.
      // Selections we asked for while waiting keep the insert's result on screen.
      const fromInsert = !!insertSelectRef.current;
      {
        const ins = insertSelectRef.current;
        if (ins && (msg.usage === ins.src || msg.src === ins.src) && msg.component === ins.name && (ins.text === undefined || msg.text === ins.text)) {
          if (ins.timer) clearTimeout(ins.timer);
          insertSelectRef.current = null;
          // A tab the person picked while it loaded stays (#618: Changes after a swap was sent back to Design).
          if (viewApi.getState().rightTab === ins.tab) {
            setRightTab("inspector");
            setRightCollapsed(false);
          }
        }
      }
      notesUi.noteSelected(msg);
      if (bpOnRef.current && !msg.restored) mirrorSelection(activeRef.current, selectionFromMessage(msg));
      // Re-found after a hot reload, or the container a wrap just made (#367): keep showing the edit's result (#128).
      if (!msg.restored && !fromInsert && !(wrapTarget.current && (msg.src === wrapTarget.current.src || msg.usage === wrapTarget.current.src))) {
        // A running edit keeps its progress (#733: the next element is picked while it runs).
        setEdit((cur) => (cur.kind === "pending" ? cur : { kind: "idle" }));
        setTextNote((n) => (n && n.text === msg.text ? n : null));
      }
    },
    "inspa:key": (msg, { sender }) => {
      // A shortcut pressed with focus inside the app (#270): the overlay forwarded it.
      if (msg.up) {
        // A held key was released inside the app: Q is the wheel's (#1360), B is Peek before's (#1369).
        if (String(msg.key).toLowerCase() === "q") wheelRef.current.release();
        else peekRef.current.release();
        return;
      }
      if (String(msg.key).toLowerCase() === "q" && !msg.meta && !msg.ctrl && !msg.alt && !msg.shift) {
        // The wheel (#1360): the overlay says where the pointer is in the app and what is under it.
        const at = parseKeyPointer(msg.at);
        const frame = [...document.querySelectorAll("iframe")].find((f) => f.contentWindow === sender);
        const box = frame?.getBoundingClientRect();
        const scale = frame && box && frame.offsetWidth ? box.width / frame.offsetWidth : 1;
        wheelRef.current.hold(at && box ? { x: box.left + at.x * scale, y: box.top + at.y * scale } : null, at);
        return;
      }
      {
        const k = { key: msg.key, metaKey: msg.meta, ctrlKey: msg.ctrl, shiftKey: msg.shift, altKey: msg.alt };
        if (!nudgeRef.current(k)) keyRef.current(k);
      }
    },
    "inspa:deselect": (_msg, { wins, idx }) => {
      // Cleared in one breakpoint frame: clear the rest (an overlay with nothing selected stays quiet).
      if (bpOnRef.current) wins.forEach((w, i) => i !== idx && sendTo(w, { type: "inspa:clear", version: PROTOCOL_VERSION }));
      setSelectedNode(null);
      setSelection(null);
      setMulti([]);
      setSelectedNodes([]);
      setSelectionLost(false);
      // Delete (#381) clears the selection itself: its result stays on screen.
      if (deletedRef.current) deletedRef.current = false;
      else setEdit((cur) => (cur.kind === "pending" ? cur : { kind: "idle" }));
      if (forcedRef.current) {
        forcedRef.current = null;
        setForcedState(null);
        for (const w of frameWindows()) sendTo(w, { type: "inspa:force-state", version: PROTOCOL_VERSION, state: null });
      }
    },
    "inspa:select-missing": (msg) => {
      if (insertSelectRef.current?.src === msg.src) return; // still waiting for the inserted element's hot reload
      // Selecting a just-wrapped container (#367) before the reload has it: not missing yet.
      if (msg.src === wrapTarget.current?.src) return;
      setMissingSite(msg.src);
    },
    "inspa:selection-lost": () => {
      setSelectedNode(null);
      setSelection(null);
      setMulti([]);
      setSelectedNodes([]);
      setSelectionLost(true);
    },
    "inspa:computed-style": (msg) => {
      setComputed((m) => ({ ...m, [groupKey(msg)]: msg.style }));
      if (msg.state && Array.isArray(msg.rules)) {
        const st = msg.state;
        const rules = msg.rules.filter((r) => r && typeof r.selector === "string");
        setStateRules((m) => ({ ...m, [groupKey(msg)]: { ...m[groupKey(msg)], [st]: rules } }));
        if (msg.base !== undefined) {
          const base = msg.base && typeof msg.base.selector === "string" ? msg.base : null;
          setStateBases((m) => ({ ...m, [groupKey(msg)]: base }));
        }
      }
      if (Array.isArray(msg.states)) {
        const offered = msg.states.filter(isAriaState);
        setAriaStates((m) => ({ ...m, [groupKey(msg)]: offered }));
      }
    },
    "inspa:a11y": (msg) => {
      if (isA11yFacts(msg.facts)) {
        const key = groupKey(msg);
        const facts = msg.facts;
        setA11y((m) => ({ ...m, [key]: facts }));
        const previewing = pendingDesignRef.current.some((g) => g.key === key && (g.changes.length > 0 || !!g.move));
        if (!previewing && !editingRef.current) a11yBase.current.set(key, facts);
      }
    },
    "inspa:style-preview": (msg) => {
      setPendingDesign((g) => addStylePreview(g, msg));
      // A drag now owns these properties (and the sides of a shorthand the inspector set).
      const key = groupKey(msg);
      const dragged = msg.changes.map((c) => c.prop);
      setInspectorOwned((o) =>
        o.filter((k) => {
          if (!k.startsWith(`${key}|`)) return true;
          const prop = k.slice(key.length + 1);
          return !dragged.some((d) => d === prop || d.startsWith(`${prop}-`));
        }),
      );
    },
    "inspa:reorder-preview": (msg) => {
      reorderRef.current(msg);
    },
  } satisfies MessageHandlers;
  /** Every feature's message handlers: merged, and set here, at the end of each render. */
  const messageHandlers = useRef<MessageHandlers>({});
  /** …and the handlers that take a message from any canvas frame, before the active frame's filter. */
  const anyFrameHandlers = useRef<MessageHandlers>({});

  /** A short note over the canvas: a structure edit that was refused, a tree move that went nowhere. */
  const [structureNote, setStructureNote] = useState<string | null>(null);
  const layers = useLayers({ send, selection, multi, showLeft, setStructureNote });
  const { layerTree, selectedNode, setSelectedNode, selectedNodes, setSelectedNodes, selectNode, hoverNode, findRequest } = layers;
  useEffect(() => {
    if (!appOrigin) return;
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== appOrigin) return;
      const msg = event.data;
      if (!isInspaMessage(msg)) return;
      // Which frame spoke (#263). One frame (or a message we can't place): it's the active one.
      const wins = frameWindows();
      const idx = event.source ? wins.indexOf(event.source as Window) : -1;
      // Focused on the canvas, the canvas's other screens are the same app, in frames of their own: not this editor's.
      if (idx < 0 && event.source && isOtherCanvasFrame(event.source)) return;
      // A frame of the app on the board (the Original tile, #336): not the canvas, so its route,
      // tree and selection mustn't move the canvas.
      if (event.source && idx < 0 && boardShownRef.current) return;
      const fromActive = idx < 0 || idx === activeRef.current;
      const source = idx >= 0 ? wins[idx] : wins[activeRef.current];
      // Messages a feature takes from any frame, whichever is active (the asset drop, #314).
      if (dispatchMessage(anyFrameHandlers.current, msg, { source, idx, wins, fromActive, sender: event.source })) return;
      if (!fromActive) {
        // Another breakpoint frame: it reports its own clicks (and our echoes); the rest of
        // its chatter (tree, computed style, drags…) waits until the designer selects there.
        if (msg.type === "inspa:select") {
          if (echoes.current.delete(idx) || msg.restored) return;
          activeRef.current = idx;
          setActiveFrame(idx);
          sendTo(source, { type: "inspa:get-tree", version: PROTOCOL_VERSION });
        } else if (msg.type === "inspa:select-missing") {
          echoes.current.delete(idx);
          return;
        } else if (msg.type !== "inspa:ready" && msg.type !== "inspa:deselect" && msg.type !== "inspa:route") {
          return;
        }
      } else if (idx >= 0 && echoes.current.has(idx) && (msg.type === "inspa:select" || msg.type === "inspa:select-missing")) {
        // The active frame re-selecting what we asked it to (e.g. after the layout changed).
        echoes.current.delete(idx);
        if (msg.type === "inspa:select") setSelectedNode(typeof msg.nodeId === "string" ? msg.nodeId : null);
        return;
      }
      dispatchMessage(messageHandlers.current, msg, { source, idx, wins, fromActive, sender: event.source });
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [appOrigin, frameWindows, keepDataState, mirrorSelection, sendTo, seenUrl, syncRoute]);

  const recipesUi = useRecipes({ api, prompt, setPrompt, historyAt, setRightTab, setRightCollapsed, inputRef });
  const { recipes, pickRecipe, saveRecipe } = recipesUi;

  // Alt+ArrowUp / Alt+ArrowDown walk the selection to its parent / back to the
  // child (#129); with ⌘/Ctrl too they move it among its siblings (#340). The overlay handles the keys when the app has focus; when focus
  // is in this window, forward them. Text fields keep their own Alt+Arrow behaviour.
  const hasSelection = !!selection;
  useEffect(() => {
    if (!hasSelection) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (!e.altKey || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "TEXTAREA" || t.tagName === "INPUT" || t.isContentEditable)) return;
      e.preventDefault();
      if (e.metaKey || e.ctrlKey) {
        // #340: ⌘/Ctrl+Alt+↑/↓ moves the selection among its siblings (the overlay finds them).
        if (!e.repeat) send({ type: "inspa:move-selection", version: PROTOCOL_VERSION, dir: e.key === "ArrowUp" ? -1 : 1 });
        return;
      }
      send({ type: "inspa:navigate", version: PROTOCOL_VERSION, to: e.key === "ArrowUp" ? "parent" : "child" });
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [hasSelection, send]);

  // Esc clears the selection (#257) when focus is in this window, not in the app; the overlay
  // handles Esc itself when the app has focus. Text fields and open dialogs keep their own Esc.
  const escRef = useRef<() => void>(() => {});
  /** The composer's screen-level send (set once the omnibar helpers exist, below). */
  const askScreenRef = useRef<((text: string) => void) | null>(null);
  useEffect(() => {
    if (!hasSelection) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "TEXTAREA" || t.tagName === "INPUT" || t.tagName === "SELECT" || t.isContentEditable)) return;
      if (t?.closest?.("[role=dialog]")) return;
      escRef.current();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [hasSelection]);

  // Canvas home view (#327): Esc with nothing selected (and no dialog or overlay open) goes back.
  const onCanvasRef = useRef(onCanvas);
  onCanvasRef.current = onCanvas;
  // Full screen: Esc leaves it first; the next Esc leaves focus.
  const leaveFullRef = useRef<(() => void) | null>(null);
  leaveFullRef.current = full && onFull ? () => onFull(false) : null;
  const hasOverlayRef = useRef(false);
  hasOverlayRef.current = !!compare || handoffOpen || sessionsOpen || view !== "app" || !!stepDiff;
  // Esc on the board (#521) closes the board, back to the live app; never the editor. The board's own
  // dialogs (full screen, compare, combine) take their Esc first.
  const boardEsc = useRef(false);
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || !boardEsc.current) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "TEXTAREA" || t.tagName === "INPUT" || t.tagName === "SELECT" || t.isContentEditable)) return;
      if (t?.closest?.("[role=dialog]") || document.querySelector("[role=dialog]")) return;
      setView("app");
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);
  useEffect(() => {
    if (!onCanvas || hasSelection) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || hasOverlayRef.current || menuOpen()) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "TEXTAREA" || t.tagName === "INPUT" || t.tagName === "SELECT" || t.isContentEditable)) return;
      if (t?.closest?.("[role=dialog]") || document.querySelector("[role=dialog]")) return;
      if (leaveFullRef.current) {
        leaveFullRef.current();
        return;
      }
      onCanvasRef.current?.();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [hasSelection, !!onCanvas]);

  // Keyboard nudge (#305): arrows step margin, Shift+arrows step size, Enter applies (see nudge.ts).
  // Text fields, selects, buttons' own keys and open dialogs keep their arrows and Enter.
  const nudgeRef = useRef<(e: KeyLike) => boolean>(() => false);
  useEffect(() => {
    if (!hasSelection) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "TEXTAREA" || t.tagName === "INPUT" || t.tagName === "SELECT" || t.isContentEditable)) return;
      if (t?.closest?.("[role=dialog]")) return;
      if (e.key === "Enter" && t && (t.tagName === "BUTTON" || t.tagName === "A")) return;
      if (nudgeRef.current(e)) e.preventDefault();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [hasSelection]);

  /**
   * Switch the canvas mode (#523). A real switch clears the selection like Esc does: single, multi,
   * selection-lost, a pending keyboard nudge and an inline text edit are dropped without applying
   * (the overlay cancels its in-place text on a mode change). A running agent edit is left alone.
   * `keep` is for the Note tool, which turns Select on for the element already chosen.
   */
  const chooseMode = (next: CanvasMode, keep = false) => {
    if (next === modeRef.current) return;
    modeRef.current = next;
    setMode(next);
    broadcast(modeMessage(next));
    if (keep) return;
    if (nudgedRef.current && pendingDesignRef.current.length) discardDesign();
    textCancelChoice();
    clearSelection();
  };

  const clearSelection = () => {
    setSelectedNode(null);
    setSelection(null);
    setMulti([]);
    setSelectedNodes([]);
    setSelectionLost(false);
    setEdit((cur) => (cur.kind === "pending" ? cur : { kind: "idle" }));
    broadcast({ type: "inspa:clear", version: PROTOCOL_VERSION });
  };

  escRef.current = () => {
    // Esc first drops pending keyboard nudges (#305); the next Esc clears the selection.
    if (nudgedRef.current && pendingDesignRef.current.length) {
      discardDesign();
      return;
    }
    if (compare || handoffOpen || sessionsOpen || stepDiff || (view === "board" && board.kind !== "none")) return;
    clearSelection();
  };

  pendingDesignRef.current = pendingDesign;
  editingRef.current = pending;
  const variantsRunning = board.kind === "pending";
  const promptOptions = multiBlocked ? undefined : optionsFromPrompt(prompt);
  // Options (variants) for several elements need them all in one file (#1368); in several files it is one edit across all (#257).
  const optionCount = multiBlocked ? 1 : (promptOptions ?? options);
  // Queued edits (#733): while an agent edit runs, the composer stays usable and Apply queues.
  // A drawing (#734) isn't queued: its marks and screenshot are taken when the edit is sent.
  const queueing = pending && !!runningSel && !variantsRunning;
  const canQueue = queueing && !!selection && !rerunOf && optionCount === 1 && !hasDrawing;
  // Nothing selected on a screen: the composer asks about the whole screen (its page's outermost layer), as the
  // Ask tray's screen chip does, so a focused screen takes a prompt without picking an element first.
  const screenAsk = !selection && !rerunOf && !hasDrawing && !componentView && multi.length === 0;
  const canSubmit =
    (!!selection || !!rerunOf || hasDrawing || screenAsk) && prompt.trim().length > 0 && (!pending || canQueue || screenAsk) && !variantsRunning && !stressText;
  // An edit another tab (or this tab before a reload) started: follow it until it ends.
  const threadRunning = hasRunning(thread);
  /** True while following an edit this page load didn't start (#916). */
  const followingRef = useRef(false);
  useEffect(() => {
    if (!threadRunning || pending || !api.getThread) return;
    followingRef.current = true;
    const t = setInterval(() => void refreshThread(), 1000);
    return () => clearInterval(t);
  }, [threadRunning, pending, api, refreshThread]);
  // …and when it ends, re-read the session so its step shows in History without a reload (#916).
  useEffect(() => {
    if (threadRunning || !followingRef.current) return;
    followingRef.current = false;
    setHistoryNote(null);
    void refreshSession();
  }, [threadRunning, refreshSession]);

  const comparison = (): Comparison => {
    if (!selection) return {};
    const inspect: InspectTarget = {
      src: selection.src,
      ...(selection.usage ? { usage: selection.usage } : {}),
      ...(selection.component ? { component: selection.component } : {}),
      ...(selection.tag ? { tag: selection.tag } : {}),
    };
    const before = a11y[groupKey(selection)];
    return {
      inspect,
      ...(selection.styles ? { beforeStyles: selection.styles } : {}),
      ...(before ? { beforeA11y: before } : {}),
    };
  };

  // "Give me N options" (#10): plan N directions (#188), then N worktrees + agents + dev servers, then the board.
  const runVariants = async (
    sel: EditSelection,
    text: string,
    n: number,
    directions?: Direction[],
    compare: Comparison = comparison(),
    /** Plan first (#736): every option carries out this approved plan, its own way. */
    plan?: ApprovedPlan,
  ) => {
    const slug = slugify(text);
    // What the designer clicked, outlined in each option when opened full screen (#187).
    const t = compare.inspect;
    const highlight: HighlightTarget | null = t ? { src: t.src, ...(t.usage ? { usage: t.usage } : {}), component: t.component ?? "", tag: t.tag ?? "" } : null;
    const optionsOf = sel.component ? `<${sel.component}>` : sel.tag ? `<${sel.tag}>` : null;
    setBoard({
      kind: "pending",
      branches: variantBranches(slug, n),
      ...(directions ? { names: directions.map((d) => d.name) } : {}),
      prompt: text,
      ...(optionsOf ? { target: optionsOf } : {}),
    });
    // Focused on the canvas, the options are frames above the screen (the canvas draws the board's state).
    setView(optionsOnCanvas ? "app" : "board");
    // The Options tab (#148) opens as the options are asked for (the board over the editor has its own tiles).
    setOptionsNote(null);
    if (optionsOnCanvas) showRight("options");
    setEdit({
      kind: "pending",
      progress: directions ? `Creating ${n} options…` : `Planning and creating ${n} options…`,
    });
    try {
      const variants = await variantsClient.create({
        prompt: text,
        selection: sel,
        n,
        slug,
        ...(directions ? { directions } : {}),
        ...(plan ? { plan } : {}),
      });
      const planNote = variants.plan?.note;
      const { uncommittedNote } = variants;
      setBoard({
        kind: "ready",
        variants,
        prompt: text,
        ...(optionsOf ? { target: optionsOf } : {}),
        highlight,
        ...(planNote ? { planNote } : {}),
        ...(uncommittedNote ? { uncommittedNote } : {}),
        ...compare,
      });
      setEdit({ kind: "idle" });
      setPrompt("");
    } catch (err) {
      setBoard({ kind: "none" });
      setView("app");
      setEdit({
        kind: "error",
        message: `Couldn't create options: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
  };

  // "Review directions first" (#188): plan only, then show the editable plan on the board.
  const planFirst = async (sel: EditSelection, text: string, n: number) => {
    setEdit({ kind: "pending", progress: `Planning ${n} directions…` });
    try {
      const plan = await variantsClient.plan!({ prompt: text, selection: sel, n });
      setBoard({
        kind: "plan",
        prompt: text,
        n,
        sel,
        directions: plan.directions,
        ...(plan.note ? { note: plan.note } : {}),
        ...comparison(),
      });
      setView("board");
      setEdit({ kind: "idle" });
    } catch (err) {
      setEdit({ kind: "error", message: `Couldn't plan options: ${err instanceof Error ? err.message : String(err)}` });
    }
  };

  // Component scope (#260): run the edit in a scratch worktree, then Keep (one step) or Discard.
  // Several elements (#1368): the preview covers every selected component and the usages of each.
  const previewNames = multiOn
    ? multiByComponent && target
      ? targetComponents(target)
      : []
    : scope === "component" && shared?.usage
      ? [shared.component]
      : [];
  const previewLabel = previewNames.map((n) => `<${n}>`).join(", ");
  const canPreview = !!variantsClient.previewComponent && previewNames.length > 0 && optionCount === 1 && canSubmit && !pending && !!target;
  const runPreview = async () => {
    if (!canPreview || !target) return;
    const text = prompt.trim();
    let pagePath: string | undefined;
    try {
      if (appHref.current) {
        const u = new URL(appHref.current);
        pagePath = `${u.pathname}${u.search}`;
      }
    } catch {
      pagePath = undefined;
    }
    setUndoable(false);
    setUndoNote(null);
    setPreview({ kind: "pending", component: previewNames[0]!, ...(previewNames.length > 1 ? { components: previewNames } : {}), prompt: text });
    setEdit({ kind: "pending", progress: `Previewing the ${previewLabel} change across ${previewNames.length > 1 ? "their" : "its"} usages…` });
    try {
      const p = await variantsClient.previewComponent!({ prompt: text, selection: target, ...(pagePath ? { pagePath } : {}) });
      setPreview({ kind: "ready", preview: p });
      setEdit({ kind: "idle" });
    } catch (err) {
      setPreview(null);
      setEdit({ kind: "error", message: `Couldn't preview the change: ${err instanceof Error ? err.message : String(err)}` });
    }
  };
  const keepPreview = async () => {
    if (preview?.kind !== "ready" || preview.busy || !variantsClient.keepPreview) return;
    const p = preview.preview;
    setPreview({ kind: "ready", preview: p, busy: "keep" });
    try {
      const res = await variantsClient.keepPreview();
      setPreview(null);
      setPrompt("");
      setEdit({ kind: "done", summary: res.step.summary ?? p.summary ?? "Kept the component change", files: p.changedFiles, diffs: p.diffs });
      setChain((c) => [...c, p.prompt]);
      setHistoryNote(null);
      void refreshSession();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const reason = err instanceof ApiError ? err.reason : undefined;
      const files = err instanceof ApiError ? err.files : undefined;
      setPreview({ kind: "ready", preview: p, error: { message, ...(files?.length ? { files } : {}), conflict: reason === "conflict" } });
    }
  };
  const discardPreview = async () => {
    if (preview?.kind !== "ready" || preview.busy) return;
    setPreview({ kind: "ready", preview: preview.preview, busy: "discard" });
    try {
      await variantsClient.discardPreview?.();
      setPreview(null);
    } catch (err) {
      setPreview({ kind: "ready", preview: preview.preview, error: { message: `Couldn't discard: ${err instanceof Error ? err.message : String(err)}` } });
    }
  };

  // Plan first (#736): the agent proposes a plan and questions; nothing is edited until Run.
  const planEditFirst = async (sel: MultiEditSelection, text: string, n: number) => {
    setEditPlan(null);
    setEdit({ kind: "pending", progress: "Planning the change…" });
    try {
      const plan = await variantsClient.planEdit!({ prompt: text, selection: sel as EditSelection });
      setEditPlan({ prompt: text, sel, plan, n });
      setEdit({ kind: "idle" });
    } catch (err) {
      setEdit({ kind: "error", message: `Couldn't plan the change: ${err instanceof Error ? err.message : String(err)}` });
    }
  };
  const runEditPlan = async (plan: ApprovedPlan, n: number) => {
    const draft = editPlan;
    if (!draft || pending) return;
    setEditPlan(null);
    setUndoable(false);
    setUndoNote(null);
    if (n > 1) {
      await runVariants(draft.sel as EditSelection, draft.prompt, n, undefined, comparison(), plan);
      return;
    }
    // On failure, keep the plan so the designer can run it again.
    const onFail = () => setEditPlan(draft);
    if (await runEdit(draft.sel, draft.prompt, undefined, [], undefined, undefined, undefined, undefined, plan, { onFail })) setPrompt("");
  };
  const planFiles = multiOn ? multi.map((s) => s.src.replace(/:\d+(?::\d+)?$/, "")) : selection ? [selection.src.replace(/:\d+(?::\d+)?$/, "")] : [];
  const planHint = variantsClient.planEdit && !planOn && !rerunOf && !pending ? suggestPlan(prompt, { selected: !!selection, files: planFiles }) : null;

  /** Direct write (#1373): set by `sendToAgent` for the submit it starts, so that one goes to the agent. */
  const forceAgent = useRef(false);
  /**
   * Send a prompt: the one path for the composer and for the omnibar's "Ask the agent" (#1357), so
   * both queue the same way and make the same thread entry. The composer sends its own text, count,
   * images and drawing. The omnibar (`omni`) sends its text and count on the selection, or on the
   * screen (`omni.screen`), and leaves the composer's draft, images and drawing alone.
   */
  const submitPrompt = async (omni?: { text: string; count: number; screen?: ThreadSelection }) => {
    const text = (omni ? omni.text : prompt).trim();
    // Ink v8: Design is the panel you start on; an agent run shows its steps in Changes.
    if (text) setRightTab((t) => (t === "inspector" ? "history" : t));
    const count = omni ? omni.count : optionCount;
    const to: MultiEditSelection | ThreadSelection | null = omni?.screen ?? target;
    // Plan first and options work on the element(s), with everything the overlay said about them.
    const element = omni?.screen ? null : target;
    // The omnibar's Ask always goes to the agent (ui-revamp §11.3); so does a submit started by `sendToAgent`.
    const toAgent = forceAgent.current || !!omni;
    forceAgent.current = false;
    if (pending) {
      // Queued edits (#733): the prompt waits with its selection and images; the composer is free again.
      if (!to || (omni ? !text || !queueing || count !== 1 : !canQueue)) return;
      const item: QueuedEdit = {
        id: `q${++queuedIds.current}`,
        prompt: text,
        selection: to,
        ...(!omni && attached.length ? { images: attached } : {}),
      };
      setQueue((q) => enqueue(q, item));
      if (!omni) {
        setPrompt("");
        setAttached([]);
        setImageNote(null);
      }
      historyAt.current = null;
      return;
    }
    if (rerunOf && !omni) {
      if (canSubmit) void rerun(rerunOf, text);
      return;
    }
    if (omni ? !to || !text || variantsRunning || stressText : !canSubmit) return;
    // Direct write (#1373): a plain request the chip previews is written with no agent; a refusal falls through to the agent.
    if (directPlan && !toAgent && (await writeDirectNow(directPlan, prompt.trim()))) return;
    // Draw on the page (#734): the marks with their elements, and the annotated screenshot.
    let sel: MultiEditSelection | ThreadSelection | null = to;
    let images = omni ? [] : attached;
    let marks: DrawnMark[] | undefined;
    if (!omni && hasDrawing && count === 1) {
      setEdit({ kind: "pending", progress: "Taking the annotated screenshot…" });
      const shoot = api.exportImage;
      const packed = await draw.pack(shoot ? (size) => shoot({ scale: 1, ...routeField(), ...size }) : undefined);
      setEdit((cur) => (cur.kind === "pending" ? { kind: "idle" } : cur));
      if (packed) {
        marks = packed.marks;
        if (packed.image && images.length < MAX_IMAGES) images = [...images, packed.image];
        setImageNote(packed.note ?? null);
        if (!sel) {
          const at = drawSelection(packed.marks);
          if (at) sel = { src: at.src, ...(at.component ? { component: at.component } : {}) };
        }
      }
    }
    if (!sel) {
      setImageNote("Draw on an element of your app, or select one, to send this prompt.");
      return;
    }
    setUndoable(false);
    setUndoNote(null);
    // Plan first (#736) plans a prompt on a selection; a drawing (#734) goes straight to the edit with its marks.
    if (planOn && variantsClient.planEdit && element && !marks) return planEditFirst(element, text, count);
    if (count > 1 && element) {
      if (reviewFirst && variantsClient.plan) return planFirst(element, text, count);
      return runVariants(element, text, count);
    }
    // The composer empties as the edit starts, so the next prompt can be typed (and queued, #733)
    // while it runs; a failed edit puts its prompt back if nothing new was typed.
    const sent = attached;
    if (!omni) {
      setPrompt("");
      setAttached([]);
      if (!marks) setImageNote(null);
    }
    // From the omnibar too: the failed prompt lands in the composer, ready to send again, with
    // the right panel open so the error is seen.
    const onFail = () => {
      setPrompt((p) => (p === "" ? text : p));
      if (omni) setRightCollapsed(false);
      else setAttached((a) => (a.length ? a : sent));
    };
    if (await runEdit(sel, text, undefined, images, undefined, undefined, undefined, marks, undefined, { onFail })) {
      if (marks) {
        draw.reset();
        draw.setOn(false);
      }
    }
  };
  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (screenAsk) {
      const text = prompt.trim();
      if (!text) return;
      askScreenRef.current?.(text);
      return;
    }
    return submitPrompt();
  };

  // Breakpoint scope (#395): with the canvas narrower than desktop, Apply can put the changes
  // in an @media (max-width: …) rule of the element's stylesheet, at a breakpoint the app declares.
  const [sizeScope, setSizeScope] = useState<SizeScope>("all");
  const [scopeInfo, setScopeInfo] = useState<ScopeInfo | null>(null);
  const scopeSrc = selection && !multiOn ? selection.src : null;
  useEffect(() => {
    setScopeInfo(null);
    if (!scopeSrc || !api.getBreakpoints) return;
    let live = true;
    api.getBreakpoints(scopeSrc).then(
      (r) => live && setScopeInfo(r),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [api, scopeSrc]);
  const scopeWidth = canvasWidth({ bpOn, breakpoints, active: activeFrame, viewport });
  const scopeBp = scopeSrc && isNarrow(scopeWidth) ? chooseBreakpoint(scopeWidth, scopeInfo?.breakpoints ?? []) : null;

  // Tailwind (#732): when the project uses it, Apply writes classes itself (POST /api/tailwind-edit).
  const [tailwind, setTailwind] = useState<TailwindInfo | null>(null);
  useEffect(() => {
    if (!api.getTailwind) return;
    let live = true;
    api.getTailwind().then(
      (t) => live && setTailwind(t),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [api]);

  /**
   * Direct write (#1373): write the composer's plain request as one step, with no agent (Tailwind
   * classes, or the element's own CSS rule). True when it is handled (written, or failed with its
   * error shown); false when it was refused and the agent should get the prompt (a note says why).
   */
  const writeDirectNow = async (plan: DirectPlan, text: string): Promise<boolean> => {
    if (!selection) return false;
    setUndoable(false);
    setUndoNote(null);
    setEdit({ kind: "pending", progress: "Writing the change…" });
    const res = await writeDirect(api, { plan, src: selection.src, tailwind: !!tailwind, prompt: text, ...routeField() });
    if (res.kind === "agent") {
      setEdit({ kind: "idle" });
      setMoveNote({ message: `Not written directly: ${res.message} Your agent is making the change.` });
      return false;
    }
    if (res.kind === "error") {
      setEdit({ kind: "error", message: `Couldn't write the change: ${res.message}`, ...(res.reason ? { reason: res.reason } : {}) });
      return true;
    }
    setEdit({ kind: "done", summary: `Direct write: ${res.message}`, files: res.files, diffs: parseDiffs(res.diffs) });
    setUndoable(res.files.length > 0 && !!api.undo);
    if (res.files.length) {
      setChain((c) => [...c, text]);
      setHistoryNote(null);
      void refreshSession();
    }
    recordRecent(sessionId, [plan.change]); // Recent tokens (#392)
    setPrompt("");
    historyAt.current = null;
    return true;
  };

  /**
   * Tailwind (#732): the pending groups as class edits. `done`: written (one step); `failed`: the
   * error is shown and the changes are pending again; `skip`: not for here (a move); `{ agent }`:
   * why the agent should do it instead.
   */
  const applyTailwind = async (groups: PendingGroup[], componentKey: string | false): Promise<"done" | "failed" | "skip" | { agent: string }> => {
    if (groups.some((g) => g.move)) return "skip";
    const items: TailwindEditRequest["items"] = [];
    for (const g of groups) {
      if (!g.changes.length) continue;
      // A component instance's classes live in the component: only the component scope edits them.
      if (g.usage && componentKey !== g.key) return { agent: `<${g.component || g.tag}> is a component instance, and its classes are shared by every use.` };
      items.push({
        src: g.src,
        changes: g.changes.map((c) => ({ prop: c.prop, value: c.value, ...(c.token ? { token: c.token } : {}), ...(c.state ? { state: c.state } : {}) })),
      });
    }
    if (!items.length || !api.tailwindEdit) return "skip";
    setEdit({ kind: "pending", progress: "Writing Tailwind classes…" });
    try {
      const res = await api.tailwindEdit({ items, ...routeField() });
      setEdit({ kind: "done", summary: res.message, files: res.files, diffs: parseDiffs(res.diffs) });
      setUndoable(res.files.length > 0 && !!api.undo);
      if (res.files.length) {
        setChain((c) => [...c, res.message]);
        setHistoryNote(null);
        void refreshSession();
      }
      recordRecent(
        sessionId,
        groups.flatMap((g) => g.changes),
      ); // Recent tokens (#392)
      return "done";
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const reason = err instanceof ApiError ? err.reason : undefined;
      if (tailwindNeedsAgent(reason)) {
        setEdit({ kind: "idle" });
        return { agent: message };
      }
      if (reason === "unchanged") {
        setEdit({ kind: "idle" });
        return "done";
      }
      setEdit({ kind: "error", message: `Couldn't write the Tailwind classes: ${message}`, ...(reason ? { reason } : {}) });
      // #1754: a change whose element's location no longer holds is not kept for that location.
      if (reason !== STALE_SOURCE) setPendingDesign(groups);
      return "failed";
    }
  };

  /** Pending design changes → one structured edit through the same job (#190). */
  /**
   * `made` (Make token, #409): the pending changes with the new token swapped in, and the
   * token the same edit writes to the tokens file first.
   */
  const applyDesign = async (made?: { groups: PendingGroup[]; token: NonNullable<EditRequest["token"]> }): Promise<boolean> => {
    const design = made?.groups ?? pendingDesign;
    const sel = designSelection(design, selection);
    if (!sel || pending) return false;
    if (stressTextOn(stressRef.current)) {
      setMoveNote({ message: STRESS_TEXT_REASON }); // Stress test (#428): never hand pseudo-text to the agent
      return false;
    }
    // Name each target where the edit lands: the definition when the component scope is chosen, else the call site.
    const pasteTargets = pasteNow?.els.map((el) =>
      !multiOn && scope === "component" && el.usage && selection && groupKey(el) === groupKey(selection) ? chipLabel(el) : siteLabel(el),
    );
    const lead = pasteNow && pasteTargets ? pasteLead(pasteNow.source, pasteTargets) : undefined;
    const text = designPrompt(design, { rules: stateRules, bases: stateBases, ...(lead ? { lead } : {}) });
    // The overlay drops its inline preview; the real change arrives by hot reload.
    broadcast({ type: "inspa:discard-preview", version: PROTOCOL_VERSION });
    previewSent.current.clear();
    setUndoable(false);
    setUndoNote(null);
    const groups = design;
    nudgedRef.current = false;
    setNudgeNote(null);
    setPendingDesign([]);
    setPaste(null);
    // The instance-vs-component choice (#118) applies to the selected element's changes (#189).
    const asComponent = !multiOn && scope === "component" && selection?.usage && groupKey(sel) === groupKey(selection);
    const single = asComponent ? editTarget(sel, "component", uses) : editTarget(sel, "instance");
    // Multi-select (#257): every other element with changes goes to the agent too, at its own site.
    const others = multiOn ? groups.filter((g) => g.key !== groupKey(sel) && (g.changes.length || g.move)).map(alsoTarget) : [];
    const editSel = others.length ? { ...single, also: others } : single;
    const prompt = asComponent
      ? designPrompt(groups, {
          component: { key: groupKey(sel), ...(uses !== undefined ? { uses } : {}) },
          rules: stateRules,
          bases: stateBases,
          ...(lead ? { lead } : {}),
        })
      : text;
    // Breakpoint scope (#395): only the selection's own changes, which the found rule styles.
    const scoped =
      scopeBp && sizeScope === "below" && selection && groups.every((g) => g.key === groupKey(selection))
        ? scopePrompt(prompt, { width: scopeBp.width, rule: scopeInfo?.rule ?? null, changes: groups.flatMap((g) => g.changes) })
        : prompt;
    // Tailwind (#732): write the changes as utility classes, no agent, when every element's
    // className is a plain string; otherwise the agent does it, told why.
    let agentPrompt = scoped;
    if (tailwind && api.tailwindEdit && !made && scoped === prompt) {
      const tw = await applyTailwind(groups, !!asComponent && groupKey(sel));
      if (tw === "done") return true;
      if (tw === "failed") return false;
      if (typeof tw === "object") {
        setMoveNote({ message: `Tailwind: ${tw.agent} Handing it to your agent.` });
        agentPrompt = `${scoped}\n\nThis project styles with Tailwind${tailwind.version === 3 ? " v3" : ""}: write these changes as Tailwind utility classes (theme scale first, arbitrary values like p-[13px] only for off-system values), not CSS. Inspa couldn't edit the classes itself: ${tw.agent}`;
      }
    }
    // A failed edit keeps the changes, except #1754: refused because the element's location no longer holds of its
    // file (the preview was behind): the change is dropped, not kept for that old location; the designer makes it
    // again on the element as it is now.
    const failure: { reason?: string; onFail?: () => void } = {
      onFail: () => {
        if (failure.reason !== STALE_SOURCE) setPendingDesign(groups);
      },
    };
    const ok = await runEdit(editSel, agentPrompt, undefined, [], undefined, made?.token, undefined, undefined, undefined, failure);
    if (ok || failure.reason === STALE_SOURCE)
      recordRecent(
        sessionId,
        groups.flatMap((g) => g.changes),
      ); // Recent tokens (#392)
    if (ok && made) setTokensRev((n) => n + 1);
    return ok;
  };

  // Make token (#409): check the name on the server, then apply the pending changes with
  // var(--name) for that property, the token written by the same edit (one step, one Undo).
  const makeTokenRef = useRef<(req: Parameters<MakeTokenApi["make"]>[0]) => Promise<boolean>>(async () => false);
  makeTokenRef.current = async ({ prop, kind, name, value }) => {
    if (!selection || pending || !api.checkToken) return false;
    const token = { name, value, kind };
    await api.checkToken(token); // rejects with why not: shown in the form
    const st = editState;
    const change = { ...tokenChange(prop, name), ...(st ? { state: st } : {}) };
    const els = multiOn ? multi : [selection];
    const groups = els.reduce((acc, el) => addStyle(acc, el, [change]), pendingDesign);
    return applyDesign({ groups, token });
  };
  const makeTokenApi = useMemo<MakeTokenApi | null>(
    () => (api.checkToken ? { check: (q) => api.checkToken!(q), make: (req) => makeTokenRef.current(req) } : null),
    [api],
  );

  // Page audit fixes (#403): "Use <token>" / "Snap all" as one edit through the Inspector's Apply path.
  const applyAuditFix = async (batch: FixBatch): Promise<boolean> => {
    const sel = fixSelection(batch);
    if (!sel || pending || stressTextOn(stressRef.current)) return false;
    return runEdit(sel, fixPrompt(batch));
  };

  // Hide / show (#496): the Layers eye and ⇧⌘H. The Inspector's Hide toggle, applied at once as one
  // edit (one History step, one Undo): `display: none` to hide, `display: revert` to show what the code
  // hides. A pending (not yet applied) `display` change on an element is dropped instead, as the toggle does.
  const setHidden = async (els: Array<{ src: string; usage?: string; component: string; tag: string; hidden: boolean }>, hide: boolean): Promise<boolean> => {
    if (!els.length || pending || stressTextOn(stressRef.current)) return false;
    let rest = pendingDesignRef.current;
    const dropped: string[] = [];
    let groups: PendingGroup[] = [];
    for (const el of els) {
      const key = groupKey(el);
      if (rest.some((g) => g.key === key && g.changes.some((c) => c.prop === "display" && !c.state))) {
        rest = removeStyle(rest, el, "display");
        dropped.push(`${key}|${changeKey({ prop: "display", state: null })}`);
      } else if (hide !== el.hidden) {
        groups = addStyle(groups, el, [{ prop: "display", value: hide ? "none" : "revert" }]);
      }
    }
    if (dropped.length) {
      pendingDesignRef.current = rest;
      setPendingDesign(rest);
      setInspectorOwned((o) => o.filter((k) => !dropped.includes(k)));
    }
    const sel = designSelection(groups, selection);
    if (!sel) return dropped.length > 0;
    setUndoable(false);
    setUndoNote(null);
    const others = groups.filter((g) => g.key !== groupKey(sel)).map(alsoTarget);
    const single = editTarget(sel, "instance");
    return runEdit(others.length ? { ...single, also: others } : single, designPrompt(groups));
  };
  /** Is this element hidden: the fresher state the Inspector knows, else the layer tree's. */
  const hiddenNow = (el: { src: string; usage?: string }): boolean => hiddenIn(el, layersHidden, layerTree?.nodes ?? null);
  const toggleNodeHidden = (node: LayerNode, hide: boolean) =>
    void setHidden([{ src: node.src, ...(node.usage ? { usage: node.usage } : {}), component: node.component, tag: node.tag, hidden: hiddenNow(node) }], hide);
  /** ⇧⌘H: hide the selection, or show it when the (first) selected element is hidden. */
  const toggleSelectionHidden = (): boolean => {
    if (!selection || pending || !appUrl) return false;
    const els = (multiOn ? multi : [selection]).map((el) => ({
      src: el.src,
      ...(el.usage ? { usage: el.usage } : {}),
      component: el.component,
      tag: el.tag,
      hidden: hiddenNow(el),
    }));
    void setHidden(els, !els[0]!.hidden);
    return true;
  };

  /** Force an interaction state on the selection in every frame, or null to restore it (#265). */
  const forceState = (st: ForcedState | null) => {
    forcedRef.current = st;
    setForcedState(st);
    setStateScope("state"); // State scope (#453): forcing a state edits it by default
    broadcast({ type: "inspa:force-state", version: PROTOCOL_VERSION, state: st });
  };

  const discardDesign = () => {
    setPaste(null);
    nudgedRef.current = false;
    setNudgeNote(null);
    setPendingDesign([]);
    broadcast({ type: "inspa:discard-preview", version: PROTOCOL_VERSION });
    previewSent.current.clear();
  };

  // Inspector (#189): set or drop one property of the selected element in the shared pending list.
  // With several selected (#257), the change goes to every one of them.
  // States (#265): with a state forced, the change is for that state only.
  // Ink v8: a Design chip applies at once (a direct edit), after its change is in the pending list.
  const [applySoon, setApplySoon] = useState(0);
  // Ink v8 (H4): the Sketch section's Build sends the composer once its text is in.
  const [buildSoon, setBuildSoon] = useState(0);
  useEffect(() => {
    if (buildSoon) void submitPrompt();
  }, [buildSoon]);
  useEffect(() => {
    if (applySoon) void applyDesign();
  }, [applySoon]);
  const setInspected = (prop: string, raw: StyleChange | null) => {
    if (!selection) return;
    perfMark("inspa:inspector-change"); // speed budget (#742): change → preview updated
    const st = editState;
    const change = raw && st ? { ...raw, state: st } : raw;
    const els = multiOn ? multi : [selection];
    const keys = els.map((el) => `${groupKey(el)}|${changeKey({ prop, state: st })}`);
    setPendingDesign((g) => els.reduce((acc, el) => (change ? addStyle(acc, el, [change]) : removeStyle(acc, el, prop, st)), g));
    setInspectorOwned((o) => (change ? [...o, ...keys.filter((k) => !o.includes(k))] : o.filter((k) => !keys.includes(k))));
  };
  // Keyboard nudge (#305): one token step on every selected element, each from its own value,
  // into the same pending changes the Inspector makes (one per property, however many presses).
  const nudgedRef = useRef(false);
  // Cached per token loader, so switching the theme preview (#289) reloads themed values.
  const nudgeTokens = useRef<{ src: unknown; tokens: Token[] } | null>(null);
  const [nudgeNote, setNudgeNote] = useState<string | null>(null);
  nudgeRef.current = (e: KeyLike) => {
    if (!selection || pending || mode === "off") return false;
    if (e.key === "Enter") {
      if (e.shiftKey || e.altKey || e.metaKey || e.ctrlKey || !nudgedRef.current || !pendingDesignRef.current.length) return false;
      void applyDesign();
      return true;
    }
    const t = nudgeOf(e);
    if (!t) return false;
    const src = inspectorTokens;
    const tokens = nudgeTokens.current?.src === src ? nudgeTokens.current.tokens : null;
    if (!tokens) {
      src().then(
        (r) => {
          nudgeTokens.current = { src, tokens: r.tokens };
          nudgeRef.current(e);
        },
        (err: unknown) => setNudgeNote(`Couldn't load tokens to nudge with: ${err instanceof Error ? err.message : String(err)}`),
      );
      return true;
    }
    const st = editState;
    const els = multiOn ? multi : [selection];
    const groups = pendingDesignRef.current;
    const steps = els.map((el) => {
      const own = computed[groupKey(el)]?.[t.prop] ?? "";
      const cur = groups.find((g) => g.key === groupKey(el))?.changes.find((c) => c.prop === t.prop && (c.state ?? null) === st);
      return { el, r: nudgeStep(t, cur?.value ?? own, own, tokens) };
    });
    const stuck = steps.find((x) => !x.r.ok);
    setNudgeNote(stuck && !stuck.r.ok ? stuck.r.note : null);
    const moved = steps.filter((x) => x.r.ok);
    if (!moved.length) return true;
    let next = groups;
    for (const { el, r } of moved) {
      if (!r.ok) continue;
      const change = r.change && st ? { ...r.change, state: st } : r.change;
      next = change ? addStyle(next, el, [change]) : removeStyle(next, el, t.prop, st);
    }
    pendingDesignRef.current = next;
    nudgedRef.current = true;
    setPendingDesign(next);
    const keys = moved.map(({ el }) => `${groupKey(el)}|${changeKey({ prop: t.prop, state: st })}`);
    setInspectorOwned((o) => [...o, ...keys.filter((k) => !o.includes(k))]);
    return true;
  };

  const sharedMulti = multiOn ? sharedStyles(multi.map((s) => computed[groupKey(s)])) : null;
  const inspectedStyle = multiOn ? (sharedMulti?.style ?? null) : selection ? (computed[groupKey(selection)] ?? null) : null;

  // Hide (#404): Layers marks hidden rows from the tree, corrected by what is fresher here:
  // the selection's computed style (previews included) and pending `display` changes.
  const layersHidden = useMemo(() => {
    const m = new Map<string, boolean>();
    for (const s of multiOn ? multi : selection ? [selection] : []) {
      const d = computed[groupKey(s)]?.display;
      if (d) m.set(groupKey(s), d === "none");
    }
    for (const g of pendingDesign) {
      const c = g.changes.find((x) => x.prop === "display" && !x.state);
      if (c) m.set(g.key, c.value.trim() === "none");
    }
    return m;
  }, [multiOn, multi, selection, computed, pendingDesign]);
  // The palette's Hide / Show reads this on every render (each key typed in the composer): walk the tree only when it changes.
  const selectionHidden = useMemo(() => !!selection && hiddenIn(selection, layersHidden, layerTree?.nodes ?? null), [selection, layersHidden, layerTree]);

  // Live preview of the inspector's changes: one inspa:style-preview per element whose set changed.
  useEffect(() => {
    const wanted = new Map<string, { g: PendingGroup; changes: StyleChange[] }>();
    for (const g of pendingDesign) {
      const changes = g.changes.filter((c) => inspectorOwned.includes(`${g.key}|${changeKey(c)}`));
      if (changes.length) wanted.set(g.src, { g, changes });
    }
    const sent = previewSent.current;
    for (const [src, { g, changes }] of wanted) {
      const json = JSON.stringify(changes);
      if (sent.get(src) === json) continue;
      sent.set(src, json);
      broadcast({
        type: "inspa:style-preview",
        version: PROTOCOL_VERSION,
        src,
        ...(g.usage ? { usage: g.usage } : {}),
        component: g.component,
        tag: g.tag,
        changes,
      });
    }
    for (const src of [...sent.keys()]) {
      if (wanted.has(src)) continue;
      sent.delete(src);
      const g = selection && selection.src === src ? selection : null;
      broadcast({
        type: "inspa:style-preview",
        version: PROTOCOL_VERSION,
        src,
        component: g?.component ?? "",
        tag: g?.tag ?? "",
        changes: [],
      });
    }
  }, [pendingDesign, inspectorOwned, broadcast, selection]);

  // "3 options" from the inspector: seed the prompt with its values; the designer presses Create.
  const selectedChanges = selection ? (pendingDesign.find((g) => g.key === groupKey(selection))?.changes ?? []) : [];

  const styleOptions = () => {
    if (!selectedChanges.length) return;
    setPrompt(optionsPrompt(selectedChanges, 3));
    setRightTab("prompt");
    setRightCollapsed(false);
    requestAnimationFrame(() => inputRef.current?.focus());
  };

  /** Run one edit and show its outcome (and in the thread). True when it finished. */
  const runEdit = async (
    editSel: MultiEditSelection | ThreadSelection,
    text: string,
    replaces?: string,
    images: PromptImage[] = [],
    asset?: DroppedAsset,
    token?: EditRequest["token"],
    /** Add variant (#455): receives the agent's summary or the error message. */
    out?: { message?: string },
    /** Draw on the page (#734): the marks drawn over the screen. */
    marks?: DrawnMark[],
    /** Plan first (#736): the approved plan this edit carries out. */
    plan?: ApprovedPlan,
    /**
     * Gets the reason of a failure (#1754: `stale-source`). `onFail` puts back what the caller cleared as the
     * edit started (the composer's text, the pending changes): it runs with the failure's own state updates,
     * so the error never renders without them (#584).
     */
    failure?: { reason?: string; onFail?: () => void },
  ): Promise<boolean> => {
    const signedOut = signInGate.pending() ? await signInGate.check() : null;
    if (signedOut) {
      // Not sent: the banner (#1509) names the fix, and its "Check again" runs this same edit.
      agentFailure.report(signedOut, { selection: editSel, prompt: text, images });
      failure?.onFail?.();
      setEdit({ kind: "error", message: signedOut.title, reason: "signed-out", ...(signedOut.fix ? { hint: signedOut.fix } : {}) });
      if (out) out.message = signedOut.title;
      return false;
    }
    setEdit({ kind: "pending" });
    editingRef.current = true;
    setRunningSel(editSel);
    for (const t of a11yTimers.current) clearTimeout(t);
    a11yTimers.current = [];
    {
      const sel = selectionRef.current;
      setEditA11y(sel ? a11yBase.current.get(groupKey(sel)) : undefined);
    }
    historyAt.current = null;
    let failKind: string | undefined;
    let tid = `local-${++localIds.current}`;
    dispatchThread({
      type: "start",
      id: tid,
      prompt: text,
      selection: editSel,
      ...(replaces ? { replaces } : {}),
      ...(images.length ? { images } : {}),
    });
    try {
      const res = await api.edit(
        {
          // Select matching (#445): the History step names how many elements it covered.
          selection: (multiOn && matching ? { ...editSel, count: multi.length } : editSel) as EditSelection,
          prompt: text,
          ...(chain.length ? {} : { fresh: true }),
          ...(replaces ? { replaces } : {}),
          ...(images.length ? { images: requestImages(images) } : {}),
          ...(asset ? { asset: uploadRequest(asset) } : {}),
          ...(token ? { token } : {}),
          ...(marks?.length ? { marks } : {}),
          ...(plan ? { plan } : {}),
          ...routeField(),
          ...viewField(),
        },
        {
          onEvent: (ev) => {
            const action = eventAction(tid, ev, describeEvent);
            failKind = streamErrorKind(ev) ?? failKind;
            if (action) dispatchThread(action);
            if (action?.type === "assign") tid = action.serverId;
            const progress = describeEvent(ev);
            if (progress) setEdit((cur) => (cur.kind === "pending" ? { kind: "pending", progress } : cur));
          },
        },
      );
      const findings = parseFindings(res.findings);
      const files = Array.isArray(res.files) ? res.files.filter((f): f is string => typeof f === "string") : [];
      if (typeof res.thread === "string" && res.thread !== tid) {
        dispatchThread({ type: "assign", id: tid, serverId: res.thread });
        tid = res.thread;
      }
      // Parallel multi-select (#1367): what each file's call did; a failed one makes the result partial.
      const groups = parseGroupResults(res.groups);
      dispatchThread({
        type: "done",
        id: tid,
        ...(typeof res.message === "string" ? { summary: res.message } : {}),
        ...(typeof res.headline === "string" ? { headline: res.headline } : {}),
        files,
        diffs: parseDiffs(res.diffs),
        ...(findings ? { findings } : {}),
        ...(typeof res.durationMs === "number" ? { durationMs: res.durationMs } : {}),
        ...(groups ? { groups } : {}),
      });
      void refreshThread();
      if (out && typeof res.message === "string") out.message = res.message;
      setEdit({
        kind: "done",
        ...(typeof res.message === "string" ? { summary: res.message } : {}),
        files,
        diffs: parseDiffs(res.diffs),
        ...(findings ? { findings } : {}),
        ...(typeof res.durationMs === "number" ? { durationMs: res.durationMs } : {}),
      });
      setAnchor(editSel.src);
      // Contrast guardrail (#281): read the edited element's facts again once hot reload has landed
      // (up to 15s: a busy machine can take several seconds to hot-reload).
      if (files.length) {
        a11yTimers.current = [300, 1000, 2500, 5000, 9000, 15000].map((ms) =>
          setTimeout(() => send({ type: "inspa:get-a11y", version: PROTOCOL_VERSION }), ms),
        );
      }
      setUndoable(files.length > 0 && !!api.undo);
      // #1509: a successful edit clears the failed mark and the banner; one that changed nothing is a failure too.
      if (files.length) agentFailure.clear();
      else agentFailure.report(NO_CHANGE_FAILURE, { selection: editSel, prompt: text, images });
      if (files.length) setChain((c) => [...c, text]);
      if (files.length) {
        setHistoryNote(null);
        void refreshSession();
      }
      setRunningSel(null);
      return true;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const reason = err instanceof ApiError ? err.reason : undefined;
      const hint = err instanceof ApiError ? err.hint : undefined;
      if (failure && reason) failure.reason = reason;
      failure?.onFail?.();
      dispatchThread({ type: "failed", id: tid, message, ...(reason ? { reason } : {}) });
      void refreshThread();
      agentFailure.report(describeAgentFailure(failureReportOf(err, failKind)), { selection: editSel, prompt: text, images });
      setEdit({ kind: "error", message, ...(reason ? { reason } : {}), ...(hint ? { hint } : {}) });
      if (out) out.message = message;
      setRunningSel(null);
      return false;
    }
  };

  /**
   * Add variant (#455), from the Library: the server writes the structured prompt, it runs as an
   * ordinary edit on the component's definition (one History step, one Undo), then the catalog is
   * read again. If the prop didn't gain the value, the edit is shown as failed with the agent's message.
   */
  const addVariant = async (id: string, req: AddVariantInput): Promise<AddVariantOutcome> => {
    if (!api.addVariantPlan) return { ok: false, message: "This server can't add variants" };
    if (editingRef.current || historyBusy) return { ok: false, message: "Another edit is still running. Wait for it to finish." };
    let plan;
    try {
      plan = await api.addVariantPlan({ component: id, ...req });
    } catch (err) {
      return { ok: false, message: err instanceof Error ? err.message : String(err) };
    }
    setUndoable(false);
    setUndoNote(null);
    const out: { message?: string } = {};
    const sel = { src: plan.src, component: plan.component, scope: "component" as const };
    if (!(await runEdit(sel, plan.prompt, undefined, [], undefined, undefined, out))) {
      return { ok: false, message: out.message ?? "The edit failed" };
    }
    let detail: CatalogDetail;
    try {
      detail = await loadComponent(id);
    } catch (err) {
      return { ok: false, message: `Couldn't read <${plan.component}> again: ${err instanceof Error ? err.message : String(err)}` };
    }
    if (!variantAdded(detail, req.prop, req.value)) {
      const message = `<${plan.component}>'s ${req.prop} has no "${req.value}" after the edit${out.message ? `. The agent said: ${out.message}` : ""}`;
      setEdit({ kind: "error", message });
      return { ok: false, message };
    }
    return { ok: true, detail };
  };

  /** Thread (#256) Retry: the same prompt on the same element, as a new entry. */
  const retry = (e: Pick<ThreadEntry, "selection" | "prompt" | "images">) => {
    if (pending || historyBusy) return;
    setUndoable(false);
    setUndoNote(null);
    void runEdit(e.selection, e.prompt, undefined, e.images ?? []);
  };
  /** Thread (#256) Edit and rerun: the prompt goes back in the composer; submitting replaces the entry's step. */
  const editAndRerun = (e: ThreadEntry) => {
    if (pending) return;
    setRerunOf(e);
    setPrompt(e.prompt);
    setAttached(e.images ?? []);
    setImageNote(null);
    setRightTab("prompt");
    setRightCollapsed(false);
    requestAnimationFrame(() => inputRef.current?.focus());
  };
  const rerun = async (e: ThreadEntry, text: string) => {
    // Take the old step out first (undo it if it's the current one, else drop it), so History stays linear.
    const move = rerunMove(e, session?.cur);
    if (move && api.sessionAction) {
      setHistoryBusy(true);
      try {
        const res = await session$.act(move.action, move.action === "drop" ? { n: move.n } : {});
        setChain(chainOf(res.session));
      } catch (err) {
        setEdit({
          kind: "error",
          message: `Couldn't replace step ${e.step}: ${err instanceof Error ? err.message : String(err)}`,
          ...(err instanceof ApiError && err.reason ? { reason: err.reason } : {}),
        });
        return;
      } finally {
        setHistoryBusy(false);
      }
    }
    setRerunOf(null);
    setUndoable(false);
    setUndoNote(null);
    if (await runEdit(e.selection, text, e.id, attached)) {
      setPrompt("");
      setAttached([]);
      setImageNote(null);
    }
  };

  /** Reference images (#269): attach pasted, dropped or picked image files (checked first). */
  const attachFiles = async (files: File[]) => {
    if (!files.length) return;
    let count = attached.length;
    const ok: File[] = [];
    let problem: string | null = null;
    for (const f of files) {
      const p = imageProblem(f, count);
      if (p) problem = p;
      else {
        ok.push(f);
        count++;
      }
    }
    setImageNote(problem);
    try {
      const read = await Promise.all(ok.map(readImageFile));
      if (read.length) setAttached((a) => [...a, ...read].slice(0, MAX_IMAGES));
    } catch (err) {
      setImageNote(err instanceof Error ? err.message : String(err));
    }
  };
  const assets = useAssets({ api, pending, target, prompt, setPrompt, runEdit, refreshSession, setUndoable, setUndoNote });
  const { fileDrag, onCanvasDrop, assetPickRef, assetSheet } = assets;

  /** Build from a Figma frame (#738): a figma.com link in the prompt shows as an attached frame. */
  const figmaLink = useMemo(() => findFigmaLink(prompt), [prompt]);

  const onPromptPaste = (ev: ReactClipboardEvent<HTMLInputElement>) => {
    const files = imageFiles(ev.clipboardData?.files);
    if (!files.length) return;
    ev.preventDefault();
    void attachFiles(files);
  };
  const onPromptDrop = (ev: ReactDragEvent<HTMLFormElement>) => {
    const files = imageFiles(ev.dataTransfer?.files);
    if (!files.length) return;
    ev.preventDefault();
    void attachFiles(files);
  };

  /** ↑ / ↓ in an empty composer walk this session's prompts (#256). */
  const onPromptKey = (ev: ReactKeyboardEvent<HTMLInputElement>) => {
    if (mentionKey(ev)) return;
    // Ink v8: Shift+Enter asks for 3 options, whatever ×3 says.
    if (ev.key === "Enter" && ev.shiftKey && !ev.metaKey && !ev.ctrlKey && prompt.trim() && canSubmit && !multiBlocked) {
      ev.preventDefault();
      void submitPrompt({ text: prompt, count: 3 });
      return;
    }
    if (ev.key !== "ArrowUp" && ev.key !== "ArrowDown") return;
    const step = walkHistory(promptHistory(thread), historyAt.current, prompt, ev.key === "ArrowUp" ? -1 : 1);
    if (!step) return;
    ev.preventDefault();
    historyAt.current = step.at;
    setPrompt(step.value);
  };

  /** What an edit that writes the code directly sets when it starts, lands or fails. */
  const landing: EditLanding = { setEdit, setAnchor, setUndoable, setUndoNote, setChain, setHistoryNote, refreshSession };
  const textEditing = useTextEditing({
    api,
    pending,
    stressRef,
    setMoveNote,
    send,
    target,
    runEdit,
    routeField,
    landing,
    setRightTab,
    setRightCollapsed,
    setPrompt,
    inputRef,
  });
  const { textNote, setTextNote, textSource, textChoice, textThisOne, textEverywhere, textCancelChoice, textToPrompt } = textEditing;
  // Drag to reorder (#340): a drop (or ⌘/Ctrl+Alt+↑/↓) moves the JSX in the source right away, as one
  // History step (Undo works). Moves the agent must do (across files, inside an expression) and moves
  // made while other design changes are pending stay pending and go out with Apply. List items
  // (`.map`) don't move: the note offers to reorder the data with a prompt instead.
  reorderRef.current = (msg: ReorderPreviewMessage) => {
    setMoveNote(null);
    const req = moveRequest(msg);
    if (!req) return;
    if (msg.list) {
      setMoveNote({
        message: `This <${msg.component || msg.tag}> comes from a list (.map), so moving it would move every item. Reorder the data instead?`,
        prompt: listMovePrompt(msg),
      });
      return;
    }
    const keep = () => setPendingDesign((g) => addReorderPreview(g, msg));
    if (!api.moveElement || pendingDesignRef.current.length || editingRef.current) {
      keep();
      return;
    }
    const clearOrder = () => broadcast({ type: "inspa:clear-order", version: PROTOCOL_VERSION });
    setUndoable(false);
    setUndoNote(null);
    setEdit({ kind: "pending", progress: `Moving <${msg.component || msg.tag}>…` });
    api.moveElement({ ...req, ...routeField() }).then(
      (res) => {
        clearOrder();
        setEdit({ kind: "done", summary: res.message, files: res.files, diffs: parseDiffs(res.diffs) });
        setAnchor(res.src);
        setUndoable(res.files.length > 0 && !!api.undo);
        if (res.files.length) {
          setChain((c) => [...c, res.message]);
          setHistoryNote(null);
          void refreshSession();
        }
      },
      (err: unknown) => {
        const message = err instanceof Error ? err.message : String(err);
        const reason = err instanceof ApiError ? err.reason : undefined;
        if (moveNeedsAgent(reason)) {
          // Keep the preview; the agent does it on Apply.
          setEdit({ kind: "idle" });
          keep();
          setMoveNote({ message: `${message} Press Apply changes to hand it to your agent.` });
          return;
        }
        clearOrder();
        if (reason === "unchanged") setEdit({ kind: "idle" });
        else if (reason === "list") {
          setEdit({ kind: "idle" });
          setMoveNote({ message, prompt: listMovePrompt(msg) });
        } else setEdit({ kind: "error", message: `Couldn't move it: ${message}`, ...(reason ? { reason } : {}) });
      },
    );
  };
  const moveToPrompt = () => {
    if (!moveNote?.prompt) return;
    setPrompt(moveNote.prompt);
    setMoveNote(null);
    setRightTab("prompt");
    setRightCollapsed(false);
    requestAnimationFrame(() => inputRef.current?.focus());
  };

  // Components tab (#210): the catalog, and selecting a call site in the canvas.
  const [missingSite, setMissingSite] = useState<string | null>(null);
  const loadComponents = useMemo(() => (api.getComponents ? () => api.getComponents!() : null), [api]);
  const loadComponent = useMemo(
    () => (api.getComponent ? (id: string) => api.getComponent!(id) : () => Promise.reject(new Error("this server has no /api/components"))),
    [api],
  );
  /** A call site to select once the app is back on the canvas (it was showing a component). */
  const pendingSite = useRef<SelectSrcMessage | null>(null);
  const canvasUrl = appUrl && componentView ? (harnessUrl(appUrl, componentView) ?? appUrl) : appUrl;
  // Frames that mount because the layout changed (Breakpoints on/off, #263) open on the page
  // the designer is on (#264), not the app's first page. Read once per layout: later
  // navigation happens inside the frames, without reloading them.
  // Data states (#291): choosing one reloads every frame on the current route with its parameter.
  const frameUrl = useMemo(() => {
    let cur = routeRef.current;
    const decl = dataStatesRef.current;
    if (!canvasUrl || componentView) return canvasUrl;
    if (decl) cur = withDataState(cur ?? routeOf(canvasUrl) ?? "/", decl.query, dataState);
    if (!cur) return canvasUrl;
    try {
      return new URL(cur, canvasUrl).toString();
    } catch {
      return canvasUrl;
    }
  }, [canvasUrl, bpOn, dataState]);
  // Ink v8 focus on the canvas: the screen's live frame there is this editor's frame. Take it over (it loaded long
  // ago, so ask it to say `inspa:ready` again), and hand it back clean (nothing selected, the overlay off) on leaving.
  const hostFrame = host?.frame ?? null;
  const hosted = !!hostFrame && !bpOn;
  useLayoutEffect(() => {
    if (!hostFrame || bpOn) return;
    iframeRef.current = hostFrame;
    // The frame takes the pointer the moment it is focused, before the editor has heard it say ready (that waits for
    // the app's origin): put its overlay in the editor's mode now, so a click there selects instead of reaching the
    // app (a theme toggle, a link) as it would with the overlay still off.
    hostFrame.contentWindow?.postMessage(modeMessage(modeRef.current), "*");
    return () => {
      const win = hostFrame.contentWindow;
      win?.postMessage({ type: "inspa:clear", version: PROTOCOL_VERSION }, "*");
      win?.postMessage({ type: "inspa:mode", version: PROTOCOL_VERSION, mode: "off" }, "*");
      if (iframeRef.current === hostFrame) iframeRef.current = null;
    };
  }, [hostFrame, bpOn]);
  // Once the editor listens to the app (its origin is known), ask the frame to introduce itself.
  useEffect(() => {
    if (hostFrame && !bpOn && appOrigin) hostFrame.contentWindow?.postMessage({ type: "inspa:announce", version: PROTOCOL_VERSION }, appOrigin);
  }, [hostFrame, bpOn, appOrigin]);
  const onHostSrcRef = useRef(onHostSrc);
  onHostSrcRef.current = onHostSrc;
  // The frame is the canvas screen's, already on its page (with its data state): the page the editor first works out
  // for it is not sent (that reloaded it). Only a page the editor moves it to later (a data state, a component) is.
  const hostedFirst = useRef<{ frame: HTMLIFrameElement; url: string; moved: boolean } | null>(null);
  useEffect(() => {
    if (!hosted || !hostFrame || !frameUrl) return;
    const first = hostedFirst.current;
    if (first?.frame !== hostFrame) {
      hostedFirst.current = { frame: hostFrame, url: frameUrl, moved: false };
      return;
    }
    if (!first.moved && frameUrl === first.url) return;
    first.moved = true;
    onHostSrcRef.current?.(frameUrl);
  }, [hosted, hostFrame, frameUrl]);
  const showComponent = useCallback((v: ComponentView | null) => {
    setComponentView((cur) => (cur?.name === v?.name && cur?.file === v?.file ? cur : v));
  }, []);
  // A different page on the canvas: the old selection is gone.
  useEffect(() => {
    setSelection(null);
    setMulti([]);
    setSelectedNodes([]);
    setSelectionLost(false);
  }, [canvasUrl]);
  /** Select a call site; with `srcs`, every instance of those call sites (the Library's Find instances, #338). */
  const selectSite = (src: string, srcs?: string[]) => {
    setMissingSite(null);
    const msg: SelectSrcMessage = { type: "inspa:select-src", version: PROTOCOL_VERSION, src, ...(srcs ? { srcs } : {}) };
    if (componentView) {
      // Call sites live in the app's pages: go back to the app, then select it once it's ready.
      pendingSite.current = msg;
      setComponentView(null);
      return;
    }
    send(msg);
  };
  // Library (#338): "Show in library" for the selected component.
  const [libraryFocus, setLibraryFocus] = useState<{ name: string; file: string; n: number } | null>(null);
  const tokensUi = useTokens({ api, send, canvasUrl, refreshSession, forcedProps, showLeft, themes: themesUi });
  const {
    tokenFocus,
    setTokenFocus,
    tokenUsage,
    whereUsed,
    selectTokenUses,
    loadTokenRefs,
    setTokensRev,
    loadTokens,
    previewToken,
    keepToken,
    planTokenRename,
    renameToken,
    addToken,
    inspectorTokens,
  } = tokensUi;

  const clipboard = useStyleClipboard({
    selection,
    multi,
    multiOn,
    computed,
    pending,
    pendingDesign,
    pendingDesignRef,
    setPendingDesign,
    setInspectorOwned,
    editState,
    inspectorTokens,
    showRight,
  });
  const { styleClip, setPaste, clipNote, selectedKeys, pasteNow, siteLabel, copyStyleNow, pasteStyleNow, isPasteChecked, togglePaste, pasteSuggestion } =
    clipboard;

  const insert = useInsert({ api, pending, historyBusy, send, broadcast, routeField, runEdit, rightTab: () => viewApi.getState().rightTab, landing });
  const { inserting, beginInsert, cancelInsert, selectInserted, insertSelectRef } = insert;
  // Component proposals (Ink's Scratch rule): the "proposed <Name>" outlines on the screen, and Make component's proposals.
  const proposalMarkers = useProposalMarkers({ api, broadcast, sendTo, componentView: !!componentView });
  const structure = useStructureEdits({
    api,
    pending,
    historyBusy,
    editingRef,
    selection,
    selectionRef,
    multi,
    multiOn,
    shared,
    componentView,
    catalog,
    setCatalog,
    routeField,
    send,
    clearSelection,
    deletedRef,
    selectInserted,
    setStructureNote,
    landing,
    onProposal: (p) => {
      proposalMarkers.refresh();
      onProposal?.(p);
    },
  });
  const { createLabel, canCreateComponent, openCreateComponent, wrapTarget, detachNow } = structure;
  const swapTools = useSwapTools({ api, selection, multiOn, componentView });
  const { swapOpen, setSwapOpen, imageOpen, setImageOpen, swapTarget, canSwap, imageTarget, canReplaceImage } = swapTools;
  // Reset element to session start (#470): the selected element (at its call site), back to how the session found it.
  const settingsUi = useSettingsSheet(api); // Settings (#524): provider and models
  const revertEl = useRevertElement({
    target: swapTarget && !componentView ? swapTarget.src : null,
    info: api.revertElementInfo,
    revert: api.revertElement,
    stamp: session ? `${session.id}:${session.cur}:${session.steps.length}` : "",
    busy: pending,
    route: routeField,
    onApplied: (res) => {
      setUndoNote(null);
      setEdit({ kind: "done", summary: res.message, files: res.files, diffs: parseDiffs(res.diffs) });
      setUndoable(res.files.length > 0 && !!api.undo);
      setChain((c) => [...c, res.message]);
      setHistoryNote(null);
      void refreshSession();
    },
    onError: (message, reason) => setEdit({ kind: "error", message, ...(reason ? { reason } : {}) }),
  });
  // Icon picker (#473): the selected element at its call site, when it is (or directly wraps) one of the repo's icons.
  const iconSwap = useIconSwap({
    target: swapTarget && !componentView ? swapTarget.src : null,
    api,
    stamp: session ? `${session.id}:${session.cur}:${session.steps.length}` : "",
    busy: pending,
    route: routeField,
    onApplied: (res) => {
      setUndoNote(null);
      setEdit({ kind: "done", summary: res.message, files: res.files, diffs: parseDiffs(res.diffs) });
      setAnchor(res.src);
      setUndoable(res.files.length > 0 && !!api.undo);
      setChain((c) => [...c, res.message]);
      setHistoryNote(null);
      void refreshSession();
    },
  });

  const instanceProps = useInstanceProps({ api, selection, shared, multiOn, scope, pending, session, routeField, loadComponent, landing });
  const { propsVersion, readProps, setProp, linkTo, usageDetail, usagesFor } = instanceProps;

  // Font library (#341): the Inspector's Add font…, when the server has /api/fonts.
  const fontApi = useMemo(
    () => (api.searchFonts && api.addFont ? { search: (q: string) => api.searchFonts!(q), add: (req: AddFontRequest) => api.addFont!(req) } : null),
    [api],
  );
  // Direct write (#1373): what the composer's text would write itself on the selected element, shown
  // as a chip before sending. Only for a single edit on one element, at rest, written where it is.
  // Agent only (#1493): the selected element has no direct-write path; said in the composer before typing.
  const agentOnly = useAgentOnly(api, selection && !multiOn ? selection.src : null, pending);
  // #149: the top bar's Edited badge (the Design tab's footer, `<WriteFooter>`, says where an edit on it is written).
  const edited = !multiOn && selectionEdited(session, selection);
  const directPlan = useDirectPlan({
    text: prompt,
    on:
      !!selection &&
      !multiOn &&
      !pending &&
      !rerunOf &&
      optionCount === 1 &&
      !planOn &&
      !hasDrawing &&
      !attached.length &&
      !stressText &&
      !agentOnly &&
      !forcedState &&
      !(selection.usage && scope !== "component") &&
      !(scopeBp && sizeScope === "below") &&
      (tailwind ? !!api.tailwindEdit : !!api.styleEdit),
    element: selection,
    style: selection ? computed[groupKey(selection)] : undefined,
    after: chain[chain.length - 1],
    loadTokens: inspectorTokens,
  });
  const tidyUi = useTidy({ multiOn, multi, inspectorTokens, selectedNodes, layerTree, computed, selectedKeys, pending, stressRef, runEdit, sessionId });
  const { tidyOk, tidyIn, tidyToken, setTidyPick, tidyUp } = tidyUi;

  const mentions = useMentions({ loadTokens, catalog, sessionId, prompt, setPrompt, inputRef, historyAt, caretAfter });
  const { mention, setMention, mentionActive, setMentionActive, mentionTokens, mentionItems, syncMention, pickMention, mentionKey } = mentions;

  // Insert a token reference at the caret (or the end), keeping the caret after it.
  const pickToken = (ref: string) => {
    const el = inputRef.current;
    const start = el && document.activeElement === el ? (el.selectionStart ?? prompt.length) : prompt.length;
    const end = el && document.activeElement === el ? (el.selectionEnd ?? start) : start;
    const { value, caret } = insertAt(prompt, ref, start, end);
    caretAfter.current = { value, at: caret };
    setPrompt(value);
  };

  const cancelEdit = () => {
    void api.cancelEdit?.().catch(() => {});
  };
  /** Stop (#733): with prompts queued, ask first whether they still run afterwards. */
  const requestStop = () => {
    if (queue.length) setStopAsk(true);
    else cancelEdit();
  };
  const answerStop = (choice: "keep" | "drop" | "back") => {
    setStopAsk(false);
    if (choice === "back") return;
    if (choice === "drop") setQueue([]);
    cancelEdit();
  };
  // Nothing is running: the stop question has nothing left to stop.
  useEffect(() => {
    if (!pending) setStopAsk(false);
  }, [pending]);
  // Queued edits (#733): when the running edit ends (and no History move or variants run), start the next.
  const runQueued = useRef<(item: QueuedEdit) => void>(() => {});
  runQueued.current = (item) => {
    setUndoable(false);
    setUndoNote(null);
    void runEdit(item.selection, item.prompt, undefined, item.images ?? []);
  };
  // The stop question holds the queue: this runs again when it is answered, as an effect with `stopAsk` in its deps.
  useViewEffect((s) => !s.stopAsk, () => {
    if (pending || historyBusy || variantsRunning || editingRef.current) return;
    const t = takeNext(queue);
    if (!t) return;
    setQueue(t.rest);
    runQueued.current(t.next);
  }, [pending, historyBusy, variantsRunning, queue]);

  const boardShown = view === "board" && board.kind !== "none";
  boardShownRef.current = boardShown;
  boardEsc.current = boardShown && !compare && !handoffOpen && !sessionsOpen && !stepDiff;
  /** The live app at the designer's route: the board's Original tile and "Compare with original" (#336). */
  const originalUrl = useMemo(() => {
    if (!appUrl || !route) return appUrl ?? null;
    try {
      return new URL(route, appUrl).href;
    } catch {
      return appUrl;
    }
  }, [appUrl, route]);
  const boardCount =
    board.kind === "ready" ? board.variants.length : board.kind === "plan" ? board.directions.length : board.kind === "pending" ? board.branches.length : 0;

  useWorkspaceKeys({
    toggleSelect: () => appUrl && chooseMode(modeRef.current === "edit" ? "off" : "edit"),
    toggleLeft: () => setLeftCollapsed((c) => !c),
    toggleRight: () => setRightCollapsed((c) => !c),
  });

  const compareMainUi = useCompareMain({ api, bpOn, componentView });
  const { compareMain, compareView, setCompareView, compareOpacity, setCompareOpacity, compareDiff, setCompareDiff, compareBlocked, compareOn, toggleCompare } =
    compareMainUi;
  const sessionWindow = useCallback(() => iframeRef.current?.contentWindow ?? null, []);
  // Mock overlay (#485): the designer's reference image over the canvas, per route; view only.
  const mockOverlay = useMockOverlay(route, { breakpoints: bpOn, compare: compareOn, componentView: !!componentView });
  // Command palette and shortcuts (#270).
  const mac = useMemo(() => isMac(), []);
  const handOff = () => (board.kind === "ready" ? setView("board") : setHandoffOpen(true));
  const canHandOff = board.kind === "ready" || canHandoffSession;
  const sendPrompt = () => {
    if (!canSubmit) return;
    if (promptForm.current) promptForm.current.requestSubmit();
    else void onSubmit({ preventDefault() {} } as FormEvent);
    showRight("prompt");
  };
  /**
   * Direct write (#1373): send the composer's prompt to the agent even when it reads as a plain
   * request Inspa would write itself. ⌘/Ctrl+Enter runs it; the omnibar's Tab should call it too.
   */
  const sendToAgent = () => {
    if (!canSubmit) return;
    forceAgent.current = true;
    sendPrompt();
  };
  /**
   * Select matching (#445): every element on this page from the selection's source line (e.g. all
   * rows of a `.map`); invoked again on that result, every instance of the component.
   */
  const selectMatching = (): boolean => {
    if (!selection || !appUrl) return false;
    const again = matching && matching.seed === groupKey(selection) && matching.scope === "line";
    send({ type: "inspa:select-matching", version: PROTOCOL_VERSION, scope: again ? "component" : "line" });
    return true;
  };
  /** The shortcuts this file still handles itself; feature hooks bring their own (app/dispatch.ts). */
  const coreShortcuts = {
    activity: () => {
      setActivityOpen((o) => !o);
      return true;
    },
    "select-matching": () => {
      return selectMatching();
    },
    "toggle-hidden": () => {
      return toggleSelectionHidden();
    },
    palette: () => {
      perfMark("inspa:palette-key"); // speed budget (#742): ⌘K → palette shown
      setOverlayUi((o) => (o === "palette" ? null : "palette"));
      return true;
    },
    cheatsheet: () => {
      setOverlayUi((o) => (o === "cheatsheet" ? null : "cheatsheet"));
      return true;
    },
    undo: () => {
      if (draw.on) {
        draw.undo(); // Draw on the page (#734): undo the last mark while drawing
        return true;
      }
      tryUndo();
      return true;
    },
    redo: () => {
      if (draw.on) {
        draw.redo();
        return true;
      }
      tryRedo();
      return true;
    },
    draw: () => {
      if (!canDraw && !draw.on) return false;
      draw.toggle();
      return true;
    },
    frame: () => {
      // Focused on the canvas, F is full screen (focusFull.ts) instead of a new frame on the canvas.
      if (onFull && hosted) {
        onFull(!full);
        return true;
      }
      if (!onCanvasAction) return false;
      onCanvasAction("draft");
      return true;
    },
    "sketch-4": () => {
      if (!draw.on) return false;
      draw.setTool("note");
      return true;
    },
    send: () => {
      if (!canSubmit) return false;
      sendToAgent(); // ⌘/Ctrl+Enter always asks the agent (#1373)
      return true;
    },
  } satisfies ShortcutHandlers;
  // Ink v8: while sketching, 1–3 pick the pen, box and arrow instead of a viewport (4 is the note).
  const SKETCH_KEYS: Partial<Record<ShortcutId, "pen" | "box" | "arrow">> = { "viewport-1": "pen", "viewport-2": "box", "viewport-3": "arrow" };
  const runShortcut = (id: ShortcutId): boolean => {
    const sketch = draw.on ? SKETCH_KEYS[id] : undefined;
    if (sketch) {
      draw.setTool(sketch);
      return true;
    }
    return runShortcutHandler(shortcutHandlers, id);
  };
  // An open menu takes every shortcut but its own toggles.
  keyRef.current = useShortcuts((id) => (!menuOpen() || id === "palette" || id === "cheatsheet" ? runShortcut(id) : false));
  // The catalog, for "open a component", once the palette first opens.
  // Also once something is selected: "Show in library" needs to know the components (#338).
  useViewEffect((s) => (s.menu === "palette" || hasSelection) && !catalog && !!loadComponents, () => {
    let live = true;
    loadComponents!().then(
      (list) => live && setCatalog(list),
      () => live && setCatalog([]),
    );
    return () => {
      live = false;
    };
  }, [catalog, loadComponents, hasSelection]);
  const notesUi = useNotes({
    api,
    sessionId,
    handoffOpen,
    appUrl,
    componentView,
    route,
    routeField,
    send,
    sendTo,
    broadcast,
    mode,
    chooseMode,
    showRight,
    selection,
    multiOn,
    openRoute,
    selectSite,
    onTask: (text) => {
      setPrompt(text);
      requestAnimationFrame(() => inputRef.current?.focus());
    },
  });
  const { notes, notesApi, noteTool, noteToolOn, toggleNoteTool, setNoteDraft, notesSection } = notesUi;

  const eyedropperUi = useEyedropper({ appUrl, selection, setInspected, showRight });
  const { eyedropper, setEyedropper, toggleEyedropper, takeEyedropperPick } = eyedropperUi;
  /** The palette context fields this file still supplies itself; feature hooks bring their own (app/dispatch.ts). */
  const coreCommands = {
    pending,
    hasApp: !!appUrl,
    revertCommand: revertEl.command,
    settingsCommand: settingsUi.command,
    iconSwapCommand: iconSwap.command,
    hasSelection: !!selection,
    mockOverlayOn: mockOverlay.on,
    canMockOverlay: !!appUrl && (mockOverlay.on || !mockOverlay.blocked),
    toggleMockOverlay: () => mockOverlay.toggle(!mockOverlay.on),
    canSubmit,
    send: sendPrompt,
    clearSelection: () => clearSelection(),
    matchingAgain: !!(matching && selection && matching.seed === groupKey(selection) && matching.scope === "line"),
    selectMatching: () => void selectMatching(),
    selectionHidden,
    toggleHidden: () => void toggleSelectionHidden(),
    canDraw,
    drawOn: draw.on,
    toggleDraw: draw.toggle,
    canHandOff,
    handOff,
    catalog,
    openComponent: (c) => {
      showLeft("components");
      showComponent({ name: c.name, file: c.file });
    },
    openCheatsheet: () => setOverlayUi("cheatsheet"),
  } satisfies Partial<AppCommandContext>;

  // Simple names the selection plainly here too (#31: "Stat card"), as the chip and the Inspector do.
  const selectionLabel = multiOn ? `${multi.length} elements` : target ? selectionName(target, filePaths) : undefined;
  const omnibar = useOmnibar({
    session,
    componentView,
    route,
    selectionLabel,
    target,
    multiOn,
    layerTree,
    multiBlocked,
    variantsRunning,
    stressText,
    pending,
    queueing,
    submitPrompt,
    setRightCollapsed,
    setPrompt,
    thread,
  });
  const { omniChips, omniBlocked, askFromOmnibar, recentPrompts } = omnibar;
  // The composer's screen-level send (nothing selected): the omnibar's screen ask; the text stays when it can't run yet.
  askScreenRef.current = (text: string) => {
    const blocked = omniBlocked("screen", 1);
    askFromOmnibar({ text, level: "screen", options: 1 });
    if (!blocked) setPrompt("");
  };
  const ticketDraft = useTicketDraft({
    api,
    tickets,
    selection,
    viewport,
    iframeRef,
    route,
    theme,
    dataState,
    session,
    singleCanvas,
    routeField,
    view,
  });
  const { setCheckItems, openTicket, verbKeysOn } = ticketDraft;
  const verbWheel = useVerbWheel({
    selection,
    multiOn,
    selectedNode,
    selectNode,
    view,
    setOverlayUi,
    openTicket,
    verbKeysOn,
    setNoteDraft,
    noteToolOn,
    showRight,
    showComponent,
    onCanvas,
    variantsRunning,
    stressText,
    pending,
    queueing,
    componentView,
    appUrl,
    route,
  });
  const { omni, setOmni, checkOpenRequest, wheel } = verbWheel;
  wheelRef.current = { hold: (at, hint) => verbKeysOn() && wheel.hold(at, hint), release: wheel.release };

  // Instance vs component (#118): applies to prompts and to the Inspector's changes alike.
  const scopeChoice = multiOn ? (
    <MultiScopeChoice all={multi} scope={multiByComponent ? "components" : "instances"} usesBy={multiUses} disabled={pending} onChange={setMultiScope} />
  ) : shared?.usage ? (
    <fieldset className="ip-scope" data-testid="scope-choice" disabled={pending}>
      <legend className="ip-scope-legend">Edit</legend>
      <label className="ip-scope-option" title={shared.usage}>
        <input type="radio" name="ip-scope" value="instance" checked={scope === "instance"} onChange={() => setScope("instance")} />
        <span className="ip-scope-word">This </span>
        <span className="ip-scope-cap">instance</span> <span className="ip-scope-where">({shortLocation(shared.usage)})</span>
      </label>
      <label className="ip-scope-option" title={shared.src}>
        <input type="radio" name="ip-scope" value="component" checked={scope === "component"} onChange={() => setScope("component")} />
        <span className="ip-scope-word">The </span>
        <code>{`<${shared.component}>`}</code>
        <span className="ip-scope-word"> component</span>
        {uses !== undefined && <span className="ip-scope-uses"> ({usesLabel(uses)})</span>}
      </label>
      {/* The right panel's toggle is short ("Instance | <Navbar>"): this line says what the choice changes. */}
      <span className="ip-scope-hint" aria-hidden="true">
        {scope === "component" ? (
          <>
            Every use of <code>{`<${shared.component}>`}</code>
            {uses !== undefined && ` · ${uses} use${uses === 1 ? "" : "s"}`}
          </>
        ) : (
          <>Only this use · {shortLocation(shared.usage)}</>
        )}
      </span>
    </fieldset>
  ) : null;

  // Contrast guardrail (#281): the edited element's contrast before the edit vs now.
  const contrastRegression = edit.kind === "done" && edit.files.length > 0 && selection ? regression(editA11y, a11y[groupKey(selection)]) : null;

  // The last edit's files and diffs: under the prompt, and under the Inspector after Apply styles.
  const editResult = (
    <>
      <EditResult outcome={edit.kind === "done" ? edit : null} anchor={anchor} contrast={contrastRegression} />
      {edit.kind === "done" && edit.files.length > 0 && api.sessionShots && (
        <div className="ip-compare-open">
          <button type="button" data-testid="compare-step" onClick={() => void openCompare("step")}>
            Compare before / after
          </button>
          {chain.length > 1 && (
            <button type="button" data-testid="compare-session" onClick={() => void openCompare("session")}>
              Compare session
            </button>
          )}
        </div>
      )}
    </>
  );

  // The design check for the screen (ui-revamp §10.5): off-system values this session's landed changes added.
  // Parallel multi-select (#1367): a file's call failed and the others landed. Keep them (the step
  // stays), or discard all: undo the step (or drop it, when later steps follow it).
  const keepPartial = (e: ThreadEntry) => dispatchThread({ type: "partial-kept", id: e.id });
  const discardPartial = (e: ThreadEntry) => {
    const move = rerunMove(e, session?.cur);
    if (sessionApi && move) void moveSession(move.action, move.action === "drop" ? move.n : undefined);
    else if (!sessionApi) void undoEdit();
  };
  const checked = thread.entries.filter((e) => e.step !== undefined && !e.undone && e.findings);
  const checkOff = checked.reduce((n, e) => n + (e.findings ?? []).filter((f) => !isClientBoundary(f)).length, 0);
  const designCheck = checked.length ? { off: checkOff } : null;
  // Changes is one timeline (#1345): a finished prompt is drawn inside the row of the step it made,
  // so the thread above the steps keeps only what has no step yet (running, failed, stopped, replaced).
  const stepEntry = new Map<number, ThreadEntry>();
  if (sessionApi && session) {
    const live = new Set(session.steps.map((st) => st.n));
    for (const e of thread.entries) {
      if (e.step !== undefined && e.status === "done" && !e.replacedBy && live.has(e.step)) stepEntry.set(e.step, e);
    }
  }
  const inRow = new Set([...stepEntry.values()].map((e) => e.id));
  const changeDetail = (n: number) => {
    const e = stepEntry.get(n);
    return e ? (
      <ThreadEntryItem
        e={e}
        compact
        busy={pending || historyBusy}
        onRetry={retry}
        onEditRerun={editAndRerun}
        onKeepPartial={keepPartial}
        onDiscardPartial={discardPartial}
      />
    ) : null;
  };
  const threadView = (
    <ViewSlice select={(s) => s.stopAsk}>
      {(stopAsk) => (
        <ThreadView
          entries={thread.entries.filter((e) => !inRow.has(e.id))}
          busy={pending || historyBusy}
          {...(api.cancelEdit ? { onStop: requestStop } : {})}
          onRetry={retry}
          onEditRerun={editAndRerun}
          onKeepPartial={keepPartial}
          onDiscardPartial={discardPartial}
          queued={queue.map((q) => ({ ...q, wait: waitReason(queue, q.id, runningSel) }))}
          onRemoveQueued={(id) => setQueue((q) => removeQueued(q, id))}
          onMoveQueued={(id, dir) => setQueue((q) => moveQueued(q, id, dir))}
          {...(stopAsk ? { stopAsk: { count: queue.length, onAnswer: answerStop } } : {})}
          {...(api.sessionDiff ? { onViewDiff: (n: number) => void viewStepDiff(n) } : {})}
        />
      )}
    </ViewSlice>
  );

  // Ink v8: what the selection is and how far an edit reaches sit at the top of the Design tab, as in the design;
  // the dock's composer stays one line.
  const land = useLand(session);
  const selectionHead = target ? (
    <div className="ip-design-scope" data-testid="design-scope">
      {/* Ink v8: the selection heads the Design tab (its name opens the elements around it), then its file:line. */}
      {!multiOn && selection && (
        <div className="ip-design-head">
          <Menu
            label="Selection"
            testId="crumb-selection"
            triggerClass="ip-design-name"
            title="The elements around it"
            closeOnSelect
            value={
              <>
                <Icon name="component" />
                <span>{selectionLabel}</span>
              </>
            }
          >
            <span id="ip-path-slot" className="ip-path-slot" />
          </Menu>
          {filePaths && (
            <span className="ip-design-src" data-testid="design-src">
              {selection.src.replace(/:(\d+):\d+$/, ":$1")}
            </span>
          )}
          {/* Scope chip (#237): the breakpoint and theme an edit here is made at. */}
          <ScopeChip scope={scopeBp ? sizeScope : "all"} breakpoint={scopeBp} theme={theme} simple={!filePaths} loadTokens={loadTokens} />
        </div>
      )}
      {matchingNote(matching, multiOn ? multi.length : 1) && (
        <span className="ip-matching-note" role="status" data-testid="matching-note">
          {matchingNote(matching, multiOn ? multi.length : 1)}
        </span>
      )}
      {!multiOn && usageNote(target) && (
        <span className="ip-matching-note" role="note" data-testid="usage-note">
          {usageNote(target)}
        </span>
      )}
      {scopeChoice}
    </div>
  ) : null;
  const libraryEntry = selection && !multiOn ? libraryMatch(selection, catalog ?? []) : undefined;
  // Ink v8: a running edit is the strip above the dock (the step, the time, what waits, Cancel); the composer carries the comet.
  const runStrip = pending ? (
    <RunStrip
      step={edit.kind === "pending" && edit.progress ? edit.progress : "Starting…"}
      queued={queue.length}
      onCancel={!variantsRunning && api.cancelEdit ? requestStop : undefined}
    />
  ) : null;
  const composer = (
    <>
      <form
        className="ip-promptbar"
        onSubmit={onSubmit}
        ref={promptForm}
        onDragOver={(ev) => {
          if (Array.from(ev.dataTransfer?.types ?? []).includes("Files")) ev.preventDefault();
        }}
        onDrop={onPromptDrop}
      >
        {target && multiOn ? (
          <div className="ip-multi" data-testid="selection-multi">
            <span className="ip-chip" data-testid="selection-chip" title="Shift-click to add or remove elements; Esc clears">
              <span className="ip-chip-text">{multiChipLabel(multi, !!matching)}</span>
              <button type="button" className="ip-chip-x" aria-label="Clear selection" onClick={clearSelection}>
                ×
              </button>
            </span>
            <ul className="ip-multi-list" data-testid="selection-list">
              {multi.map((s, i) => (
                <li key={`${groupKey(s)}#${i}`} title={s.label}>
                  {multiItemLabel(s)}
                </li>
              ))}
            </ul>
          </div>
        ) : target ? (
          <div className="ip-composer-head">
            <span
              className="ip-chip"
              data-testid="selection-chip"
              title={filePaths ? `${target.label} (double-click its text in the app to edit it)` : "Double-click its text in the app to edit it"}
            >
              <span className="ip-chip-text">{chipLabel(target, filePaths)}</span>
              <button type="button" className="ip-chip-x" aria-label="Clear selection" onClick={clearSelection}>
                ×
              </button>
            </span>
            {(libraryEntry || (api.createComponent && createLabel)) && (
              <Menu label="More for this element" testId="chip-more" plain align="end" closeOnSelect triggerClass="ip-icon-btn" value={<Icon name="more" />}>
                {libraryEntry && (
                  <button
                    type="button"
                    className="ip-link-btn ip-show-in-library"
                    onClick={() => {
                      showLeft("library");
                      setLibraryFocus((cur) => ({ name: libraryEntry.name, file: libraryEntry.file, n: (cur?.n ?? 0) + 1 }));
                    }}
                  >
                    Show in library
                  </button>
                )}
                {api.createComponent && createLabel && (
                  <button type="button" className="ip-link-btn ip-create-component-btn" disabled={!canCreateComponent} onClick={openCreateComponent}>
                    Create component…
                  </button>
                )}
              </Menu>
            )}
          </div>
        ) : (
          <span className={`ip-chip ip-chip--empty${selectionLost ? " ip-chip--lost" : ""}`} data-testid="selection-chip">
            {selectionLost ? SELECTION_LOST_HINT : "Click an element in your app"}
          </span>
        )}
        <div className="ip-composer-card" data-running={pending || undefined}>
          <PromptInput
            ref={inputRef}
            className="ip-input"
            aria-label="Describe the change"
            // Simple spells the selection plainly here too, the same as the element chip beside it ("Change Status pill").
            placeholder={
              multiOn
                ? `Change ${multi.length} elements`
                : target
                  ? `Change ${!filePaths ? selectionName(target, false) : target.usageOf ? target.usageOf.component : `<${target.component}>`}`
                  : "Describe the change…"
            }
            value={prompt}
            // Perf: the field shows each key itself; the editor re-renders for the prompt in a transition (PromptInput.tsx).
            onText={setPrompt}
            onChange={(e) => {
              historyAt.current = null;
              syncMention(e.target.value, e.target.selectionStart);
            }}
            onSelect={(e) => syncMention(e.currentTarget.value, e.currentTarget.selectionStart)}
            onBlur={() => setMention(null)}
            onKeyDown={onPromptKey}
            onPaste={onPromptPaste}
            disabled={(!selection && !rerunOf && !hasDrawing) || (pending && !queueing)}
            aria-autocomplete="list"
            {...(mention && mentionItems.length
              ? { "aria-controls": MENTION_LIST_ID, "aria-activedescendant": mentionOptionId(Math.min(mentionActive, mentionItems.length - 1)) }
              : {})}
          />
          {mention && (!pending || queueing) && (
            <MentionPopup
              items={mentionItems}
              active={Math.min(mentionActive, Math.max(0, mentionItems.length - 1))}
              loading={!mentionTokens || !catalog}
              onPick={pickMention}
              onHover={setMentionActive}
            />
          )}
          <Recipes
            recipes={recipes}
            prompt={prompt}
            onPick={pickRecipe}
            {...(saveRecipe ? { onSave: saveRecipe } : {})}
            disabled={pending}
            level={selection ? "element" : "screen"}
          />
          {directPlan && <DirectChip plan={directPlan} mac={mac} />}
          {agentOnly && !directPlan && <AgentOnlyLabel why={agentOnly.why} />}
          {hasDrawing && !rerunOf && (
            <div className="ip-refining ip-draw-chip" data-testid="draw-chip" title="The marks and an annotated screenshot go with this prompt">
              <span className="ip-refining-label">Drawing:</span> <span className="ip-refining-prompt">{drawingChip(draw.targets, draw.marks.length)}</span>
              <button type="button" className="ip-chip-x" aria-label="Clear the drawing" onClick={draw.clear} disabled={pending}>
                ×
              </button>
            </div>
          )}
          <div className="ip-attach">
            {figmaLink && (
              <span
                className="ip-figma-chip"
                data-testid="figma-chip"
                title="The agent reads this frame through your project's Figma MCP server if one is set up, otherwise from an image of it you attach"
              >
                Figma frame {figmaLink.nodeId ?? figmaLink.fileKey}
                {attached.length === 0 && <span className="ip-figma-hint"> · attach a PNG of it if your agent has no Figma MCP server</span>}
              </span>
            )}
            {attached.length > 0 && (
              <ul className="ip-thumbs" data-testid="composer-images" aria-label="Attached images">
                {attached.map((img, i) => (
                  <li key={i} className="ip-thumb">
                    {img.src ? <img src={img.src} alt={img.name ?? `Attached image ${i + 1}`} /> : <span>?</span>}
                    <button
                      type="button"
                      className="ip-thumb-x"
                      aria-label={`Remove image ${i + 1}`}
                      onClick={() => setAttached((a) => a.filter((_, j) => j !== i))}
                      disabled={pending && !queueing}
                    >
                      ×
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <input
              ref={fileRef}
              type="file"
              hidden
              accept={IMAGE_TYPES.join(",")}
              multiple
              data-testid="image-picker"
              onChange={(ev) => {
                void attachFiles(imageFiles(ev.target.files));
                ev.target.value = "";
              }}
            />
            {imageNote && (
              <span className="ip-attach-note" role="alert" data-testid="image-note">
                {imageNote}
              </span>
            )}
          </div>
          {rerunOf && (
            <div className="ip-refining" data-testid="rerun-chip" title="Submitting replaces that prompt's step">
              <span className="ip-refining-label">Rerunning:</span> <span className="ip-refining-prompt">{rerunOf.prompt}</span>
              {rerunOf.step !== undefined && <span className="ip-refining-count"> (replaces step {rerunOf.step})</span>}
              <button
                type="button"
                className="ip-chip-x"
                aria-label="Cancel rerun"
                onClick={() => {
                  setRerunOf(null);
                  setPrompt("");
                  setAttached([]);
                }}
                disabled={pending}
              >
                ×
              </button>
            </div>
          )}
          <div className="ip-promptrow">
            {/* Ink v8: the rarer ways to ask live in one menu; the bar is chip, field, scope, ×3, send. */}
            <Menu label="More ways to ask" testId="composer-more" plain align="end" triggerClass="ip-attach-btn" value={<Icon name="more" />}>
              <div className="ip-composer-more">
                <button
                  type="button"
                  className="ip-live-pop-item"
                  onClick={() => fileRef.current?.click()}
                  disabled={(!selection && !rerunOf) || (pending && !queueing) || attached.length >= MAX_IMAGES || optionCount > 1}
                  title={optionCount > 1 ? "Reference images go with single edits" : "Attach a screenshot or mock (PNG, JPEG, WebP), or paste / drop one"}
                >
                  <Icon name="attach" />
                  <span>Add an image</span>
                </button>
                <button
                  type="button"
                  className="ip-live-pop-item"
                  data-testid="mention-btn"
                  title="Mention a component or token (@)"
                  disabled={(!selection && !rerunOf) || (pending && !queueing)}
                  onClick={() => {
                    const el = inputRef.current;
                    const next = `${prompt}${prompt && !/\s$/.test(prompt) ? " " : ""}@`;
                    historyAt.current = null;
                    setPrompt(next);
                    el?.focus();
                    syncMention(next, next.length);
                  }}
                >
                  <Icon name="mention" />
                  <span>Mention a component or token</span>
                </button>
                {api.addAsset && (
                  <button
                    type="button"
                    className="ip-live-pop-item"
                    data-testid="asset-pick"
                    onClick={() => assetPickRef.current?.click()}
                    disabled={pending}
                    title="Add an icon or image to your app's assets folder (or drop one on the canvas)"
                  >
                    <Icon name="image" />
                    <span>Add an asset to your app</span>
                  </button>
                )}
                {variantsClient.planEdit && !rerunOf && (
                  <label className="ip-review" title="The agent proposes a short plan and asks up to 3 questions before it edits anything">
                    <input type="checkbox" checked={planOn} onChange={(e) => setPlanOn(e.target.checked)} disabled={pending} data-testid="plan-toggle" />
                    Plan
                  </label>
                )}
                {optionCount > 1 && variantsClient.plan && !planOn && (
                  <label className="ip-review" title="Plan the directions, let you edit them, then create the options">
                    <input
                      type="checkbox"
                      checked={reviewFirst}
                      onChange={(e) => setReviewFirst(e.target.checked)}
                      disabled={pending}
                      data-testid="review-first"
                    />
                    Review first
                  </label>
                )}
                {variantsClient.previewComponent && previewNames.length > 0 && optionCount === 1 && (
                  <button
                    type="button"
                    className="ip-preview-btn"
                    data-testid="preview-component"
                    title="Run the change in a preview copy and see it across the component's usages before keeping it"
                    disabled={!canPreview}
                    onClick={() => void runPreview()}
                  >
                    Preview across usages
                  </button>
                )}
              </div>
            </Menu>
            <RefSlot slot={controlsMenuRef} />
            <button
              type="button"
              className="ip-x3"
              data-testid="options-x3"
              aria-label="3 options"
              aria-pressed={optionCount > 1}
              data-value={optionCount}
              title={
                multiBlocked
                  ? multiBlocked
                  : promptOptions
                    ? `Set by your prompt: ${optionCount} options`
                    : "Ask for 3 options instead of one edit (Shift+Enter)"
              }
              onClick={() => setOptions(optionCount > 1 ? 1 : 3)}
              disabled={pending || promptOptions !== undefined || !!multiBlocked}
            >
              ×{optionCount > 1 ? optionCount : 3}
            </button>
            <button type="submit" className="ip-submit ip-send" disabled={!canSubmit} title={stressText ? STRESS_TEXT_REASON : undefined}>
              <Icon name="send" />
              <span className="ip-sr-only">
                {pending
                  ? variantsRunning
                    ? "Creating…"
                    : queueing && prompt.trim()
                      ? "Queue"
                      : "Editing…"
                  : planOn && variantsClient.planEdit && !rerunOf
                    ? "Plan"
                    : optionCount > 1
                      ? reviewFirst && variantsClient.plan
                        ? `Plan ${optionCount}`
                        : `Create ${optionCount}`
                      : "Apply"}
              </span>
            </button>
          </div>
        </div>
        {planHint && (
          <div className="ip-plan-hint" role="status" data-testid="plan-suggest">
            <span>{planHint}: let the agent plan it and ask first?</span>{" "}
            <button type="button" className="ip-link-btn" onClick={() => setPlanOn(true)}>
              Plan first
            </button>
          </div>
        )}
        {chain.length > 0 && (
          <div className="ip-refining" data-testid="refining-chip" title="Your next prompt builds on this session's earlier edits">
            <span className="ip-refining-label">Refining:</span> <span className="ip-refining-prompt">{chain[chain.length - 1]}</span>
            {chain.length > 1 && <span className="ip-refining-count"> (+{chain.length - 1} earlier)</span>}
            <button
              type="button"
              className="ip-chip-x"
              aria-label="Start fresh"
              title="Start fresh: the next prompt won't build on earlier edits"
              onClick={() => setChain([])}
              disabled={pending}
            >
              ×
            </button>
          </div>
        )}
        {textSource && !textChoice && (
          <div className="ip-text-note" data-testid="text-source">
            <span className="ip-text-note-msg">
              {"agent" in textSource ? (
                <>
                  <strong>Agent edit:</strong> {textSource.agent}
                </>
              ) : (
                <>
                  Editing text in <code>{textWhere(textSource.info)}</code>
                  {textSource.info.via ? ` (${textSource.info.via})` : ""}
                  {textSource.count > 1 ? ` · used by ${textSource.count} elements` : ""}
                </>
              )}
            </span>
          </div>
        )}
        {textChoice && (
          <div className="ip-text-note" role="group" aria-label="Change shared text" data-testid="text-choice">
            <span className="ip-text-note-msg">
              "{textChoice.before}" is shared
              {textSource && !("agent" in textSource) ? (
                <>
                  {" "}
                  (<code>{textWhere(textSource.info)}</code>)
                </>
              ) : null}
              . Change it to "{textChoice.text}":
            </span>
            <button type="button" onClick={textThisOne} disabled={pending || !target}>
              This one only
            </button>
            <button type="button" onClick={textEverywhere} disabled={pending}>
              Everywhere ({textSource?.count ?? 2})
            </button>
            <button type="button" className="ip-chip-x" aria-label="Cancel" onClick={textCancelChoice}>
              ×
            </button>
          </div>
        )}
        {textNote && (
          <div className="ip-text-note" role="status" data-testid="text-note">
            <span className="ip-text-note-msg">{textNote.message}</span>{" "}
            <button type="button" data-testid="text-note-prompt" onClick={textToPrompt} disabled={!selection || pending}>
              Use the prompt
            </button>
            <button type="button" className="ip-chip-x" aria-label="Dismiss" onClick={() => setTextNote(null)}>
              ×
            </button>
          </div>
        )}
      </form>
      {editPlan && (
        <EditPlanSheet
          key={`${editPlan.prompt}|${editPlan.plan.steps.join("|")}`}
          prompt={editPlan.prompt}
          plan={editPlan.plan}
          n={editPlan.n}
          maxOptions={multiBlocked ? 1 : MAX_OPTIONS}
          busy={pending}
          onRun={(plan, n) => void runEditPlan(plan, n)}
          onCancel={() => setEditPlan(null)}
        />
      )}
    </>
  );
  // The dock's Ask tray (DockAsk.tsx): the omnibar's Ask options over the dock while you write in the composer. On
  // what the composer targets it sends as the composer does (⌘↵ to the agent, ⇧↵ for options); widened to the
  // screen, as the omnibar asks.
  const composerLevel = levelOf(omniChips);
  const composerBlocked = (options: number): string | null =>
    canSubmit && !(options > 1 && multiBlocked)
      ? null
      : options > 1 && multiBlocked
        ? multiBlocked
        : stressText
          ? STRESS_TEXT_REASON
          : variantsRunning
            ? "Options are being created"
            : pending
              ? "Wait for the running change to finish"
              : "Select an element first";
  const dockAsk = (
    <DockAsk
      chips={omniChips}
      text={prompt}
      recent={recentPrompts}
      mac={mac}
      blocked={(level, options) => (level === composerLevel ? composerBlocked(options) : omniBlocked(level, options))}
      onAsk={(level, options) => {
        if (level !== composerLevel) {
          askFromOmnibar({ text: prompt, level, options });
          setPrompt("");
        } else if (options > 1) void submitPrompt({ text: prompt, count: options });
        else sendToAgent();
      }}
      onTicket={(level) => openTicket(prompt, level)}
      onFill={(text) => {
        historyAt.current = null;
        setPrompt(text);
        inputRef.current?.focus();
      }}
    />
  );

  /** A popover's edit landed as a step (swap, replace image/text, colours, labels): show it like any edit. */
  const landEdit = (res: LandedEdit, at?: string) => {
    setUndoNote(null);
    setEdit({ kind: "done", summary: res.message, files: res.files, diffs: parseDiffs(res.diffs) });
    if (at !== undefined) setAnchor(at);
    setUndoable(res.files.length > 0 && !!api.undo);
    if (res.files.length) {
      setChain((c) => [...c, res.message]);
      setHistoryNote(null);
      void refreshSession();
    }
  };
  /** Read the accessible name again once hot reload has landed (Add label). */
  const rereadA11y = () => {
    for (const t of a11yTimers.current) clearTimeout(t);
    a11yTimers.current = [300, 1000, 2500, 5000, 9000].map((ms) => setTimeout(() => send({ type: "inspa:get-a11y", version: PROTOCOL_VERSION }), ms));
  };
  const closeBoard = () => {
    setBoard({ kind: "none" });
    setView("app");
  };
  // Pick (#208, #335): the option is now a step in the working tree, no PR. Back to the app, same
  // selection (the overlay re-finds it after the hot reload), ready to keep going.
  const pickedOption = (_v: VariantInfo, result: Parameters<NonNullable<BoardProps["onContinue"]>>[1]) => {
    closeBoard();
    setEdit({ kind: "idle" });
    setUndoable(false);
    void refreshSession(true);
    setUndoNote(
      `Picked ${result.step.summary ?? "the option"} (step ${result.step.n}${result.noteKept ? ", your note is kept for the PR" : ""}). Keep editing, Undo, or Hand off for the PR.`,
    );
    setRightTab("prompt");
    setRightCollapsed(false);
    requestAnimationFrame(() => inputRef.current?.focus());
  };
  // Focused on the canvas: Pick on an option's frame above the screen (or opening the screen from one) keeps that option
  // the way the board's Pick does: the option's changes land as a step, and the other options go. The Options tab's
  // Pick (#148) is the same.
  const [keeping, setKeeping] = useState(false);
  const keepOption = (letterIn: string): boolean => {
    const b = boardRef.current;
    if (b.kind !== "ready" || keeping) return false;
    const letter = letterIn.toLowerCase();
    const v = b.variants.find((x, i) => (x.letter ?? "abcdefgh"[i] ?? "").toLowerCase() === letter);
    if (!v || !boardClient.continueWith) return false;
    setKeeping(true);
    setOptionsNote(null);
    setEdit({ kind: "pending", progress: `Keeping option ${letter.toUpperCase()}…` });
    boardClient.continueWith(v.id).then(
      (result) => {
        setKeeping(false);
        pickedOption(v, result);
      },
      (err) => {
        setKeeping(false);
        const message = `Couldn't keep option ${letter.toUpperCase()}: ${err instanceof Error ? err.message : String(err)}`;
        setOptionsNote(message);
        setEdit({ kind: "error", message });
      },
    );
    return true;
  };
  const pickWanted = pickRequest ? `${pickRequest.letter}#${pickRequest.n}` : initialPick && optionsOnCanvas ? `${initialPick}#0` : null;
  const pickedFrom = useRef<string | null>(null);
  useEffect(() => {
    if (!pickWanted || pickedFrom.current === pickWanted || board.kind !== "ready" || boardShown) return;
    if (keepOption(pickWanted.split("#")[0]!)) pickedFrom.current = pickWanted;
  }, [pickWanted, board, boardShown]);
  /**
   * The Options tab's **Ask for 3 more like X** (#148): the board's More like this (#444): keep X and replace every
   * other option with a close variation of it. The rows being replaced show Writing… until the answer comes.
   */
  const moreLike = async (letterIn: string) => {
    const b = boardRef.current;
    if (b.kind !== "ready" || moreRun || keeping || !boardClient.regenerate) return;
    const letter = letterIn.toLowerCase();
    const v = b.variants.find((x, i) => (x.letter ?? "abcdefgh"[i] ?? "").toLowerCase() === letter);
    if (!v) return;
    setMoreRun({ base: v.id, ids: b.variants.map((x) => x.id).filter((id) => id !== v.id) });
    setOptionsNote(null);
    try {
      const result = await boardClient.regenerate(v.id, "more");
      const fresh = new Map(result.variants.map((x) => [x.id, x]));
      const cur = boardRef.current;
      // Swap only the options this request replaced, in the board as it is now.
      if (cur.kind === "ready") setBoard({ ...cur, variants: cur.variants.map((x) => (result.replaced[x.id] ? (fresh.get(result.replaced[x.id]!) ?? x) : x)) });
      if (result.failures.length) setOptionsNote(`Some options couldn't be replaced and stay as they were: ${result.failures.join("; ")}`);
    } catch (err) {
      setOptionsNote(`Couldn't make more like ${letter.toUpperCase()}: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setMoreRun(null);
    }
  };
  /** The Options tab's **Discard all options**: the canvas's Discard; the screen stays as it was. */
  const discardOptions = () => {
    closeBoard();
    setOptionsNote(null);
    setRightTab("inspector");
  };
  // The screen in focus on the canvas: its options are frames above it there (a board over the editor has its tiles).
  const optionFrames = optionsOnCanvas ? boardFrames(board) : null;
  const optionsTab = optionFrames ? (
    <OptionsTab
      target={board.kind === "pending" || board.kind === "ready" ? (board.target ?? null) : null}
      prompt={board.kind === "pending" || board.kind === "ready" ? (board.prompt ?? null) : null}
      // While More like this runs, the options it replaces are being written again.
      options={
        moreRun && board.kind === "ready" ? optionFrames.map((o, i) => (moreRun.ids.includes(board.variants[i]!.id) ? { ...o, url: null } : o)) : optionFrames
      }
      {...(optionsView && onOptionsView ? { view: optionsView, onView: onOptionsView } : {})}
      busy={keeping || !!moreRun}
      note={optionsNote}
      onPick={(letter) => void keepOption(letter)}
      {...(boardClient.regenerate ? { onMore: (letter: string) => void moreLike(letter) } : {})}
      onDiscard={discardOptions}
    />
  ) : null;
  const resendMode: FrameReadyHandler = ({ source }) => {
    sendTo(source, modeMessage(modeRef.current));
  };
  const resendForcedState: FrameReadyHandler = ({ source }) => {
    // A reloaded frame forgets the forced state (#265): force it again (it follows the restored selection).
    if (forcedRef.current) sendTo(source, { type: "inspa:force-state", version: PROTOCOL_VERSION, state: forcedRef.current });
  };
  const resendSelection: FrameReadyHandler = ({ source, idx, fromActive }) => {
    if (pendingSite.current && fromActive) {
      sendTo(source, pendingSite.current);
      pendingSite.current = null;
    } else if (idx >= 0 && relayout.current.delete(idx) && selectionRef.current) {
      // The frame is new because the layout changed (#263): keep the selection there too.
      echoes.current.add(idx);
      const sel = selectionRef.current;
      sendTo(source, { type: "inspa:select-src", version: PROTOCOL_VERSION, src: sel.usage ?? sel.src });
    }
  };
  /**
   * Every feature of the editor, as the slices it hands to App (app/dispatch.ts). A new tool: write
   * its hook in app/, call it above, and add it to this list.
   *
   * The order matters for one thing only: a canvas frame that (re)loaded is told things again
   * (`onFrameReady`) in this order, after hello and get-tree. Message types, shortcuts and palette
   * context fields have one owner each (a second one throws here), so their merge doesn't depend on it.
   */
  // Try the loop (Ink v8): each step ticks when it really happens.
  const tourSelected = !!selection,
    tourEdited = edit.kind === "done",
    tourOptions = board.kind === "ready",
    tourDesign = mode === "design";
  const tourNoted = notes.length > 0;
  useEffect(() => {
    if (tourSelected) tour.tick("select");
    if (tourEdited) tour.tick("prompt");
    if (tourOptions) tour.tick("options");
    if (tourDesign) tour.tick("design");
    if (tourNoted) tour.tick("note");
    if (handoffOpen) tour.tick("handoff");
  }, [tourSelected, tourEdited, tourOptions, tourDesign, tourNoted, handoffOpen]);
  // Designer controls (Ink v8): scope, locks, ask before keeping, House rules.
  if (edit !== lastEditRef.current) {
    lastEditRef.current = edit;
    if (edit.kind === "done" && edit.files.length) landedSeq.current += 1;
  }
  const controlsUi = useControls({
    api,
    selectionSrc: selection && !multiOn ? selection.src : null,
    selectionLabel: selection && !multiOn ? (filePaths ? `<${selection.component}>` : selectionName(selection, false)) : null,
    broadcast,
    sendTo,
    componentView: !!componentView,
    landedKey: edit.kind === "done" && edit.files.length ? `landed-${landedSeq.current}` : null,
    onDiscard: undoAny,
    say: setUndoNote,
  });
  // Who else is in the editor (Ink v8 §12.14): where you are, their pointers on this screen.
  const presenceUi = usePresenceFrames({
    route: componentView ? null : route,
    focus: selection && !multiOn ? { src: selection.src, label: `<${selection.component}>` } : null,
    broadcast,
    sendTo,
  });
  controlsMenuRef.current = controlsUi.menu;
  // Ink v8 (one canvas): the element clicked on the overview is selected as the focused frame first loads.
  const pendingSelect = useRef(initialSelect ?? null);
  if (selection && pendingSelect.current) pendingSelect.current = null;
  const selectOnReady: FrameReadyHandler = ({ source }) => {
    const src = pendingSelect.current;
    // Sent on every load until it takes: the first load can be redirected before the page settles.
    if (src) setTimeout(() => pendingSelect.current && sendTo(source, { type: "inspa:select-src", version: PROTOCOL_VERSION, src }), 250);
  };
  const features = [
    { onMessage: coreMessages, shortcuts: coreShortcuts, commands: coreCommands },
    controlsUi,
    { onFrameReady: proposalMarkers.onFrameReady },
    { onAnyFrameMessage: presenceUi.onAnyFrameMessage, onFrameReady: presenceUi.onFrameReady },
    notesUi,
    { onFrameReady: resendMode },
    canvasView,
    canvasTools,
    { onFrameReady: resendForcedState },
    themesUi,
    stress,
    { onFrameReady: resendSelection },
    { onFrameReady: selectOnReady },
    assets,
    clipboard,
    compareMainUi,
    eyedropperUi,
    history,
    insert,
    layers,
    mentions,
    pages,
    panels,
    recipesUi,
    requestsUi,
    shotsUi,
    structure,
    swapTools,
    textEditing,
    ticketDraft,
    tidyUi,
    tokensUi,
    verbWheel,
  ];
  const frameReady = frameReadyHandlers(features);
  const shortcutHandlers: ShortcutHandlers = collectSlices(features, "shortcuts", "shortcut");
  anyFrameHandlers.current = collectSlices(features, "onAnyFrameMessage", "any-frame message");
  messageHandlers.current = collectSlices(features, "onMessage", "message");
  // Palette commands live in palette/*.commands.ts (#527); the features supply their context, and PaletteLayer builds
  // the commands from it while the palette is open.
  const commandContext: AppCommandContext = collectSlices(features, "commands", "palette context field");

  const historyCtl = { session: sessionApi, canUndo, canRedo: !!canRedo, undoing, busy: pending || historyBusy, onUndo: undoAny, onRedo: redoAny };
  // The left panel renders only when what it shows changes (shell/LeftPanel.tsx), so its footer is kept between renders.
  const leftFooter = useMemo(
    () => (
      <>
        <Tour state={tour.state} setState={tour.setState} onWatch={() => setTourDemo(true)} />
        <ViewSlice select={(s) => s.tourDemo}>{(open) => open && <TourDemo onClose={() => setTourDemo(false)} />}</ViewSlice>
      </>
    ),
    [tour.state, tour.setState, setTourDemo],
  );
  // The frame (#895): each region is its own component in shell/; App wires state into them.
  return (
    <Shell
      notices={notices}
      topBar={
        <>
          <ViewSlice select={(s) => s.activityOpen}>
            {(activityOpen) => (
              <TopBar
                activityOpen={activityOpen}
                onCanvas={onCanvas}
                sessionName={session?.name ?? null}
                appUrl={appUrl}
                setup={setup}
                onSessions={api.sessionCards && api.sessionAction ? () => setSessionsOpen(true) : undefined}
                componentView={!!componentView}
                route={route}
                canBack={canBack(nav)}
                canForward={canForward(nav)}
                onBack={goBack}
                onForward={goForward}
                onPages={() => showLeft("pages")}
                selectionLabel={selectionLabel}
                edited={edited}
                project={projectName}
                changeCount={session?.cur ?? 0}
                history={historyCtl}
                boardReady={board.kind === "ready"}
                canHandoffSession={canHandoffSession}
                onHandOff={handOff}
                settings={settingsUi.gear}
                onPalette={() => setOverlayUi("palette")}
                onShortcuts={() => setOverlayUi("cheatsheet")}
                onActivity={() => setActivityOpen((o) => !o)}
                share={
                  <>
                    <People
                      people={presenceUi.people}
                      route={componentView ? null : route}
                      onFollow={(r, p) => {
                        openRoute(r);
                        setUndoNote(`On ${p.name}\u2019s screen: ${r}`);
                      }}
                    />
                    <SendToEngineers api={api} />
                    <ShareMenu api={api} />
                  </>
                }
                failure={
                  failed
                    ? { failure: failed.failure, busy: pending || historyBusy, onRetry: () => retry(failed.retry), onDismiss: agentFailure.clear }
                    : undefined
                }
              />
            )}
          </ViewSlice>
          <AgentFailureBanner
            shown={failed}
            busy={pending || historyBusy}
            onRetry={() => failed && retry(failed.retry)}
            onClose={agentFailure.closeBanner}
            after={composerField}
          />
        </>
      }
      left={
        <LeftPanel
          footer={leftFooter}
          api={api}
          appUrl={appUrl}
          hasSelection={!!selection}
          componentView={componentView}
          onShowComponent={showComponent}
          loadComponents={loadComponents}
          loadComponent={loadComponent}
          onSelectSite={selectSite}
          missingSite={missingSite}
          loadTokens={loadTokens}
          onPickToken={pickToken}
          tokenFocus={tokenFocus}
          onWhereUsed={whereUsed}
          tokenUsage={tokenUsage}
          onSelectTokenUses={selectTokenUses}
          loadTokenRefs={loadTokenRefs}
          previewToken={previewToken}
          keepToken={keepToken}
          planTokenRename={planTokenRename}
          renameToken={renameToken}
          addToken={addToken}
          libraryFocus={libraryFocus}
          onLibraryToken={(name) => {
            showLeft("components");
            setTokenFocus((cur) => ({ name, n: (cur?.n ?? 0) + 1 }));
          }}
          onInsert={beginInsert}
          inserting={inserting?.name ?? null}
          onAddVariant={addVariant}
          {...(onAddToCanvas ? { onAddToCanvas } : {})}
          layerTree={layerTree}
          selectedNode={selectedNode}
          selectedNodes={selectedNodes}
          onSelectNode={selectNode}
          onHoverNode={hoverNode}
          findRequest={findRequest}
          layersHidden={layersHidden}
          onMoveLayer={(msg) => reorderRef.current(msg)}
          onToggleHidden={toggleNodeHidden}
          onSelectMatching={() => void selectMatching()}
          routes={routes}
          visited={visited}
          route={route}
          onOpenRoute={openRoute}
          onReplaceText={() => setReplaceOpen(true)}
          checkCount={ticketDraft.checkItems?.length ?? null}
          onOpenCheck={openScreenCheck}
        />
      }
      center={
        <CanvasArea
          activity={
            <ViewSlice select={(s) => s.activityOpen}>
              {(open) =>
                open ? (
                  <Activity
                    entries={thread.entries}
                    agent={setup?.agent || "agent"}
                    onClose={() => setActivityOpen(false)}
                    onSend={(text) => void submitPrompt({ text, count: 1 })}
                    blocked={target ? null : "Select an element in your app first"}
                  />
                ) : null
              }
            </ViewSlice>
          }
          composer={composer}
          undoRedo={<UndoRedo history={historyCtl} />}
          strips={
            <>
              {runStrip}
              {controlsUi.strip}
              {dockAsk}
            </>
          }
          api={api}
          variantsClient={boardClient}
          appUrl={appUrl}
          appOrigin={appOrigin}
          route={route}
          routeField={routeField}
          dataStates={dataStates}
          dataState={dataState}
          onDataState={chooseDataState}
          designCheck={designCheck}
          frameTickets={<TicketChips tickets={ticketsOnRoute(tickets.list, route)} />}
          onCheckItems={setCheckItems}
          checkOpenRequest={checkOpenRequest}
          hasBoard={board.kind !== "none"}
          boardCount={boardCount}
          onToggleBoard={() => setView((v) => (v === "board" ? "app" : "board"))}
          send={send}
          broadcast={broadcast}
          busy={pending}
          board={board}
          boardShown={boardShown}
          originalUrl={originalUrl}
          onPlanCancel={closeBoard}
          onPicked={pickedOption}
          onPlanCreate={(directions) => {
            if (board.kind !== "plan") return;
            void runVariants(board.sel, board.prompt, directions.length, directions, {
              ...(board.inspect ? { inspect: board.inspect } : {}),
              ...(board.beforeStyles ? { beforeStyles: board.beforeStyles } : {}),
              ...(board.beforeA11y ? { beforeA11y: board.beforeA11y } : {}),
            });
          }}
          mode={mode}
          onMode={chooseMode}
          notesApi={notesApi}
          noteTool={noteTool}
          noteToolOn={noteToolOn}
          onNoteTool={toggleNoteTool}
          {...(onCanvasAction ? { onFrameTool: () => onCanvasAction("draft"), onStickyTool: () => onCanvasAction("note") } : {})}
          onInsertTool={() => showLeft("library")}
          eyedropper={eyedropper}
          onEyedropper={toggleEyedropper}
          draw={draw}
          canDraw={canDraw}
          focusOrder={focusOrder}
          onFocusOrder={toggleFocusOrder}
          auditOpen={auditOpen}
          onAudit={setAuditOpen}
          stressOpen={stressOpen}
          stressModes={stressModes}
          onStress={toggleStress}
          onStressModes={setStress}
          {...(land ? { land } : {})}
          viewport={viewport}
          onViewport={(v: typeof viewport) => {
            setZoomAuto(false);
            setZoom(100);
            setViewport(v);
            if (hosted) onHostViewport?.(v);
          }}
          zoom={hosted && hostZoom ? hostZoom : zoom}
          onZoom={(z: number) => {
            setZoomAuto(false);
            setZoom(z);
            if (hosted) onHostZoom?.(z);
          }}
          {...(focused && !hosted ? { autoFit: setZoom } : {})}
          {...(hosted && host ? { host } : {})}
          {...(onHostSrc && !host && !bpOn ? { awaitingHost: true } : {})}
          {...(initialPick ? { pickLetter: initialPick } : {})}
          {...(focused && onCanvas ? { onExitFocus: onCanvas, focusLabel } : {})}
          {...(hosted && onFull ? { full, onFull } : {})}
          bpOn={bpOn}
          onBpOn={setBpOn}
          grid={grid}
          onGrid={chooseGrid}
          compareOn={compareOn}
          compareBlocked={compareBlocked}
          onCompare={toggleCompare}
          mockOverlay={mockOverlay}
          themes={themeChoices}
          theme={theme}
          onTheme={forceTheme}
          selection={selection}
          eyedropperTarget={selection ? siteLabel(selection) + (multiOn ? ` +${multi.length - 1} more` : "") : null}
          loadTokens={inspectorTokens}
          onEyedropperPick={takeEyedropperPick}
          onCloseEyedropper={() => setEyedropper(false)}
          onShowInspector={() => showRight("inspector")}
          onAuditFix={applyAuditFix}
          swapOpen={swapOpen}
          swapTarget={swapTarget}
          catalog={catalog}
          onCloseSwap={() => setSwapOpen(false)}
          onSwapped={selectInserted}
          exportOpen={exportOpen}
          onCloseExport={() => setExportOpen(null)}
          iframeRef={iframeRef}
          imageOpen={imageOpen}
          imageTarget={imageTarget}
          onCloseImage={() => setImageOpen(false)}
          iconPicker={iconSwap.picker}
          contrastOpen={contrastOpen}
          onCloseContrast={() => setContrastOpen(false)}
          onWhereUsed={whereUsed}
          tokenUsage={tokenUsage}
          replaceOpen={replaceOpen}
          onCloseReplace={() => setReplaceOpen(false)}
          onLanded={landEdit}
          compareMain={compareMain}
          compareView={compareView}
          onCompareView={setCompareView}
          compareOpacity={compareOpacity}
          onCompareOpacity={setCompareOpacity}
          compareDiff={compareDiff}
          onCompareDiff={setCompareDiff}
          inserting={inserting}
          onCancelInsert={cancelInsert}
          componentView={componentView}
          onLeaveComponentView={() => setComponentView(null)}
          requests={requests}
          onStopRequests={() => chooseRequestHold(null)}
          layerTree={layerTree}
          selectedNode={selectedNode}
          onSelectNode={selectNode}
          assetSheet={assetSheet}
          fileDrag={fileDrag}
          onCanvasDrop={onCanvasDrop}
          canvasUrl={canvasUrl}
          frameUrl={frameUrl}
          breakpoints={breakpoints}
          onBreakpointWidth={setBreakpointWidth}
          setFrame={setFrame}
          activeFrame={activeFrame}
          sessionWindow={sessionWindow}
          peekLayer={
            peek.on && "src" in peekTarget && singleCanvas ? (
              <PeekLayer
                shot={peekTarget}
                frameStyle={hosted && host ? { width: `${host.w}px`, height: `${host.h}px` } : frameLayout(viewport, zoom).frame}
                sessionWindow={sessionWindow}
                sessionOrigin={appOrigin}
                crop={!!selection}
              />
            ) : null
          }
          elementBar={
            // The element bar (in-place editing): the Design tab's options next to the selection, applied at once.
            // An open menu hides it; only this reads the menu (#15).
            selection && singleCanvas && !componentView ? (
              <ViewSlice select={(s) => s.menu !== null}>
                {(menuShown) => (
                  <ElementBar
                    selection={selection}
                    computed={inspectedStyle}
                    zoom={hosted ? 100 : zoom}
                    loadTokens={inspectorTokens}
                    busy={pending}
                    hidden={pending || multiOn || mode === "off" || noteTool || draw.on || menuShown || peek.on || selectionLost || !!inserting || !!textSource}
                    onPick={(c) => {
                      setInspected(c.prop, c);
                      setApplySoon((n) => n + 1);
                    }}
                    onSelectParent={() => send({ type: "inspa:navigate", version: PROTOCOL_VERSION, to: "parent" })}
                    composer={inputRef}
                    sessionWindow={sessionWindow}
                    sessionOrigin={appOrigin}
                    {...(api.readText && api.editText
                      ? { onEditText: () => send({ type: "inspa:text-ask", version: PROTOCOL_VERSION, src: selection.src }) }
                      : {})}
                    {...(canReplaceImage ? { onReplaceImage: () => setImageOpen(true) } : {})}
                    {...(readProps && api.editProp && scope === "instance"
                      ? { props: { loadDetail: loadComponent, readProps, onSet: setProp, version: `${propsVersion}:${session?.cur ?? 0}` } }
                      : {})}
                    {...(selection.usage
                      ? {
                          onGoToComponent: showComponent,
                          editComponent: { on: scope === "component", toggle: () => setScope(scope === "component" ? "instance" : "component") },
                        }
                      : {})}
                    onCommand={(cmd) => void runShortcutHandler(shortcutHandlers, cmd)}
                    locked={controlsUi.selectionLocked}
                    {...(canCreateComponent ? { onMakeComponent: openCreateComponent } : {})}
                  />
                )}
              </ViewSlice>
            ) : null
          }
          pendingDesign={pendingDesign}
          onApplyDesign={() => void applyDesign()}
          onDiscardDesign={discardDesign}
          structureNote={structureNote}
          onDismissStructureNote={() => setStructureNote(null)}
          moveNote={moveNote}
          onMoveToPrompt={moveToPrompt}
          onDismissMoveNote={() => setMoveNote(null)}
        />
      }
      right={
        <RightPanel
          api={api}
          edit={edit}
          undoNote={undoNote}
          variantsRunning={variantsRunning}
          thread={threadView}
          changeDetail={changeDetail}
          {...(changeShots ? { changeShots } : {})}
          appUrl={appUrl}
          appOrigin={appOrigin}
          send={send}
          routeField={routeField}
          busy={pending}
          historyBusy={historyBusy}
          session={session}
          selection={selection}
          multi={multi}
          componentView={componentView}
          scopeChoice={selectionHead}
          scope={scope}
          uses={uses}
          protoSlug={protoSlug}
          loadPrototypes={loadPrototypesForHandoff}
          onLink={linkTo}
          readProps={readProps}
          loadComponent={loadComponent}
          loadTokens={inspectorTokens}
          onSetProp={setProp}
          {...(api.detachInstance ? { onDetach: () => void detachNow() } : {})}
          propsVersion={propsVersion}
          {...(selection ? { onAskAgent: (text: string) => void runEdit(selection, text) } : {})}
          usagesFor={usagesFor}
          usageDetail={usageDetail}
          onSelectSite={selectSite}
          onShowComponent={showComponent}
          target={target}
          computed={inspectedStyle}
          mixed={sharedMulti?.mixed}
          changes={selectedChanges}
          onSetStyle={setInspected}
          quickDesign={
            <>
              {/* Ink v8 (H4): while there are sketch marks, the Design tab says what they are, with Build and Delete. */}
              {hasDrawing && (
                <section className="ip-quick ip-quick-section" aria-label="Sketch" data-testid="sketch-section">
                  <h3>Sketch</h3>
                  <p className="ip-quick-meta">
                    {draw.marks.length === 1 ? "One mark" : `${draw.marks.length} marks`} on the page. Build sends them to your agent with the prompt.
                  </p>
                  <div className="ip-quick-more">
                    <button
                      type="button"
                      className="ip-submit"
                      disabled={pending}
                      onClick={() => {
                        if (!prompt.trim()) setPrompt("Build this from the sketch");
                        setBuildSoon((n) => n + 1);
                      }}
                    >
                      Build
                    </button>
                    <button type="button" className="ip-toggle" disabled={pending} onClick={draw.clear}>
                      Delete
                    </button>
                  </div>
                </section>
              )}
              {selection && !multiOn ? (
                <QuickDesign
                  computed={inspectedStyle}
                  loadTokens={inspectorTokens}
                  busy={pending}
                  onPick={(c) => {
                    setInspected(c.prop, c);
                    setApplySoon((n) => n + 1);
                  }}
                  onOptions={() => {
                    setOptions(3);
                    inputRef.current?.focus();
                  }}
                  onTicket={() => void runShortcutHandler(shortcutHandlers, "ticket")}
                  onComment={toggleNoteTool}
                  handles={{ on: mode === "design", toggle: () => chooseMode(mode === "design" ? "edit" : "design") }}
                />
              ) : null}
            </>
          }
          onApplyDesign={() => void applyDesign()}
          onDiscardDesign={discardDesign}
          onOptions={styleOptions}
          note={nudgeNote ?? clipNote}
          clip={styleClip ? { source: styleClip.source } : null}
          onCopyStyle={() => void copyStyleNow()}
          onPasteStyle={() => void pasteStyleNow()}
          paste={pasteNow ? { source: pasteNow.source, empty: pasteNow.empty, items: pasteNow.items.map((i) => ({ ...i, checked: isPasteChecked(i) })) } : null}
          onPasteToggle={togglePaste}
          onPasteSuggest={pasteSuggestion}
          a11y={a11y}
          stateRules={stateRules}
          ariaStates={ariaStates}
          onLanded={landEdit}
          onLabelLanded={rereadA11y}
          forcedState={forcedState}
          onForceState={forceState}
          dataStates={dataStates}
          dataState={dataState}
          onDataState={chooseDataState}
          requests={requests}
          requestMatch={requestMatch}
          onRequestMatch={setRequestMatch}
          requestErrorMode={requestErrorMode}
          onRequestErrorMode={setRequestErrorMode}
          onRequestHold={chooseRequestHold}
          fontApi={fontApi}
          onFontAdded={() => void refreshSession()}
          makeToken={makeTokenApi}
          sessionId={sessionId}
          onSwap={canSwap ? () => setSwapOpen(true) : null}
          onReplaceImage={canReplaceImage ? () => setImageOpen(true) : null}
          editState={editState}
          extraActions={
            <>
              {revertEl.action}
              {iconSwap.action}
            </>
          }
          stateTarget={stateTargetNow}
          stateScope={stateScope}
          onStateScope={setStateScope}
          scopeBp={scopeBp}
          sizeScope={sizeScope}
          scopeRule={scopeInfo?.rule ?? null}
          onSizeScope={setSizeScope}
          tidy={tidyOk}
          tidyIn={tidyIn}
          tidyToken={tidyToken}
          onTidyToken={(token) => setTidyPick({ sel: selectedKeys, token })}
          onTidy={() => void tidyUp()}
          editResult={editResult}
          writeFooter={
            selection &&
            !multiOn && (
              <WriteFooter
                api={api}
                src={selection.src}
                tailwind={!!tailwind}
                rule={scopeInfo?.rule}
                agentOnly={agentOnly}
                componentView={!!componentView}
                name={selectionName(selection, false)}
              />
            )
          }
          sessionApi={sessionApi}
          notesSection={notesSection}
          historyNote={historyNote}
          onMoveSession={(action, n, id) => void moveSession(action, n, id)}
          sessions={sessions}
          route={route}
          onOpenRoute={openRoute}
          onViewDiff={(n) => void viewStepDiff(n)}
          {...(api.sessionAction ? { onSessionAct: actOnSession } : {})}
          onStarStep={api.sessionAction ? (n, reason) => void starStep(n, reason) : undefined}
          optionsTab={optionsTab}
        />
      }
    >
      {settingsUi.sheet}
      {compare && <VisualCompare view={compare} onClose={() => setCompare(null)} />}
      {preview && <ComponentPreviewSheet state={preview} appUrl={appUrl} onKeep={() => void keepPreview()} onDiscard={() => void discardPreview()} />}
      <PaletteLayer
        commands={() => appCommands(commandContext)}
        mac={mac}
        onClosed={() => setOmni(null)}
        chips={omniChips}
        {...(omni ? { intent: omni.intent, level: omni.level } : {})}
        recent={recentPrompts}
        onAsk={askFromOmnibar}
        askBlocked={(level, options) => omniBlocked(level, options)}
        onCreateTicket={(t) => openTicket(t.text, t.level)}
        {...(api.openIssues && api.sessionAction ? { issues: { load: () => api.openIssues!(), start: (i: OmnibarIssue) => void startFromIssue(i) } } : {})}
      />
      {ticketDraft.sheet}
      {wheel.layer}
      <ViewSlice select={(s) => s.menu === "cheatsheet"}>{(open) => open && <CheatSheet mac={mac} onClose={() => setOverlayUi(null)} />}</ViewSlice>
      {controlsUi.dialog}
      {structure.createDialog}
      {handoffOpen && session && api.sessionHandoff && (
        <SessionHandoffSheet
          session={session}
          onHandoff={(req) => api.sessionHandoff!(req)}
          onClose={() => setHandoffOpen(false)}
          pinnedNotes={notes}
          {...(api.sessionDiff ? { onLoadDiff: (exclude: number[]) => api.sessionDiff!({ exclude }) } : {})}
          {...(api.sessionCheck ? { onLoadCheck: (exclude: number[]) => api.sessionCheck!(exclude) } : {})}
          onSelectFinding={(src) => selectSite(src)}
          {...(api.listPrototypes ? { onLoadPrototypes: loadPrototypesForHandoff } : {})}
        />
      )}
      {sessionsOpen && api.sessionCards && api.sessionAction && (
        <SessionsSheet
          load={() => api.sessionCards!()}
          act={(action, body) => session$.send(action, body)}
          onChanged={sessionsChanged}
          cardExtra={(card) => <TicketChips tickets={ticketsOfSession(tickets.list, card.id)} />}
          onClose={() => setSessionsOpen(false)}
        />
      )}
      {stepDiff && <DiffDialog diffs={stepDiff.diffs} title={`Step ${stepDiff.n} changes`} onClose={() => setStepDiff(null)} />}
    </Shell>
  );
}

/** Renders what a ref holds when it renders: a part of the tree built after the JSX that places it. */
function RefSlot({ slot }: { slot: { current: ReactNode } }) {
  return <>{slot.current}</>;
}

/** Is this element hidden: the fresher state the Inspector knows (`fresh`), else the layer tree's. */
function hiddenIn(el: { src: string; usage?: string }, fresh: ReadonlyMap<string, boolean>, nodes: readonly LayerNode[] | null): boolean {
  const key = groupKey(el);
  const o = fresh.get(key);
  if (o !== undefined) return o;
  const find = (list: readonly LayerNode[]): LayerNode | undefined => {
    for (const n of list) {
      if (groupKey(n) === key) return n;
      const sub = find(n.children);
      if (sub) return sub;
    }
    return undefined;
  };
  return !!(nodes && find(nodes)?.hidden);
}
