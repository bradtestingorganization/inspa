/**
 * @inspa/editor: the editor rebuilt for the overhaul (docs/architecture.md › Packages; master doc › E01 Editor). The
 * host mounts `<Editor session={store} commands={...} />` and feeds `store` from the daemon.
 */
export { Editor, type EditorProps } from "./Editor.js";
export type { EditorCommands } from "./stores.js";
export { readDepth, writeDepth } from "./depth.js";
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
  type Depth,
  type Person,
  type ProjectFacts,
  type RecentProject,
  type SessionData,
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
} from "./doc.js";
export { createDetailStore, type DetailClock, type DetailStore } from "./detail.js";
export {
  BLOCK_BELOW,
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
export { matchingComponent, matchingCount, matchingText, plainName, type MatchingCount } from "./layers/matchingCount.js";
export { Field, type FieldProps } from "./inspector/Field.js";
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
export type { DesignChange, DesignWrite } from "./inspector/commands.js";
