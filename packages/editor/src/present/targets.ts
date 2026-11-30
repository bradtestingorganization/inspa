/**
 * What the Crit deck and Export act on when nothing says: the selected frames; else the picked flow's steps; else every
 * screen (a draft has no page to shoot, so it is left out). Pure.
 */
import type { DocStore, Frame } from "../doc.js";
import type { ViewStore } from "../view.js";

export function toolTargets(selection: readonly string[], frames: readonly Frame[], flowSteps?: readonly string[] | null): string[] {
  const live = new Set(frames.filter((f) => !f.draft).map((f) => f.id));
  const pick = (ids: readonly string[]) => ids.filter((id) => live.has(id));
  const sel = pick(selection);
  if (sel.length) return frames.filter((f) => sel.includes(f.id)).map((f) => f.id);
  const flow = pick(flowSteps ?? []);
  if (flow.length) return flow;
  return frames.filter((f) => live.has(f.id)).map((f) => f.id);
}

/** The same, read from the stores now (for a menu or a command that has no React around it). */
export function targetsNow(view: ViewStore, doc: DocStore): string[] {
  const v = view.getState();
  const d = doc.getState();
  return toolTargets(v.selection, d.frames, d.flows.find((f) => f.id === v.flow)?.steps ?? null);
}
