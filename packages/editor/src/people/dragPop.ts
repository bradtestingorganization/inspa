/**
 * Dragging a comment window (the new-comment box and the thread) by its header strip. The window sits at its pin
 * (the frame loop places it); the drag only adds an offset on top, kept while the window is open and dropped with it.
 * `clampOffset` keeps the dragged window inside its host; `cancelComment` is the new-comment box's Cancel / Esc.
 */
import { useCallback, useRef, type PointerEvent as ReactPointerEvent } from "react";

export interface Pt {
  x: number;
  y: number;
}

/** The offset that keeps a window at `base` (its top-left) plus `off` inside a host, `edge` px from each side. */
export function clampOffset(base: Pt, off: Pt, size: { w: number; h: number }, host: { w: number; h: number }, edge = 8): Pt {
  const fit = (b: number, o: number, s: number, h: number) => Math.max(edge - b, Math.min(o, h - s - edge - b));
  return { x: fit(base.x, off.x, size.w, host.w), y: fit(base.y, off.y, size.h, host.h) };
}

/** Cancel on the new-comment box (or Esc): the draft and the pending pin go; the tool stays on only with Shift. */
export function cancelComment<T>(s: { target: T | null; text: string; commenting: boolean }, keepTool: boolean) {
  return { target: null, text: "", commenting: keepTool ? s.commenting : false };
}

/** Pointer-capture drag of a window by a handle. `off` is read by the placing loop; the handle never moves anything itself. */
export function useDragHandle(shared?: { current: Pt }) {
  const own = useRef<Pt>({ x: 0, y: 0 });
  const off = shared ?? own;
  const from = useRef<{ px: number; py: number; ox: number; oy: number } | null>(null);
  const handle = useCallback(
    () => ({
      onPointerDown: (e: ReactPointerEvent<HTMLElement>) => {
        if (e.button !== 0 || (e.target as HTMLElement).closest("button, textarea, input, a")) return;
        e.currentTarget.setPointerCapture?.(e.pointerId);
        from.current = { px: e.clientX, py: e.clientY, ox: off.current.x, oy: off.current.y };
      },
      onPointerMove: (e: ReactPointerEvent<HTMLElement>) => {
        const f = from.current;
        if (f) off.current = { x: f.ox + e.clientX - f.px, y: f.oy + e.clientY - f.py };
      },
      onPointerUp: (e: ReactPointerEvent<HTMLElement>) => {
        from.current = null;
        e.currentTarget.releasePointerCapture?.(e.pointerId);
      },
      onPointerCancel: () => void (from.current = null),
    }),
    [off],
  );
  return { off, handle };
}
