/** Undo, redo, "jump to step N" of the session history, and Peek before (#1369). */
import type { SessionInfo } from "../api.js";
import type { Command } from "../commands.js";

export interface HistoryCommandsCtx {
  canUndo: boolean;
  canRedo: boolean;
  /** An edit is running. */
  pending: boolean;
  undoing: boolean;
  historyBusy: boolean;
  undo: () => void;
  redo: () => void;
  /** The session whose steps can be jumped to; null when the server has no session API. */
  session: SessionInfo | null;
  gotoStep: (n: number) => void;
  /** Peek before (#1369): why there is nothing to peek at, or null; and show the before shot for a moment. */
  peekReason: string | null;
  peek: () => void;
}

export function historyCommands(ctx: HistoryCommandsCtx): Command[] {
  const { session, pending, historyBusy } = ctx;
  return [
    { id: "undo", title: "Undo", group: "History", keywords: "back revert step", shortcut: "undo", disabled: !ctx.canUndo || pending || ctx.undoing || historyBusy, run: ctx.undo },
    { id: "redo", title: "Redo", group: "History", keywords: "forward step", shortcut: "redo", disabled: !ctx.canRedo || pending || historyBusy, run: ctx.redo },
    {
      id: "peek-before",
      title: "Peek before",
      group: "History",
      keywords: "before after compare screenshot hold show previous original",
      shortcut: "peek-before",
      disabled: !!ctx.peekReason,
      ...(ctx.peekReason ? { reason: ctx.peekReason } : {}),
      run: ctx.peek,
    },
    ...(session
      ? session.steps.map((st) => ({
          id: `step-${st.n}`,
          title: st.n === 0 ? "Jump to the session start" : `Jump to step ${st.n}: ${st.summary ?? st.prompt ?? st.kind}`,
          group: "History",
          keywords: "goto history step",
          disabled: st.n === session.cur || pending || historyBusy,
          run: () => ctx.gotoStep(st.n),
        }))
      : []),
  ];
}
