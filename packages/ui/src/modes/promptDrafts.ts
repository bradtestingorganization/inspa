/** Puts a prototype made from Chat on the canvas, beside the pages. */
import type { DocStore, FramesStore } from "@inspa/editor";
import type { CanvasApi } from "../api/canvas.js";
import type { PrototypeInfo } from "../api/prototypes.js";
import { addScreen, type WorkspaceDoc } from "../canvasModel.js";
import { docOf } from "../editor2/EditorHost.js";
import { factsOf } from "../editor2/hostFrames.js";

/** The layout with a draft frame for screen draft `made` (its harness route), right of everything; the same if one shows it. */
export function withFirstDraft(ws: WorkspaceDoc, made: Pick<PrototypeInfo, "route" | "slug">): { ws: WorkspaceDoc; id: string | null } {
  if (ws.screens.some((s) => s.route === made.route)) return { ws, id: null };
  const added = addScreen(ws, made.route, "desktop");
  return { ws: { ...added.doc, screens: added.doc.screens.map((s) => (s.id === added.id ? { ...s, label: made.slug } : s)) }, id: added.id };
}

/** Saves a draft frame for a new screen draft in the layout and draws it at once (the doc and its facts). */
export async function placeFirstDraft(
  api: Pick<CanvasApi, "getWorkspace" | "saveWorkspace">,
  doc: Pick<DocStore, "getState">,
  facts: Pick<FramesStore, "getState">,
  appUrl: () => Promise<string | null>,
  made: PrototypeInfo,
): Promise<void> {
  if (!api.getWorkspace || !api.saveWorkspace) return;
  const [{ workspace }, url] = await Promise.all([api.getWorkspace(), appUrl()]);
  const next = withFirstDraft(workspace, made);
  if (!next.id) return;
  const saved = await api.saveWorkspace(next.ws);
  const frame = docOf(saved, url).frames.find((f) => f.id === next.id);
  if (frame) doc.getState().mirror({ frames: [...doc.getState().frames.filter((f) => f.id !== frame.id), frame] });
  const mine = factsOf(saved)[next.id];
  if (mine) facts.getState().mirror({ frames: { ...facts.getState().frames, [next.id]: mine } });
}
