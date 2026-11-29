import type { SetStateAction } from "react";
import { createStore } from "zustand/vanilla";
import type { SessionInfo, SessionSummary } from "../api/session.js";
import type { Selection } from "../protocol.js";
import { EMPTY_THREAD, threadReducer, type ThreadAction, type ThreadState } from "../threadModel.js";

/**
 * The editor's session store (`docs/architecture.md`, "The editor's three stores"): a read-only mirror of the daemon's
 * state for one editor. It holds the design session (its steps), the repo's sessions, the runs (the prompt thread: the
 * server's list merged with the edit this tab runs) and the selection resolved to source. Today it is filled by the
 * session endpoints and the overlay's selection messages; the daemon's events replace both once they exist.
 *
 * Components only read it (`useSession(s => s.session)` in `session.tsx`, or the read-only `SessionStore` handle).
 * Nothing writes it but `createSessionCommands` (`sessionCommands.ts`): the commands call the daemon and mirror what
 * it answered, and the feed mirrors what the overlay reported. The writer it uses is handed out only by
 * `createSessionStore`, never through a component's hook.
 *
 * Plain Zustand with no React in it, so a second editor package (`@inspa/editor`) can create and read one too.
 */
export interface SessionData {
  /** The design session the files are at, with its steps; null before it is read or when the server has none. */
  session: SessionInfo | null;
  /** The repo's sessions, for the History panel's switcher (#493). */
  sessions: SessionSummary[];
  /** The runs: the session's prompts with their progress and results (#256). */
  runs: ThreadState;
  /** The selected element, resolved to its source (the last one picked, with multi-select). */
  selection: Selection | null;
  /** Multi-select (#257): every selected element, oldest first, when more than one is; empty otherwise. */
  multi: Selection[];
  /** The overlay couldn't find the selection again after a hot reload (#128). */
  selectionLost: boolean;
}

export const SESSION_DEFAULTS: SessionData = {
  session: null,
  sessions: [],
  runs: EMPTY_THREAD,
  selection: null,
  multi: [],
  selectionLost: false,
};

/** The read-only handle: what components and other packages get. It has no setters. */
export interface SessionStore {
  getState(): SessionData;
  getInitialState(): SessionData;
  subscribe(listener: (state: SessionData, prev: SessionData) => void): () => void;
}

/**
 * Writes one key of the store with `useState`'s contract: a value or an updater of the current one. The same value
 * (`Object.is`) tells no one, as `useState` bails out, so effects keyed on a mirrored value run exactly as before.
 */
export interface SessionWriter {
  set<K extends keyof SessionData>(key: K, next: SetStateAction<SessionData[K]>): void;
  /** Several keys in one change (one notification), e.g. a new selection with its multi-select and lost flag. */
  merge(patch: Partial<SessionData>): void;
  /** A run event through the thread reducer, as `useReducer` dispatched it (the same state tells no one). */
  run(action: ThreadAction): void;
}

/** A store and its writer. Hand the writer only to `createSessionCommands`; give everything else `store`. */
export interface SessionScopeHandle {
  store: SessionStore;
  write: SessionWriter;
}

export function createSessionStore(init: Partial<SessionData> = {}): SessionScopeHandle {
  const inner = createStore<SessionData>(() => ({ ...SESSION_DEFAULTS, ...init }));
  const write: SessionWriter = {
    set(key, next) {
      inner.setState((s) => {
        const cur = s[key];
        const value = typeof next === "function" ? (next as (c: typeof cur) => typeof cur)(cur) : next;
        return Object.is(value, cur) ? s : { ...s, [key]: value };
      }, true);
    },
    merge(patch) {
      inner.setState((s) => {
        const changed = (Object.keys(patch) as Array<keyof SessionData>).some((k) => !Object.is(patch[k], s[k]));
        return changed ? { ...s, ...patch } : s;
      }, true);
    },
    run(action) {
      inner.setState((s) => {
        const runs = threadReducer(s.runs, action);
        return Object.is(runs, s.runs) ? s : { ...s, runs };
      }, true);
    },
  };
  // Only the reading half of Zustand's API: a caller can't reach `setState` through it.
  const store: SessionStore = {
    getState: () => inner.getState(),
    getInitialState: () => inner.getInitialState(),
    subscribe: (listener) => inner.subscribe(listener),
  };
  return { store, write };
}
