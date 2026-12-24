import { useState } from "react";
import { stepsTaken } from "@inspa/protocol";
import { useCommands, useSession, useSessionApi, useViewApi } from "../stores.js";
import { toast } from "../surfaces/toasts.js";
import { undoRouter } from "../undo/undoRouter.js";

/**
 * Go back to how the design was after step `n` (0: when it was made): the steps since are taken back in one new step, so
 * nothing is lost and Undo takes that step back in turn. A step that was undone is brought back as it was. Null when
 * there is nothing to go back to.
 */
export function useGoBack(n: number | null): { busy: boolean; does: string; run: () => void } | null {
  const { revertSteps, gotoStep } = useCommands();
  const steps = useSession((s) => s.steps);
  const cur = useSession((s) => s.cur);
  const session = useSessionApi();
  const view = useViewApi();
  const [busy, setBusy] = useState(false);
  if (n === null) return null;
  const live = stepsTaken(steps, cur);
  const undone = n > 0 && !live.includes(n);
  const since = live.filter((s) => s > n).reverse(); // newest first
  if (undone ? !gotoStep : !revertSteps || !since.length) return null;
  const say = (e: unknown) => toast(e instanceof Error && e.message ? e.message : "Couldn't go back to that point");
  /** To an undone step: one change of the window's Undo from the press on, so ⌘Z right after it takes this back. */
  const bringBack = async (to: number) => {
    let failed = false;
    const from = gotoStep!(to);
    const undo = undoRouter.add({
      can: () => !failed,
      undo: () => void from.then(gotoStep!).catch(say),
      redo: () => void gotoStep!(to).catch(say),
    });
    await from.catch((e: unknown) => {
      failed = true;
      throw e;
    });
    return { undo };
  };
  return {
    busy,
    does: undone
      ? "Brings this change back, and takes back what was made after it. You can undo it"
      : `Takes back ${since.length === 1 ? "the change" : `the ${since.length} changes`} after this. You can undo it`,
    run: () => {
      setBusy(true);
      const went = undone
        ? bringBack(n)
        : revertSteps!(since, { quiet: true }).then(() => {
            const made = session.getState().steps.at(-1);
            if (made?.kind !== "revert") return {};
            return { isStep: true, undo: undoRouter.ofStep(made.n, () => void revertSteps!([made.n], { quiet: true }).catch(say)) };
          });
      went
        .then((back) => {
          const at = view.getState().historyViewing?.at;
          view.getState().viewStep(null);
          toast(`Went back to ${at ?? "an earlier point"}`, back);
        }, say)
        .finally(() => setBusy(false));
    },
  };
}
