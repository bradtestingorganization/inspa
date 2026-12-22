/**
 * @inspa/editor: the editor rebuilt for the overhaul (docs/architecture.md › Packages; master doc › E01 Editor). The
 * host mounts `<Editor session={store} commands={...} />` and feeds `store` from the daemon.
 */
export { Editor, type EditorProps } from "./Editor.js";
export type { BeforeShot, ExportImageRequest, ToolsHost } from "./present/host.js";
export type {
  AgentConnection,
  ClientChoice,
  ClientsInfo,
  ConnectionsInfo,
  AddedContext,
  ContextInput,
  DecisionQuery,
  EditorCommands,
  HandoffCheck,
  HandoffExplored,
  HandoffInfo,
  HandoffPr,
  HandoffRequest,
  HandoffResult,
  HandoffStep,
  HomeDraft,
  ThrownAwayDraft,
  HomeFolder,
  HomeFolderListing,
  HomeInfo,
  ContextItem,
  FigmaFileFrames,
  FigmaImported,
  TokenProposalRow,
  HomeItem,
  HomeProject,
  SettingsPatch,
  ShareSupport,
  ExportMenuView,
  SnapshotDraft,
  SnapshotFrame,
  SnapshotRequest,
  SnapshotResult,
  StartKind,
} from "./stores.js";
export { HomeSheet } from "./home/HomeSheet.js";
export { MCP_COMMAND, type ExtraSettingsSection } from "./settings/SettingsSheet.js";
export { Sheet, type SheetProps, type SheetSize } from "./sheets/Sheet.js";
export { SHORTCUTS } from "./keys.js";
export { type RunsHost } from "./runs/Runs.js";
export {
  createRunsStore,
  keepOptions,
  keptCount,
  stackOf,
  summaryText,
  runGroups,
  SOLO,
  type Run,
  type ApprovedRunPlan,
  type RunOption,
  type RunPlan,
  type OpenRunPlan,
  type RunsCommands,
  type RunsStore,
  type RunState,
} from "./runs/store.js";
export { parseApproval, type Approval } from "./runs/approval.js";
export { fixPrompt, TRYING_FIX } from "./runs/failure.js";
export { arriveOptions, flipPick } from "./runs/optionMotion.js";
export {
  appStateLabel,
  appStatus,
  createSessionStore,
  historyLabel,
  initials,
  presence,
  SESSION_EMPTY,
  stepsLabel,
  type AppState,
  type AppStatus,
  type Branch,
  type ClientInfo,
  fileDepth,
  type Depth,
  type FileDepth,
  type Person,
  type ProjectFacts,
  type RecentProject,
  type SessionData,
  type SessionReader,
  type SessionState,
  type SessionStore,
  type Step,
} from "./session.js";
export {
  arrowBetween,
  chromeScale,
  createDocStore,
  DOC_EMPTY,
  fitCamera,
  frameBounds,
  zoomAt,
  type Arrow,
  type ArrowPath,
  type Box,
  type Camera,
  type DocData,
  type DocState,
  type DocStore,
  type Frame,
  type SharedSection,
} from "./doc.js";
export { pageRoute, sectionRows, type SectionRow } from "./panels/sections.js";
export {
  addNote,
  anchoredNote,
  frameUnder,
  NOTE_H,
  NOTE_W,
  notePosition,
  readFlows,
  withoutStep,
  writeFlow,
  type CanvasNote,
  type Flow,
} from "./flow/flows.js";
export {
  AUTO_LAYOUT_CAP,
  examplesFromLinks,
  gridAt,
  gridColumns,
  matchRoute,
  missingPages,
  needsExample,
  nextPlace,
  PAGE_H,
  PAGE_W,
  pagesOf,
  routeFor,
  routePath,
  type PageLinks,
  type PageLinkSet,
  type RouteRef,
} from "./flow/routes.js";
export { PagesBar } from "./flow/PagesBar.js";
export { chromeCheckFor } from "./frames/chromeCheck.js";
export { canvasFreeArea } from "./canvasCamera.js";
export { createDetailStore, type DetailClock, type DetailStore } from "./detail.js";
export {
  CROSSFADE_MS,
  KEEP_ALIVE_MS,
  LIVE_FROM,
  MAX_LIVE,
  MAX_WARM,
  planDetail,
  SKELETON_MS,
  zoomTier,
  type Detail,
  type LodFrame,
  type LodInput,
  type LodPlan,
} from "./lod.js";
export { createFakeSnapshotSource, fakeTile, NO_SNAPSHOTS, type FakeSnapshotSource, type SnapshotSource } from "./snapshots.js";
export { createViewStore, type Popover, type ViewData, type ViewState, type ViewStore } from "./view.js";
export { affectedScreens, parseSrcLocation, planTargets, rendersTarget, usedOn, type BlastTarget, type UsedOn } from "./usedOn.js";
export {
  CHROME_FAILED,
  checkInChrome,
  chromeTarget,
  chromeTargets,
  DEFAULT_FAILED,
  openExternal,
  openFailureText,
  openInDefaultBrowser,
  POPUP_BLOCKED,
  THEME_QUERY,
  type ChromeFrame,
  type ChromeTarget,
  type OpenExternalOptions,
  type OpenResult,
} from "./frames/checkInChrome.js";
export {
  createFramesStore,
  DEFAULT_VIEWPORTS,
  FRAMES_EMPTY,
  type AppViewports,
  type FrameCommands,
  type FrameFacts,
  type ExploreOrigin,
  type FrameFix,
  type FramesData,
  type FramesProp,
  type FramesStore,
} from "./frames/facts.js";
export type { SketchPage } from "./frames/commands.js";
export { ExploreBadge, isExplore } from "./frames/ExploreBadge.js";
export { TakeChip } from "./drafts/TakeChip.js";
export { ProposalChip } from "./drafts/ProposalChip.js";
export { ExplorePickChip } from "./drafts/ExplorePickChip.js";
export { ExplorePileChip, explorePileStore, pileLabel, setExplorePiles, unfoldPile } from "./drafts/ExplorePileChip.js";
export { EarlierExplorations, earlierDetail, earlierExplorationsStore, setEarlierExplorations, type EarlierExploration } from "./drafts/EarlierExplorations.js";
export { ExploreProjectCard } from "./drafts/ExploreProjectCard.js";
export { drawnOver, hasBox, sketchDraftName, toSketchDraftMarks, type SketchDraftMark } from "./drafts/sketchDraft.js";
export { type BlankCommands } from "./drafts/blank.js";
export { COMPONENT_DRAG_TYPE } from "./scene/draw.js";
export { FrameMenuChip, frameMenuItems, type FrameMenuItem } from "./frames/FrameMenu.js";
export { SizeChip, ThemeChip } from "./frames/ThemeChip.js";
export { setSampleData, SampleChip } from "./frames/SampleChip.js";
export { DataGapChip } from "./frames/DataGapChip.js";
export { DataEditChip } from "./frames/DataEditChip.js";
export { clearFrameDirty, setFrameDirty, setFrameSlow, type DirtyFile } from "./frames/dataWrites.js";
export { clearFrameGaps, setFrameGaps, type DataGap, type DataResult } from "./frames/dataGaps.js";
export { StateChip, fixtureStates } from "./frames/StateChip.js";
export { matchingComponent, matchingCount, matchingText, plainName, type MatchingCount } from "./layers/matchingCount.js";
export {
  Composer,
  registerCommand,
  useComposerAnchor,
  type ComposerCommand,
  type ComposerCommands,
  type ComposerPrompt,
  type ComposerRect,
  type Mention,
  type MentionKind,
  type PromptTarget,
} from "./composer/Composer.js";
export { compose } from "./composer/compose.js";
export { Field, type FieldProps } from "./inspector/Field.js";
export { TokenPicker, type TokenPickerProps } from "./inspector/TokenPicker.js";
export { AppliesTo, type AppliesToProps } from "./inspector/AppliesTo.js";
export {
  appliesOptions,
  appliesTarget,
  defaultAppliesTo,
  validAppliesTo,
  type AppliesFacts,
  type AppliesOption,
  type AppliesTo as AppliesToChoice,
} from "./inspector/appliesToModel.js";
export {
  colourDistance,
  moveRow,
  pickerModel,
  searchTokens,
  startRow,
  suggestFor,
  type PickerGroup,
  type PickerModel,
  type PickerRow,
} from "./inspector/tokenPickerModel.js";
export {
  completeToken,
  cssValue,
  fieldText,
  isMixed,
  isOffToken,
  MIXED,
  nearestToken,
  parseLength,
  scaleOf,
  scrubValue,
  sharedValue,
  stepValue,
  type FieldValue,
  type Token,
} from "./inspector/fieldModel.js";
export { cssScope, flattens, scopedClasses, sizePrefix, type CssScope } from "./inspector/write.js";
export type { DesignChange, DesignWrite, MotionDecl, MotionInfo, MotionPatch, MotionState, MotionTransition } from "./inspector/commands.js";
export type { PanelsApi, LibComponent, LibToken, LibAsset, PinNote, SystemAuditLite, CheckRow } from "./panels/commands.js";
export type { InstanceProps, PropInput, PropRow, PropRowKind, PropWrite, SlotRow } from "./inspector/propsCommands.js";
export { PropsPanel, type PropsPanelProps } from "./inspector/Props.js";
export { applied, readOnly, shownValue, slotText, stepNumber, toggleShown } from "./inspector/propsModel.js";
export {
  createToastQueue,
  MAX_TOASTS,
  toast,
  TOAST_MS,
  toasts,
  type Toast,
  type ToastAction,
  type ToastClock,
  type ToastOptions,
  type ToastQueue,
} from "./surfaces/toasts.js";
export { entriesOf, filterEntries, groupByDay, historySummary, type HistoryEntry, type HistoryFilter, type StepShotsView } from "./history/turns.js";
export { BANNER_ORDER, START_IT_YOURSELF, banners, pickBanner, sessionSignals, type Banner, type BannerKind, type BannerSignals } from "./surfaces/banners.js";
export { emptyCanvasItems, filterItems, menuItems, registerMenu, type MenuItem, type MenuItems, type MenuTarget } from "./surfaces/menu.js";
export { createSurfaceStack, type OpenSurface, type SurfaceKind, type SurfaceStack } from "./surfaces/stack.js";
export { openMenu, surfaces } from "./surfaces/Surfaces.js";
export { placeTip, tip, TIP_DELAY, TIP_WARM, tipDelay, type TipSide } from "./surfaces/tips.js";
export { dropTarget, dropText, droppedFolder, type DropTarget } from "./surfaces/drop.js";
export { closeCompare, openCompare, type CompareTarget } from "./surfaces/compare.js";
export { boundaryOf, type BoundaryState, type BoundaryStore, type Inside } from "./overlay/boundary-geometry.js";
export {
  addMark,
  arrowFrom,
  arrowHead,
  badgeAt,
  boxFrom,
  DRAW_TOOLS,
  drawingChip,
  drawnMarks,
  drawSelection,
  EMPTY_DRAWING,
  isClosed,
  markRect,
  MAX_NOTE_TEXT,
  MIN_DRAG,
  parseMarks,
  penFrom,
  redoMark,
  undoMark,
  type DrawnMark,
  type DrawState,
  type DrawTool,
  type Mark,
  type Point,
  type Rect,
} from "./overlay/drawModel.js";
export type { NoticeOffer, OverlayCommands, OverlayFeed, OverlayRect, OverlayRedline, OverlayTarget } from "./overlay/commands.js";
export type { SystemApi, SystemFix, SystemFixPlan } from "./system/commands.js";
export { confirm, type ConfirmOptions } from "./surfaces/Overlays.js";
export { inBackground, runNotes, type NoteTarget, type NotifyCommand, type SystemNote } from "./surfaces/notify.js";
// SY-8 UI surface (#953): the slot API Cloud's signed bundle is mounted with, and what the host passes to load it.
export { SLOT_API_VERSION, type MenuItemFill, type MountFn, type RailPanelFill, type ShareButtonFill, type SlotApi } from "./cloud/slots.js";
export { cloudStatusText, signedBytes, verifyBundle, type BundleCache, type BundleMount, type CloudStatus, type SignedBundle } from "./cloud/loader.js";
export type { CloudHost } from "./cloud/useCloud.js";
export { gridStates } from "./frames/spread.js";
// Send feedback and crash reports (FB-2, #1535).
export {
  composeFeedback,
  diagnosticsOf,
  doingOf,
  offerCrash,
  readCrashReports,
  writeCrashReports,
  CRASH_TOAST,
  CRASH_TOAST_ACTION,
  type CrashReportsChoice,
  type FeedbackReportView,
  type FeedbackStart,
} from "./feedback/feedback.js";
