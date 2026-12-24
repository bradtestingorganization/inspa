/**
 * Remove one screen from a flow (the flow and the screen stay): the Flows panel's step row and the canvas's step badge
 * share it. Past-tense toast with Undo, which saves the flow as it was, so the step comes back at its place. The last
 * step is not removed here: an empty flow is a Delete flow, which the caller asks about.
 */
import { toast } from "../surfaces/toasts.js";
import type { EditorCommands } from "../stores.js";
import type { Flow } from "./flows.js";

export function removeStep(
  cmds: Pick<EditorCommands, "newFlow" | "removeFlowStep">,
  flow: Flow,
  frame: { id: string; name: string },
): "removed" | "last" | "none" {
  if (!cmds.removeFlowStep || !flow.steps.includes(frame.id)) return "none";
  if (flow.steps.length < 2) return "last";
  cmds.removeFlowStep(flow.id, frame.id);
  const { newFlow, removeFlowStep } = cmds;
  toast(`Removed ${frame.name} from ${flow.name}`, newFlow ? { undo: () => newFlow(flow), redo: () => removeFlowStep(flow.id, frame.id) } : {});
  return "removed";
}
