import { type Dispatch, type SetStateAction, useState } from "react";
import type { Comparison } from "../editorBoardState.js";
import type { EditSelection, MultiEditSelection } from "../protocol.js";
import type { ApprovedPlan, EditPlanInfo, VariantsClient } from "../variantsApi.js";
import type { EditState, RunEdit } from "./types.js";
import type { useOptionsRun } from "./useOptionsRun.js";

/** The plan being reviewed (#736), with the prompt and selection it was made for. */
export interface EditPlanDraft {
  prompt: string;
  sel: MultiEditSelection;
  plan: EditPlanInfo;
  n: number;
}

/**
 * Plan first (#736): the agent proposes a plan and questions; nothing is edited until Run.
 * Moved out of App.tsx (#558) with no behaviour change. `runEdit` is only called when a plan
 * runs, so App can pass a wrapper around a function it declares further down its body.
 */
export function useEditPlan({
  variantsClient,
  pending,
  runEdit,
  runVariants,
  comparison,
  setEdit,
  setPrompt,
  setUndoable,
  setUndoNote,
}: {
  variantsClient: VariantsClient;
  /** An edit is running: Run does nothing. */
  pending: boolean;
  runEdit: RunEdit;
  runVariants: ReturnType<typeof useOptionsRun>["runVariants"];
  comparison: () => Comparison;
  setEdit: Dispatch<SetStateAction<EditState>>;
  setPrompt: (text: string) => void;
  setUndoable: (on: boolean) => void;
  setUndoNote: (note: string | null) => void;
}) {
  const [editPlan, setEditPlan] = useState<EditPlanDraft | null>(null);

  const planEditFirst = async (sel: MultiEditSelection, text: string, n: number) => {
    setEditPlan(null);
    setEdit({ kind: "pending", progress: "Planning the change…" });
    try {
      const plan = await variantsClient.planEdit!({ prompt: text, selection: sel as EditSelection });
      setEditPlan({ prompt: text, sel, plan, n });
      setEdit({ kind: "idle" });
    } catch (err) {
      setEdit({ kind: "error", message: `Couldn't plan the change: ${err instanceof Error ? err.message : String(err)}` });
    }
  };
  const runEditPlan = async (plan: ApprovedPlan, n: number) => {
    const draft = editPlan;
    if (!draft || pending) return;
    setEditPlan(null);
    setUndoable(false);
    setUndoNote(null);
    if (n > 1) {
      await runVariants(draft.sel as EditSelection, draft.prompt, n, undefined, comparison(), plan);
      return;
    }
    // On failure, keep the plan so the designer can run it again.
    const onFail = () => setEditPlan(draft);
    if (await runEdit(draft.sel, draft.prompt, undefined, [], undefined, undefined, undefined, undefined, plan, { onFail })) setPrompt("");
  };
  return { editPlan, setEditPlan, planEditFirst, runEditPlan };
}
