import type { SetStateAction } from "react";
import type { UndoResult } from "../api/edit.js";
import type { SessionAction, SessionActionResult, SessionApi as SessionEndpoints, SessionInfo, SessionSummary } from "../api/session.js";
import type { Selection } from "../protocol.js";
import type { ThreadAction } from "../threadModel.js";
import type { SessionData, SessionWriter } from "./sessionStore.js";

/**
 * The session endpoints the commands use: today's `/api/session/*` client (`api/session.ts`) and the one-step undo.
 * Any client with these methods will do, so `@inspa/editor` can pass its own.
 */
export type SessionCommandsApi = Pick<SessionEndpoints, "getSession" | "listSessions" | "getThread" | "sessionAction"> & {
  undo?(): Promise<UndoResult>;
};

/** The body of a session action (`POST /api/session/<action>`). */
export type SessionActionBody = Parameters<NonNullable<SessionEndpoints["sessionAction"]>>[1];

/**
 * The one way the session store changes (`sessionStore.ts`). Commands call the daemon and mirror its answer; the feed
 * mirrors what the overlay reports (the selection) and what the edit stream says about a run. Components call these;
 * they never write the store themselves.
 */
export interface SessionCommands {
  /** The server has the session API (History moves through every step). */
  readonly available: boolean;

  /** Re-read the session. Resolves with what the server said (and mirrors it), or `undefined` when it couldn't be read: the store keeps what it had. */
  refreshSession(): Promise<SessionInfo | null | undefined>;
  /** Re-read the repo's sessions; `stillWanted` false when it answers drops the answer. A failure keeps the list. */
  refreshSessions(stillWanted?: () => boolean): Promise<void>;
  /** Re-read the runs (the prompt thread) and merge them with this tab's. A failure keeps them. */
  refreshThread(): Promise<void>;
  /** Run a session action and mirror the session it leaves. Rejects, changing nothing, when it fails. */
  act(action: SessionAction, body?: SessionActionBody): Promise<SessionActionResult>;
  /** Run a session action without mirroring it: the caller applies the result itself (`mirror`). */
  send(action: SessionAction, body?: SessionActionBody): Promise<SessionActionResult>;
  /** Mirror a session the daemon handed back to a call made elsewhere (`send`, the Sessions view). */
  mirror(session: SessionInfo | null): void;
  /** The one-step undo of the last edit, for servers without the session API. Rejects when it fails. */
  undo(): Promise<UndoResult>;

  /** The feed: the overlay picked these elements (`selection` is the last one); the selection isn't lost. */
  selected(selection: Selection, multi: Selection[]): void;
  /** The feed: nothing is selected; `lost` when the overlay couldn't find it again after a hot reload. */
  deselected(lost?: boolean): void;
  /** The feed, one key at a time with `useState`'s contract (the editor's existing call sites). */
  setSelection(next: SetStateAction<Selection | null>): void;
  setMulti(next: SetStateAction<Selection[]>): void;
  setSelectionLost(next: SetStateAction<boolean>): void;
  /** The feed: an event of a run (the edit stream), through the thread reducer. */
  run(action: ThreadAction): void;
}

export function createSessionCommands(api: SessionCommandsApi, write: SessionWriter): SessionCommands {
  const send = (action: SessionAction, body?: SessionActionBody): Promise<SessionActionResult> => {
    if (!api.sessionAction) return Promise.reject(new Error("History isn't available."));
    return api.sessionAction(action, body);
  };
  const mirror = (session: SessionInfo | null) => write.set("session", session);
  return {
    available: !!(api.getSession && api.sessionAction),
    async refreshSession() {
      if (!api.getSession) return undefined;
      let s: SessionInfo | null;
      try {
        s = await api.getSession();
      } catch {
        return undefined;
      }
      mirror(s);
      return s;
    },
    async refreshSessions(stillWanted = () => true) {
      if (!api.listSessions) return;
      let list: SessionSummary[];
      try {
        list = await api.listSessions();
      } catch {
        return;
      }
      if (stillWanted()) write.set("sessions", list);
    },
    async refreshThread() {
      if (!api.getThread) return;
      try {
        write.run({ type: "load", entries: await api.getThread() });
      } catch {
        /* keep what we have */
      }
    },
    async act(action, body) {
      const res = await send(action, body);
      mirror(res.session);
      return res;
    },
    send,
    mirror,
    undo() {
      if (!api.undo) return Promise.reject(new Error("Undo isn't available."));
      return api.undo();
    },
    selected(selection, multi) {
      write.merge({ selection, multi, selectionLost: false } satisfies Partial<SessionData>);
    },
    deselected(lost = false) {
      write.merge({ selection: null, multi: [], selectionLost: lost });
    },
    setSelection: (next) => write.set("selection", next),
    setMulti: (next) => write.set("multi", next),
    setSelectionLost: (next) => write.set("selectionLost", next),
    run: (action) => write.run(action),
  };
}
