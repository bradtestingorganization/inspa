/**
 * @inspa/editor: the editor rebuilt for the overhaul (docs/architecture.md › Packages; master doc › E01 Editor). The
 * host mounts `<Editor session={store} commands={...} />` and feeds `store` from the daemon.
 */
export { Editor, type EditorProps } from "./Editor.js";
export type {
  DesignCommands,
  ExportCommands,
  ShareCommands,
  EditorCommands,
} from "./stores.js";
export type { ContextCommands, ContextItem } from "./context/context.js";
export type { DeleteCommands } from "./deletes/deletes.js";
export { type OpenAt } from "./home/openAt.js";
export { Sheet, type SheetProps, type SheetSize } from "./sheets/Sheet.js";
export { keyText } from "./keyText.js";
export { SHORTCUTS } from "./keys.js";
export type { ChatMessage, ChatsData, ChatsHost, ChatSummary } from "./runs/chats.js";
export { saidText } from "./runs/chats.js";
export { type RunsHost } from "./runs/cards.js";
export {
  createRunsStore,
  isLive,
  keepOptions,
  needsYou,
  SOLO,
  type Run,
  type RunOption,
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
export { originalName, startsDesign } from "./designs/model.js";
export {
  chromeScale,
  createDocStore,
  DOC_EMPTY,
  fitCamera,
  frameBounds,
  zoomAt,
  type Arrow,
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
  createFramesStore,
  DEFAULT_VIEWPORTS,
  FRAMES_EMPTY,
  themeAsked,
  themeShown,
  type AppViewports,
  type FrameCommands,
  type FrameFacts,
  type ExploreOrigin,
  type FrameCover,
  type FrameFix,
  type FramesData,
  type FramesProp,
  type FramesStore,
  type ShownTheme,
} from "./frames/facts.js";
export type { DataResult } from "./frames/commands.js";
export { TakeChip } from "./drafts/TakeChip.js";
export { ProposalChip } from "./drafts/ProposalChip.js";
export { SHOW_FRAMES_EVENT } from "./drafts/lookAt.js";
export { type BlankCommands } from "./drafts/blank.js";
export { drawnBoxes } from "./scene/canvasScene.js";
export { announceDrawing } from "./scene/redraw.js";
export { FrameMenuChip, frameMenuItems, type FrameMenuItem } from "./frames/FrameMenu.js";
export { SizeChip } from "./frames/SizeChip.js";
export {
  missesData,
  sampleActions,
  sampleData,
  setSampleData,
  setSamplePages,
  SampleChip,
  takeSampleReport,
  type SampleAction,
  type SampleCommands,
  type SampleWriting,
  type StandIn,
  type SampleTable,
} from "./frames/SampleChip.js";
export { setFrameSlow, useFrameSlow } from "./frames/slow.js";
export { fixtureStates } from "./frames/states.js";
export { matchingComponent, matchingCount, matchingText, plainName, type MatchingCount } from "./layers/matchingCount.js";
export {
  askToSignIn,
  Composer,
  registerCommand,
  type ComposerCommand,
  type ComposerCommands,
  type ComposerPrompt,
  type Mention,
  type MentionKind,
  type PromptTarget,
} from "./composer/Composer.js";
export { compose } from "./composer/compose.js";
export { answer as answerReach, ask as askReach, isShared, partName, reach, type PartUse, type Reach } from "./inspector/reach.js";
export { BY_HAND_NOTE } from "./inspector/edits.js";
export { Field, type FieldProps } from "./inspector/Field.js";
export { TokenPicker, type TokenPickerProps } from "./inspector/TokenPicker.js";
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
export type { DesignChange, DesignWrite, MotionDecl, MotionInfo, MotionPatch, MotionState, MotionTarget, MotionTransition } from "./inspector/commands.js";
export type { PanelsApi, LibComponent, LibToken, LibAsset, PinNote, SystemAuditLite, CheckRow } from "./panels/commands.js";
export type {
  InstanceProps,
  PropInput,
  PropRow,
  PropRowKind,
  PropWrite,
  SlotRow,
  VariantGroupLite,
  VariantRow,
  VariantWrite,
} from "./inspector/propsCommands.js";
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
export { undoRouter } from "./undo/undoRouter.js";
export { agentName, type StepShotsView } from "./history/turns.js";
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
export { HISTORY_MOVED_EVENT } from "./overlay/useDirectEdit.js";
export type { NoticeOffer, OverlayCommands, OverlayFeed, OverlayRect, OverlayRedline, OverlayTarget } from "./overlay/commands.js";
export { showInLibrary } from "./system/libraryView.js";
export type { KnownLibrary, LibraryApi, LibraryData, LibraryEdits, LibraryPart, Repeat } from "./system/commands.js";
export { confirm, type ConfirmOptions } from "./surfaces/Overlays.js";
export { QUESTIONS_CHANGED } from "./panels/OutsideQuestions.js";
export { inBackground, runNotes, type NoteTarget, type NotifyCommand, type SystemNote } from "./surfaces/notify.js";
export { gridStates } from "./frames/spread.js";
export {
  prototypes,
  prototypeOfChat,
  stepFrameId,
  stepOfFrame,
  type Prototype,
  type PrototypeCommands,
} from "./drafts/prototypes.js";
export { NO_REVIEWS, reviews, type ReviewCommands } from "./panels/review-store.js";
