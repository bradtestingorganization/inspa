import { useState } from "react";
import { useCommands, useSession, useSessionApi, useViewApi } from "../stores.js";
import { toast } from "../surfaces/toasts.js";

/**
 * Go back to how the design was after step `n` (0: when it was made): the steps since are taken back in one new step, so
 * nothing is lost and Undo takes that step back in turn. Null when there is nothing to take back.
 */
export function useGoBack(n: number | null): { busy: boolean; steps: number; run: () => void } | null {
  const { revertSteps } = useCommands();
  const steps = useSession((s) => s.steps);
  const cur = useSession((s) => s.cur);
  const session = useSessionApi();
  const view = useViewApi();
  const [busy, setBusy] = useState(false);
  const since = n === null ? [] : steps.flatMap((s) => (s.n > n && s.n <= cur ? [s.n] : [])).reverse(); // newest first
  if (!revertSteps || !since.length) return null;
  const say = (e: unknown) => toast(e instanceof Error && e.message ? e.message : "Couldn't go back to that point");
  return {
    busy,
    steps: since.length,
    run: () => {
      setBusy(true);
      revertSteps(since, { quiet: true })
        .then(() => {
          const at = view.getState().historyViewing?.at;
          view.getState().viewStep(null);
          const made = session.getState().steps.at(-1);
          const undo = made?.kind === "revert" ? () => void revertSteps([made.n], { quiet: true }).catch(say) : undefined;
          toast(`Went back to ${at ?? "an earlier point"}`, undo ? { undo } : {});
        }, say)
        .finally(() => setBusy(false));
    },
  };
}
