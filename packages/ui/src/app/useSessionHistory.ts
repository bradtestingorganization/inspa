import { useCallback, useEffect, useState } from "react";
import { ApiError, type FileDiff, type InspaApi, type SessionAction, type SessionActionResult, type SessionInfo } from "../api.js";
import type { OmnibarIssue } from "../CommandPalette.js";
import type { HistoryNote } from "../History.js";
import type { AppCommandContext } from "../palette/index.js";
import { useReloadSeen } from "../reload-seen.js";
import type { SessionsChange } from "../SessionsView.js";
import { useSession } from "../stores/session.js";
import type { SessionCommands } from "../stores/sessionCommands.js";
import type { Tickets } from "../TicketDraft.js";
import type { CompareView } from "../VisualCompare.js";

/**
 * The design session (#205): its steps, undo / redo / jump through them (or the one-step Undo
 * without the session API), the chain of prompts the next edit builds on (#207), and the review
 * surfaces opened from History (a step's diff, before / after, the handoff sheet), the Sessions
 * view and starred changes (#1378), and starting a session from an issue (#1357).
 *
 * The session and the repo's sessions live in the session store (#16): read here, changed only through `commands`.
 */
export function useSessionHistory({
  api,
  commands: session$,
  pending,
  setEdit,
  tickets,
}: {
  api: InspaApi;
  /** The session store's commands (`stores/sessionCommands.ts`): every session call goes through them. */
  commands: SessionCommands;
  /** An edit is running: History doesn't move the files meanwhile. */
  pending: boolean;
  /** A History move clears the last edit's result. */
  setEdit: (edit: { kind: "idle" }) => void;
  /** The remembered issues (`useTickets`): a session started from an issue is remembered with it. */
  tickets: Pick<Tickets, "set">;
}) {
  // Undo for the last edit (#107): shown after an edit that changed files.
  const [undoable, setUndoable] = useState(false);
  const [undoing, setUndoing] = useState(false);
  const [undoNote, setUndoNote] = useState<string | null>(null);
  /**
   * Chain editing (#207): prompts of this design session's edits, oldest first. The
   * server hands them (with diffs) to the agent on the next edit; empty = start fresh.
   */
  const [chain, setChain] = useState<string[]>([]);
  /**
   * History (#205): the design session's steps, when the server has the session API. Then
   * Undo / Redo (and ⌘/Ctrl+Z) move through every step; without it, Undo reverts the last edit once.
   */
  const sessionApi = session$.available;
  const session = useSession((s) => s.session);
  const [historyBusy, setHistoryBusy] = useState(false);
  const [historyNote, setHistoryNote] = useState<HistoryNote | null>(null);
  /** Fork session (#493): the repo's sessions, for the History panel's switcher. */
  const sessions = useSession((s) => s.sessions);
  /** Re-read the session; `withChain` also resets the chain-editing prompts to its steps. */
  const refreshSession = useCallback(
    async (withChain = false) => {
      // A failure (undefined) keeps what the panel had.
      const s = await session$.refreshSession();
      if (withChain && s !== undefined) setChain(chainOf(s));
    },
    [session$],
  );
  useReloadSeen(() => void refreshSession()); // timing (#1372): "hot reload seen" lands on the change's row
  // The session survives restarts (#205): pick up its steps, and keep refining from them.
  useEffect(() => {
    void refreshSession(true);
  }, [refreshSession]);
  // Fork session (#493): re-read the session list when the session or its step count changes.
  const sessionKey = session ? `${session.id}:${session.steps.length}:${session.name}` : "";
  useEffect(() => {
    if (!sessionKey) return;
    let live = true;
    void session$.refreshSessions(() => live);
    return () => {
      live = false;
    };
  }, [session$, sessionKey]);
  // Visual compare (#214): the open before/after view, if any.
  const [compare, setCompare] = useState<CompareView | null>(null);
  // Session handoff (#221): the review sheet is open.
  const [handoffOpen, setHandoffOpen] = useState(false);
  // Sessions view (#1378): every session with its status, opened from beside the session name.
  const [sessionsOpen, setSessionsOpen] = useState(false);
  /** Diff viewer (#241) on one History step's changes. */
  const [stepDiff, setStepDiff] = useState<{ n: number; diffs: FileDiff[] } | null>(null);
  const viewStepDiff = async (n: number) => {
    if (!api.sessionDiff) return;
    try {
      setStepDiff({ n, diffs: await api.sessionDiff({ step: n }) });
    } catch (e) {
      setHistoryNote({ kind: "error", text: e instanceof Error ? e.message : String(e) });
    }
  };
  /** History (#205): undo / redo / jump / drop through the session; the files on disk follow. */
  const moveSession = async (action: SessionAction, n?: number, id?: string) => {
    if (!api.sessionAction || historyBusy || pending) return;
    setHistoryBusy(true);
    try {
      const before = session;
      const res = await session$.act(action, { ...(n === undefined ? {} : { n }), ...(id === undefined ? {} : { id }) });
      setChain(chainOf(res.session));
      setEdit({ kind: "idle" });
      setUndoable(false);
      const what =
        action === "undo"
          ? `Undid step ${before?.cur ?? ""}`.trim()
          : action === "redo"
            ? `Redid step ${res.session?.cur ?? ""}`.trim()
            : action === "goto"
              ? n === 0
                ? "Back at the session start"
                : `Jumped to step ${n}`
              : action === "fork"
                ? `Forked from step ${n} into “${res.session?.name ?? "a new session"}” (the other session is kept; switch back above)`
                : action === "switch"
                  ? `Switched to “${res.session?.name ?? "the session"}”`
                  : `Dropped step ${n}`;
      const text = res.files.length ? `${what} — ${res.files.join(", ")} changed.` : `${what}.`;
      setHistoryNote({ kind: "info", text });
      setUndoNote(text);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const reason = err instanceof ApiError ? err.reason : undefined;
      const files = err instanceof ApiError ? err.files : undefined;
      setHistoryNote({ kind: reason === "conflict" ? "conflict" : "error", text: msg, ...(files?.length ? { files } : {}) });
      setUndoNote(`Couldn't ${action === "goto" ? "jump" : action === "switch" ? "switch sessions" : action}: ${msg}`);
      void refreshSession();
    } finally {
      setHistoryBusy(false);
    }
  };

  /**
   * Changes, undo (the change list's own undo and its toast): run one session action and apply its result like a
   * History move, without the panel's note (the list shows a toast). Rejects, changing nothing here, when it fails.
   */
  const actOnSession = async (action: SessionAction, body: { n?: number; steps?: number[] }): Promise<SessionActionResult> => {
    if (!api.sessionAction) throw new Error("History isn't available.");
    if (historyBusy || pending) throw new Error("An edit is still running. Wait for it to finish, then try again.");
    setHistoryBusy(true);
    try {
      const res = await session$.act(action, body);
      setChain(chainOf(res.session));
      setEdit({ kind: "idle" });
      setUndoable(false);
      setHistoryNote(null);
      return res;
    } catch (err) {
      void refreshSession();
      throw err;
    } finally {
      setHistoryBusy(false);
    }
  };

  /** Starred changes (#1378): star a step with a one-line reason, or remove the star (`null`). Files don't move. */
  const starStep = async (n: number, reason: string | null) => {
    if (!api.sessionAction) return;
    try {
      await session$.act("star", { n, reason });
    } catch (err) {
      setHistoryNote({ kind: "error", text: `Couldn't ${reason === null ? "remove the star" : "star the change"}: ${err instanceof Error ? err.message : String(err)}` });
    }
  };

  /** Sessions view (#1378): an action on a card went through; follow the session that is on the canvas now. */
  const sessionsChanged = ({ what, result }: SessionsChange) => {
    const moved = (result.session?.id ?? null) !== (session?.id ?? null);
    session$.mirror(result.session);
    if (moved || result.files.length) {
      setChain(chainOf(result.session));
      setEdit({ kind: "idle" });
      setUndoable(false);
    }
    const name = result.session?.name;
    const said =
      what === "open"
        ? `Switched to “${name ?? "the session"}”`
        : what === "fork"
          ? `Forked into “${name ?? "a new session"}” (the other session is kept)`
          : what === "discard"
            ? moved
              ? name
                ? `Discarded the session; the canvas shows “${name}”`
                : "Discarded the session; your files are back to how they were when it started"
              : "Discarded the session"
            : "Renamed the session";
    const text = result.files.length ? `${said} — ${result.files.join(", ")} changed.` : `${said}.`;
    setHistoryNote({ kind: "info", text });
    if (what !== "rename") setUndoNote(text);
    void session$.refreshSessions();
  };

  /** `#` in the omnibar: start a session named for the issue; its handoff PR will say `Closes #n`. */
  const startFromIssue = async (issue: OmnibarIssue) => {
    if (!api.sessionAction) return;
    try {
      const res = await session$.act("new", { name: issue.title ? `#${issue.number} ${issue.title}` : `#${issue.number}` });
      setChain(chainOf(res.session));
      setEdit({ kind: "idle" });
      setUndoable(false);
      if (res.session && api.startFromIssue) tickets.set(await api.startFromIssue({ ...issue, session: res.session.id }));
      setHistoryNote({ kind: "info", text: `Started “${res.session?.name ?? `#${issue.number}`}”. Its handoff will close #${issue.number}.` });
      void session$.refreshSessions();
    } catch (err) {
      setHistoryNote({ kind: "error", text: `Couldn't start a session from #${issue.number}: ${err instanceof Error ? err.message : String(err)}` });
    }
  };

  // The session can be handed off once it has a step (and nothing is moving the files).
  const canHandoffSession = !!api.sessionHandoff && !!session && session.cur > 0 && !pending && !historyBusy;
  const canUndo = sessionApi ? !!session && session.cur > 0 : undoable;
  const canRedo = sessionApi && !!session && session.cur < session.steps.length - 1;
  const undoAny = () => (sessionApi ? void moveSession("undo") : void undoEdit());
  const redoAny = () => void moveSession("redo");
  const tryUndo = () => {
    if (canUndo && !pending && !undoing && !historyBusy) undoAny();
  };
  const tryRedo = () => {
    if (canRedo && !pending && !historyBusy) redoAny();
  };

  const undoEdit = async () => {
    if (!api.undo || undoing) return;
    setUndoing(true);
    try {
      const { files } = await session$.undo();
      setUndoable(false);
      setChain((c) => c.slice(0, -1)); // the server forgets the undone step too
      setEdit({ kind: "idle" });
      setUndoNote(files.length ? `Undid the last edit — restored ${files.join(", ")}.` : "Undid the last edit.");
    } catch (err) {
      const reason = err instanceof ApiError ? err.reason : undefined;
      // Nothing to undo, or files changed since: retrying won't help, so hide the button.
      if (reason === "nothing-to-undo" || reason === "conflict") setUndoable(false);
      setUndoNote(`Couldn't undo: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setUndoing(false);
    }
  };
  const commands = {
    canUndo,
    canRedo,
    undoing,
    historyBusy,
    undo: tryUndo,
    redo: tryRedo,
    session: sessionApi ? session : null,
    gotoStep: (n) => void moveSession("goto", n),
  } satisfies Partial<AppCommandContext>;
  return {
    chain, setChain, sessionApi, session, historyBusy, setHistoryBusy, historyNote, setHistoryNote, sessions,
    undoable, setUndoable, undoing, undoNote, setUndoNote, refreshSession, compare, setCompare, handoffOpen, setHandoffOpen,
    stepDiff, setStepDiff, viewStepDiff, moveSession, undoEdit, canHandoffSession, canUndo, canRedo, undoAny, redoAny, tryUndo, tryRedo,
    sessionsOpen, setSessionsOpen, starStep, sessionsChanged, startFromIssue, actOnSession,
    commands,
  };
}

/** Chain editing (#207) after a history move: the prompts of the steps up to the current one. */
export function chainOf(s: SessionInfo | null): string[] {
  if (!s) return [];
  return s.steps.filter((x) => x.n > 0 && x.n <= s.cur && x.prompt).map((x) => x.prompt!);
}
