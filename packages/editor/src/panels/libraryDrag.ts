/**
 * Dragging a Library card onto the canvas (master doc › E08 PN-5: "Drag onto a frame": writes the import and the
 * element). Frames are shielded, so the page can't take the drop: while a card is dragged, the canvas element hears
 * the drop, finds the live frame under the pointer, asks that frame for its boxes (`inspa:get-boxes`) and hit-tests
 * the point (overlay/hit.ts). The top quarter of the element means before it, the bottom quarter after it, the middle
 * inside it. Pure geometry here; the listeners are LibraryPanel's.
 */
import type { MarkBox } from "@inspa/protocol";
import type { Frame } from "../doc.js";
import { iframeOf } from "../layers/LayersPanel.js";
import { createBridge, frameOrigin } from "../overlay/bridge.js";
import { buildTree, hitTest, type BoxTree } from "../overlay/hit.js";

/** The data type a dragged card carries. */
export const CARD_MIME = "application/x-inspa-component";

export interface DropSpot {
  frameId: string;
  /** Where to insert: the instance's call site when it is one, else its source. */
  site: string;
  where: "before" | "after" | "inside";
  /** The element, as the code names it. */
  name: string;
}

/** Before, after or inside, from where in the element's box the point is. */
export function whereIn(box: { y: number; height: number }, y: number): "before" | "after" | "inside" {
  const t = (y - box.y) / Math.max(1, box.height);
  return t < 0.25 ? "before" : t > 0.75 ? "after" : "inside";
}

/** The live frame (not a draft) under a screen point, with the point in the frame's own px. */
export function frameAt(
  frames: readonly Frame[],
  camera: { x: number; y: number; zoom: number },
  canvas: { left: number; top: number },
  clientX: number,
  clientY: number,
): { frame: Frame; x: number; y: number } | null {
  const wx = (clientX - canvas.left - camera.x) / camera.zoom;
  const wy = (clientY - canvas.top - camera.y) / camera.zoom;
  for (let k = frames.length - 1; k >= 0; k--) {
    const f = frames[k]!;
    if (f.draft || !f.src || wx < f.x || wy < f.y || wx >= f.x + f.w || wy >= f.y + f.h) continue;
    return { frame: f, x: wx - f.x, y: wy - f.y };
  }
  return null;
}

/** The frame's element boxes as a tree (`inspa:get-boxes`), or null when the frame doesn't answer. */
export async function boxTreeOf(frame: Frame): Promise<BoxTree | null> {
  const origin = frame.src ? frameOrigin(frame.src, location.href) : null;
  if (!origin) return null;
  const bridge = createBridge(window, () => iframeOf(frame.id)?.contentWindow, origin);
  try {
    const m = await bridge.request({ type: "inspa:get-boxes" }, "inspa:boxes", 2000);
    return m ? buildTree(m.boxes as MarkBox[]) : null;
  } finally {
    bridge.close();
  }
}

/** The element a drop at (x, y) of `frame` lands on, or null when the frame doesn't answer or nothing is there. */
export async function spotIn(frame: Frame, x: number, y: number): Promise<DropSpot | null> {
  const tree = await boxTreeOf(frame);
  const hit = tree && hitTest(tree, x, y, true);
  if (!hit) return null;
  const b = hit.box;
  return { frameId: frame.id, site: b.usage ?? b.src, where: whereIn(b, y), name: b.component || b.tag };
}
