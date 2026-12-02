/**
 * Landing ink ripple geometry (V3-09 MO-RN-10, T-RN-04): computes changed-region boxes in canvas space for a newly
 * landed run. Boxes on the same frame whose edges overlap (or touch within 2 px) union into one box, and any excess
 * beyond 3 per frame is merged so a frame gets at most 3 ripples. Runs that made no visual change produce none.
 */
import type { Frame } from "../doc.js";
import type { ElementRef } from "../overlay/selection.js";
import { fileOf } from "./editing.js";
import type { Run } from "./store.js";

/** Maximum ink ripples spawned on a single frame per landing (MO-RN-10). */
export const MAX_RIPPLES_PER_FRAME = 3;
export const RIPPLE_MS = 700;
export const RIPPLE_STAGGER_MS = 80;
export const RIPPLE_REDUCED_MS = 400;

export interface RippleBox {
  key: string;
  frameId: string;
  /** Coordinates in canvas space (`frame.x + box.x`, `frame.y + box.y`). */
  x: number;
  y: number;
  width: number;
  height: number;
}

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

function sameSourceOrFile(candidateSrc: string, run: Pick<Run, "src" | "file" | "changed">): boolean {
  if (run.src) {
    if (candidateSrc === run.src || candidateSrc.endsWith(`/${run.src}`) || run.src.endsWith(`/${candidateSrc}`)) return true;
  }
  const candidateFile = fileOf(candidateSrc);
  const files = [...(run.file ? [fileOf(run.file)] : []), ...(run.changed?.map(fileOf) ?? [])];
  return files.some((f) => candidateFile === f || candidateFile.endsWith(`/${f}`) || f.endsWith(`/${candidateFile}`));
}

function unionRect(a: Rect, b: Rect): Rect {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  const right = Math.max(a.x + a.width, b.x + b.width);
  const bottom = Math.max(a.y + a.height, b.y + b.height);
  return { x, y, width: right - x, height: bottom - y };
}

function overlaps(a: Rect, b: Rect, pad = 2): boolean {
  return a.x <= b.x + b.width + pad && b.x <= a.x + a.width + pad && a.y <= b.y + b.height + pad && b.y <= a.y + a.height + pad;
}

function mergePerFrame(rects: Rect[]): Rect[] {
  const list = [...rects];
  // 1. Merge all overlapping or touching boxes first.
  let merged = true;
  while (merged) {
    merged = false;
    for (let i = 0; i < list.length && !merged; i++) {
      for (let j = i + 1; j < list.length; j++) {
        if (overlaps(list[i]!, list[j]!)) {
          list[i] = unionRect(list[i]!, list[j]!);
          list.splice(j, 1);
          merged = true;
          break;
        }
      }
    }
  }
  // 2. If more than MAX_RIPPLES_PER_FRAME remain, merge the pair adding the smallest area.
  while (list.length > MAX_RIPPLES_PER_FRAME) {
    let bestI = 0;
    let bestJ = 1;
    let bestCost = Number.POSITIVE_INFINITY;
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const u = unionRect(list[i]!, list[j]!);
        const cost = u.width * u.height - (list[i]!.width * list[i]!.height + list[j]!.width * list[j]!.height);
        if (cost < bestCost) {
          bestCost = cost;
          bestI = i;
          bestJ = j;
        }
      }
    }
    list[bestI] = unionRect(list[bestI]!, list[bestJ]!);
    list.splice(bestJ, 1);
  }
  return list;
}

/**
 * Computes canvas-space ripple boxes for a landed run given rendered element candidates.
 * Returns empty when the run is not landed or matches no rendered element (no visual change).
 */
export function rippleBoxes(
  run: Pick<Run, "id" | "state" | "src" | "file" | "changed">,
  frames: readonly Frame[],
  candidates: readonly ElementRef[],
): RippleBox[] {
  if (run.state !== "landed") return [];
  const frameMap = new Map(frames.map((f) => [f.id, f]));
  const byFrame = new Map<string, Rect[]>();
  for (const el of candidates) {
    if (el.box.width <= 0 || el.box.height <= 0) continue;
    const f = frameMap.get(el.frameId);
    if (!f || f.id.startsWith("option-")) continue;
    if (!sameSourceOrFile(el.src, run)) continue;
    let arr = byFrame.get(f.id);
    if (!arr) {
      arr = [];
      byFrame.set(f.id, arr);
    }
    arr.push({ x: el.box.x, y: el.box.y, width: el.box.width, height: el.box.height });
  }
  const out: RippleBox[] = [];
  for (const [frameId, rects] of byFrame) {
    const f = frameMap.get(frameId)!;
    const unioned = mergePerFrame(rects);
    unioned.forEach((r, idx) => {
      out.push({
        key: `${run.id}:${frameId}:${idx}`,
        frameId,
        x: f.x + r.x,
        y: f.y + r.y,
        width: r.width,
        height: r.height,
      });
    });
  }
  return out;
}
