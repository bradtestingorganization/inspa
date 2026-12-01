/**
 * Flows, host side (#742; master doc › E05 Flow, FR-14): named paths through screens, kept in `inspa/canvas.json`'s
 * `flows` (core's WorkspaceFlow `{ id, name, screens }`) so the team shares them. Only screens can be steps: a draft
 * is not in the app yet, so it is left out of the saved flow.
 *
 * Writes go through `api.saveWorkspace` like the notes' (hostNotes.ts): the doc store is mirrored at once, each write
 * reads the layout fresh, the writes go one after another, and a failed one puts the flows back.
 */
import { readFlows, withoutStep, writeFlow, type DocStore, type EditorCommands, type Flow } from "@inspa/editor";
import type { InspaApi } from "../api.js";
import type { WorkspaceDoc } from "../canvasModel.js";

/** The layout's flows as the editor shows them, steps for screens that no longer exist dropped. */
export function flowsOf(ws: WorkspaceDoc): Flow[] {
  return readFlows(ws, new Set(ws.screens.map((s) => s.id)));
}

/** The layout with flow `f` added (or replaced, by id), keeping only its steps that are screens. */
export function withFlow(ws: WorkspaceDoc, f: Flow): WorkspaceDoc {
  const screens = new Set(ws.screens.map((s) => s.id));
  const saved = writeFlow({ ...f, steps: f.steps.filter((id) => screens.has(id)) });
  const flows = ws.flows ?? [];
  // A flow saved again keeps its place in the list (Undo of a removed step); a new one goes last.
  return { ...ws, flows: flows.some((x) => x.id === f.id) ? flows.map((x) => (x.id === f.id ? saved : x)) : [...flows, saved] };
}

/** The layout without flow `id` (its screens stay). */
export const withoutFlow = (ws: WorkspaceDoc, id: string): WorkspaceDoc => ({ ...ws, flows: (ws.flows ?? []).filter((x) => x.id !== id) });

/** The layout with `frameId` taken out of flow `id`'s steps; the screen stays. */
export function withoutFlowStep(ws: WorkspaceDoc, id: string, frameId: string): WorkspaceDoc {
  return { ...ws, flows: (ws.flows ?? []).map((x) => (x.id === id ? writeFlow(withoutStep({ id: x.id, name: x.name, steps: x.screens }, frameId)) : x)) };
}

/** The editor's flow commands over the layout; none without a layout to save to. */
export function flowsCommands(api: InspaApi, doc: DocStore): Pick<EditorCommands, "newFlow" | "removeFlow" | "removeFlowStep"> {
  if (!api.getWorkspace || !api.saveWorkspace) return {};
  let queue: Promise<void> = Promise.resolve();
  return {
    removeFlow: (id) => {
      const back = doc.getState().flows;
      doc.getState().mirror({ flows: back.filter((x) => x.id !== id) });
      queue = queue.then(async () => {
        try {
          const { workspace } = await api.getWorkspace!();
          await api.saveWorkspace!(withoutFlow(workspace, id));
        } catch {
          doc.getState().mirror({ flows: back });
        }
      });
    },
    removeFlowStep: (id, frameId) => {
      const back = doc.getState().flows;
      doc.getState().mirror({ flows: back.map((x) => (x.id === id ? withoutStep(x, frameId) : x)) });
      queue = queue.then(async () => {
        try {
          const { workspace } = await api.getWorkspace!();
          await api.saveWorkspace!(withoutFlowStep(workspace, id, frameId));
        } catch {
          doc.getState().mirror({ flows: back });
        }
      });
    },
    newFlow: (f) => {
      const back = doc.getState().flows;
      const screens = new Set(
        doc
          .getState()
          .frames.filter((fr) => !fr.draft)
          .map((fr) => fr.id),
      );
      const kept = { ...f, steps: f.steps.filter((id) => screens.has(id)) };
      doc.getState().mirror({ flows: back.some((x) => x.id === f.id) ? back.map((x) => (x.id === f.id ? kept : x)) : [...back, kept] });
      queue = queue.then(async () => {
        try {
          const { workspace } = await api.getWorkspace!();
          await api.saveWorkspace!(withFlow(workspace, f));
        } catch {
          // The read or the save failed: the flows go back, visibly (docs/polish.md).
          doc.getState().mirror({ flows: back });
        }
      });
    },
  };
}
