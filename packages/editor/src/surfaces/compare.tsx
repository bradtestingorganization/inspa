/**
 * Compare (V3-10 MO-HI-6/7, T-HI-08; E11 RN-8 options; E04 FR-11): before-and-after slider inside a frame.
 * Works with live URLs/frames OR History step shots, wipes in on mount (`clip-path`), has a 26 px draggable knob
 * (`role="slider"`), moves 1:1 while dragging with snap settle on release, and steps 10% on ← / →.
 */
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useAppLook } from "../frames/facts.js";
import { useCommands, useDoc } from "../stores.js";

export interface CompareTarget {
  /** The frame the slider sits in. */
  frameId: string;
  /** What shows on the comparison side: another frame, a URL, or a History step's before/after shots. */
  other: { frameId: string } | { src: string; label: string } | { stepN: number; label?: string };
  /** The label for the frame's own (after) side. */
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

const KEY_STEP = 0.1;

export function CompareSlider({ frameId }: { frameId: string }) {
  const cmp = useCompare();
  const frames = useDoc((s) => s.frames);
  if (!cmp || cmp.frameId !== frameId) return null;
  const f = frames.find((x) => x.id === frameId);
  if (!f) return null;
  if ("stepN" in cmp.other) {
    return (
      <StepSlider
        key={`${frameId}-${cmp.other.stepN}`}
        w={f.w}
        h={f.h}
        stepN={cmp.other.stepN}
        before={cmp.other.label ?? "Before"}
        after={cmp.label ?? "After"}
      />
    );
  }
  const o = "frameId" in cmp.other ? frames.find((x) => x.id === (cmp.other as { frameId: string }).frameId) : null;
  const src = "src" in cmp.other ? cmp.other.src : (o?.src ?? null);
  const label = "label" in cmp.other ? cmp.other.label : (o?.name ?? "Original");
  return <Slider page={f.id} w={f.w} h={f.h} src={src} before={label} after={cmp.label ?? f.name} />;
}

function StepSlider({ w, h, stepN, before, after }: { w: number; h: number; stepN: number; before: string; after: string }) {
  const { loadStepShots } = useCommands();
  const [shots, setShots] = useState<{ before?: string; after?: string } | null>(null);
  useEffect(() => {
    let live = true;
    if (!loadStepShots) {
      setShots({});
      return;
    }
    loadStepShots(stepN).then(
      (r) => live && setShots({ ...(r.before ? { before: r.before } : {}), ...(r.after ? { after: r.after } : {}) }),
      () => live && setShots({}),
    );
    return () => {
      live = false;
    };
  }, [stepN, loadStepShots]);
  return <Slider w={w} h={h} src={null} beforeImg={shots?.before} afterImg={shots?.after} before={before} after={after} />;
}

/** `afterSrc`: the after side is an app too (Compare), and the slider has no Close of its own. */
export function Slider({
  w,
  h,
  src,
  afterSrc,
  beforeImg,
  afterImg,
  before,
  after,
  page = "",
}: {
  /** The page it compares, for the theme it is looked at in. */
  page?: string;
  w: number;
  h: number;
  src: string | null;
  afterSrc?: string;
  beforeImg?: string;
  afterImg?: string;
  before: string;
  after: string;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState(0.5);
  const [dragging, setDragging] = useState(false);
  const { name, colorScheme } = useAppLook(page);
  const move = (x: number, snapRound = false) => {
    const r = box.current?.getBoundingClientRect();
    if (!r || !r.width) return;
    const raw = Math.min(1, Math.max(0, (x - r.left) / r.width));
    setAt(snapRound ? Math.round(raw * 100) / 100 : raw);
  };
  return (
    <div ref={box} className="ed-cmp" data-testid="compare-slider" data-dragging={dragging ? "" : undefined} onPointerDown={(e) => e.stopPropagation()}>
      {afterSrc && (
        <iframe name={name} style={{ colorScheme }} className="ed-cmp-app" src={afterSrc} title={`${after} (after)`} tabIndex={-1} width={w} height={h} />
      )}
      {afterImg && <img className="ed-cmp-img" src={afterImg} alt={`${after} screen`} draggable={false} />}
      <div className="ed-cmp-pane" style={{ clipPath: `inset(0 ${(1 - at) * 100}% 0 0)` }}>
        {src ? (
          <iframe name={name} style={{ colorScheme }} className="ed-cmp-app" src={src} title={`${before} (before)`} tabIndex={-1} width={w} height={h} />
        ) : beforeImg ? (
          <img className="ed-cmp-img" src={beforeImg} alt={`${before} screen`} draggable={false} />
        ) : (
          <span className="ed-cmp-none">{before}</span>
        )}
      </div>
      <span className="ed-cmp-tag ed-cmp-tag--a">{before}</span>
      <span className="ed-cmp-tag ed-cmp-tag--b">{after}</span>
      <div
        className="ed-cmp-line"
        style={{ left: `${at * 100}%` }}
        role="slider"
        tabIndex={0}
        aria-label="Before and after"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(at * 100)}
        data-testid="compare-handle"
        onPointerDown={(e) => {
          setDragging(true);
          try {
            e.currentTarget.setPointerCapture(e.pointerId);
          } catch {
            // synthetic pointer
          }
          move(e.clientX);
        }}
        onPointerMove={(e) => e.buttons && move(e.clientX)}
        onPointerUp={(e) => {
          setDragging(false);
          move(e.clientX, true);
        }}
        onPointerCancel={() => setDragging(false)}
        onKeyDown={(e) => {
          if (e.key === "ArrowLeft") setAt((v) => Math.max(0, Math.round((v - KEY_STEP) * 100) / 100));
          else if (e.key === "ArrowRight") setAt((v) => Math.min(1, Math.round((v + KEY_STEP) * 100) / 100));
          else if (e.key === "Escape") closeCompare();
          else return;
          e.preventDefault();
          e.stopPropagation();
        }}
      >
        <span className="ed-cmp-knob" aria-hidden="true">
          <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
            <path d="M6 4L2.5 8 6 12M10 4l3.5 4L10 12" />
          </svg>
        </span>
      </div>
      {afterSrc ? null : (
        <button type="button" className="ip-kit-btn ip-kit-btn--sm ed-cmp-x" onClick={closeCompare} data-testid="compare-close">
          Close compare
        </button>
      )}
    </div>
  );
}
