/**
 * The old shell's stores, for other packages (`@inspa/ui/stores`). Only the session store: the view store
 * (`viewStore.tsx`) holds the old layout's view state (left/right tabs, panel widths, the section draft) and stays
 * inside this package. The new shell (`@inspa/editor`, master doc › E00) is built from scratch and keeps its own
 * stores (`packages/editor/src/view.ts`, `session.ts`, `doc.ts`), so nothing here is exported for it (#15).
 */
export { SessionScope, useSession, useSessionApi, useSessionCommands } from "./session.js";
export {
  createSessionCommands,
  type SessionActionBody,
  type SessionCommands,
  type SessionCommandsApi,
} from "./sessionCommands.js";
export {
  createSessionStore,
  SESSION_DEFAULTS,
  type SessionData,
  type SessionScopeHandle,
  type SessionStore,
  type SessionWriter,
} from "./sessionStore.js";
