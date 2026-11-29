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
  type Depth,
  type Person,
  type ProjectFacts,
  type RecentProject,
  type SessionData,
  type SessionState,
  type SessionStore,
  type Step,
} from "./session.js";
export { createViewStore, type Popover, type ViewData, type ViewState, type ViewStore } from "./view.js";
