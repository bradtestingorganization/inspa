/**
 * Compare (E11 RN-8 options, E04 FR-11 "Compare with main"): a before and after slider inside a frame. The other
 * version (the original, or main) is drawn over the frame, shown up to a draggable line; ← → move the line, Esc or
 * Close leaves. The other side is a live app URL or another frame's source, so it is the real thing, not a picture.
 */
import { useRef, useState, useSyncExternalStore } from "react";
import { useDoc } from "../stores.js";

export interface CompareTarget {
  /** The frame the slider sits in. */
  frameId: string;
  /** What shows left of the line: another frame (by id) or a URL, with the name for its label. */
  other: { frameId: string } | { src: string; label: string };
  /** The label for the frame's own side. */
  label?: string;
}

let current: CompareTarget | null = null;
const listeners = new Set<() => void>();
const set = (c: CompareTarget | null) => {
  current = c;
  listeners.forEach((l) => l());
};

export const openCompare = (c: CompareTarget) => set(c);
export const closeCompare = () => set(null);
export const useCompare = () =>
  useSyncExternalStore(
    (cb) => (listeners.add(cb), () => listeners.delete(cb)),
    () => current,
    () => current,
  );

export function CompareSlider({ frameId }: { frameId: string }) {
  const cmp = useCompare();
  const frames = useDoc((s) => s.frames);
  if (!cmp || cmp.frameId !== frameId) return null;
  const f = frames.find((x) => x.id === frameId);
  const o = "frameId" in cmp.other ? frames.find((x) => x.id === (cmp.other as { frameId: string }).frameId) : null;
  const src = "src" in cmp.other ? cmp.other.src : (o?.src ?? null);
  const label = "label" in cmp.other ? cmp.other.label : (o?.name ?? "Original");
  if (!f) return null;
  return <Slider w={f.w} h={f.h} src={src} before={label} after={cmp.label ?? f.name} />;
}

function Slider({ w, h, src, before, after }: { w: number; h: number; src: string | null; before: string; after: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState(0.5);
  const move = (x: number) => {
    const r = box.current?.getBoundingClientRect();
    if (r && r.width) setAt(Math.min(1, Math.max(0, (x - r.left) / r.width)));
  };
  return (
    <div ref={box} className="ed-cmp" data-testid="compare-slider" onPointerDown={(e) => e.stopPropagation()}>
      <div className="ed-cmp-pane" style={{ clipPath: `inset(0 ${(1 - at) * 100}% 0 0)` }}>
        {src ? (
          <iframe className="ed-cmp-app" src={src} title={`${before} (before)`} tabIndex={-1} width={w} height={h} />
        ) : (
          <span className="ed-cmp-none">No page to compare with</span>
        )}
      </div>
      <span className="ed-cmp-tag ed-cmp-tag--a">{before}</span>
      <span className="ed-cmp-tag ed-cmp-tag--b">{after}</span>
      <div
        className="ed-cmp-line"
        style={{ left: `${at * 100}%` }}
        role="slider"
        tabIndex={0}
        aria-label="Compare"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(at * 100)}
        data-testid="compare-handle"
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          move(e.clientX);
        }}
        onPointerMove={(e) => e.buttons && move(e.clientX)}
        onKeyDown={(e) => {
          if (e.key === "ArrowLeft") setAt((v) => Math.max(0, v - 0.05));
          else if (e.key === "ArrowRight") setAt((v) => Math.min(1, v + 0.05));
          else if (e.key === "Escape") closeCompare();
          else return;
          e.preventDefault();
          e.stopPropagation();
        }}
      />
      <button type="button" className="ip-kit-btn ip-kit-btn--sm ed-cmp-x" onClick={closeCompare} data-testid="compare-close">
        Close compare
      </button>
    </div>
  );
}
