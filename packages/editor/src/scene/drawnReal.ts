/**
 * Make it real on a drawn draft frame in a repo project (#1932, PF-Explore › P0-7): a top-level drawn frame on the
 * canvas becomes a new screen. The host asks the daemon for the page and its route (SR-6's make-page with the frame:
 * the scene made real on the repo's components and tokens, one session step) and puts a live screen where the frame
 * was; here the drawn frame leaves the scene in the same gesture. One ⌘Z takes it all back: the scene's undo brings
 * the frame back and, because that undo step carries the session step, takes the page and route back too.
 */
import type { Scene } from "@inspa/protocol";
import { CANVAS_ORIGIN, canvasScene, flushSceneSave } from "./canvasScene.js";
import { applyOp, readScene } from "./yscene.js";

/** A drawn top-level frame as the host needs it: its id, name and place on the canvas. */
export interface DrawnFrame {
  id: string;
  name: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

/** The host's Make it real on a drawn frame: the session step that wrote the page, or null when it was refused (it says why). */
export type MakeDrawnReal = (frame: DrawnFrame) => Promise<{ step: number } | null>;

/** The scene undo step's meta key that holds the made-real session step. */
const MADE_REAL = "inspa:made-real-step";

/** The top-level drawn frame among `ids` (the first that is one), else the one under `at` (canvas px), else null. */
export function drawnTopFrame(scene: Scene, ids: readonly string[], at?: { x: number; y: number } | null): DrawnFrame | null {
  const top = (id: string) => {
    const l = scene.layers[id];
    return l && l.kind === "frame" && l.parent === null && !l.hidden ? l : null;
  };
  let hit = ids.map(top).find(Boolean) ?? null;
  if (!hit && at) {
    const under = (scene.children[""] ?? Object.keys(scene.layers)).map(top).filter(Boolean);
    hit = [...under].reverse().find((l) => at.x >= l!.box.x && at.x <= l!.box.x + l!.box.w && at.y >= l!.box.y && at.y <= l!.box.y + l!.box.h) ?? null;
  }
  return hit ? { id: hit.id, name: hit.name ?? "Draft", x: hit.box.x, y: hit.box.y, w: hit.box.w, h: hit.box.h } : null;
}

/**
 * Makes `frame` real through `make` and, when it was, deletes it from the canvas scene as one undo step tagged with
 * the session step. The drawing is saved first, so the daemon reads what is on the canvas now.
 */
export async function makeDrawnFrameReal(frame: DrawnFrame, make: MakeDrawnReal): Promise<boolean> {
  await flushSceneSave().catch(() => undefined);
  const made = await make(frame);
  if (!made) return false;
  const { doc, undo } = canvasScene();
  if (!readScene(doc).layers[frame.id]) return true;
  const tag = (e: { stackItem: { meta: Map<unknown, unknown> } }) => e.stackItem.meta.set(MADE_REAL, made.step);
  undo.on("stack-item-added", tag);
  try {
    doc.transact(() => applyOp(doc, { op: "delete", id: frame.id }, CANVAS_ORIGIN), CANVAS_ORIGIN);
  } finally {
    undo.off("stack-item-added", tag);
  }
  return true;
}

/**
 * While bound, the canvas scene's Undo of a made-real step also takes back its session step (`revert`, History's
 * revert of that one step), and its Redo makes it again (`again`). Returns the unbind.
 */
export function bindMadeRealUndo(revert: (step: number) => void, again?: (step: number) => void): () => void {
  const { undo } = canvasScene();
  const on = (e: { stackItem: { meta: Map<unknown, unknown> }; type: "undo" | "redo" }) => {
    const step = e.stackItem.meta.get(MADE_REAL);
    if (typeof step !== "number") return;
    if (e.type === "undo") revert(step);
    else again?.(step);
  };
  undo.on("stack-item-popped", on);
  return () => undo.off("stack-item-popped", on);
}
