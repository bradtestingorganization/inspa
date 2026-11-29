/**
 * @inspa/editor: the editor rebuilt for the E00 overhaul (docs/architecture.md › Packages; master doc › E00 Editor
 * overhaul). The host mounts `<Editor session={store} commands={...} />` and feeds `store` from the daemon.
 */
export { Editor, type EditorProps } from "./Editor.js";
export type { EditorCommands } from "./stores.js";
export {
  appStateLabel,
  createSessionStore,
  historyLabel,
  initials,
  SESSION_EMPTY,
  stepsLabel,
  type AppState,
  type Person,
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
