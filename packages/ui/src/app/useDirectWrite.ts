import type { Dispatch, MutableRefObject, SetStateAction } from "react";
import { type InspaApi, parseDiffs, type TailwindInfo } from "../api.js";
import { writeDirect } from "../DirectChip.js";
import type { DirectPlan } from "../directWrite.js";
import type { HistoryNote } from "../History.js";
import type { Selection } from "../protocol.js";
import { recordRecent } from "../recentTokensModel.js";
import type { EditState } from "./types.js";

/**
 * Direct write (#1373): write the composer's plain request as one step, with no agent (Tailwind
 * classes, or the element's own CSS rule). Moved out of App.tsx (#558) with no behaviour change.
 * It holds no React state of its own: it closes over this render's selection and setters.
 */
export function useDirectWrite({
  api,
  selection,
  tailwind,
  sessionId,
  routeField,
  historyAt,
  setPrompt,
  setEdit,
  setUndoable,
  setUndoNote,
  setChain,
  setHistoryNote,
  setMoveNote,
  refreshSession,
}: {
  api: InspaApi;
  selection: Selection | null;
  tailwind: TailwindInfo | null;
  sessionId: string | null;
  routeField: () => { route?: string };
  /** The composer's place in the prompt history (Up/Down); a send resets it. */
  historyAt: MutableRefObject<number | null>;
  setPrompt: (text: string) => void;
  setEdit: Dispatch<SetStateAction<EditState>>;
  setUndoable: (on: boolean) => void;
  setUndoNote: (note: string | null) => void;
  setChain: Dispatch<SetStateAction<string[]>>;
  setHistoryNote: (note: HistoryNote | null) => void;
  setMoveNote: (note: { message: string; prompt?: string } | null) => void;
  refreshSession: () => Promise<void>;
}) {
  /**
   * True when it is handled (written, or failed with its error shown); false when it was refused
   * and the agent should get the prompt (a note says why).
   */
  const writeDirectNow = async (plan: DirectPlan, text: string): Promise<boolean> => {
    if (!selection) return false;
    setUndoable(false);
    setUndoNote(null);
    setEdit({ kind: "pending", progress: "Writing the change…" });
    const res = await writeDirect(api, { plan, src: selection.src, tailwind: !!tailwind, prompt: text, ...routeField() });
    if (res.kind === "agent") {
      setEdit({ kind: "idle" });
      setMoveNote({ message: `Not written directly: ${res.message} Your agent is making the change.` });
      return false;
    }
    if (res.kind === "error") {
      setEdit({ kind: "error", message: `Couldn't write the change: ${res.message}`, ...(res.reason ? { reason: res.reason } : {}) });
      return true;
    }
    setEdit({ kind: "done", summary: `Direct write: ${res.message}`, files: res.files, diffs: parseDiffs(res.diffs) });
    setUndoable(res.files.length > 0 && !!api.undo);
    if (res.files.length) {
      setChain((c) => [...c, text]);
      setHistoryNote(null);
      void refreshSession();
    }
    recordRecent(sessionId, [plan.change]); // Recent tokens (#392)
    setPrompt("");
    historyAt.current = null;
    return true;
  };
  return { writeDirectNow };
}
