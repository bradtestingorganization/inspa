/**
 * Visual compare (#214): before vs. after screenshots of a session step, or of the whole
 * session (base vs. final), in three modes:
 *
 * - **Slider**: the after shot over the before shot, revealed up to a draggable line.
 * - **Side by side**: before and after next to each other.
 * - **Onion skin**: the after shot over the before shot at an adjustable opacity.
 *
 * Element or screen (#1369): a change made on a selection opens on the element's close-up, with
 * one switch to the screen. The three modes stay, and the last one used is remembered. Under the
 * images it says what both sides were shot in (viewport, theme, route with its data state).
 * Without screenshots it says so, and why ("no screenshots (no screenshot browser (offline))").
 * The core/CLI side lives in core's `session/shots.ts` and `GET /api/session/shots`.
 */
import { useEffect, useState } from "react";
import type { SessionShots } from "./api.js";
import { conditionsText } from "./ChangeShots.js";

export type CompareMode = "slider" | "side" | "onion";

export interface ComparePair {
  label: "Element" | "Screen";
  before: string;
  after: string;
}

export interface CompareView {
  title: string;
  /** The first pair is the one the view opens on. */
  pairs: ComparePair[];
  /** Why there is nothing to compare (set when `pairs` is empty). */
  reason?: string;
  /** What both sides were shot in, e.g. `1280 × 800 · dark theme · /invoices` (#1369). */
  conditions?: string;
}

/** Where the last compare mode is remembered (#1369). */
export const COMPARE_MODE_KEY = "inspa:compare-mode";

function savedMode(): CompareMode | null {
  try {
    const v = window.localStorage.getItem(COMPARE_MODE_KEY);
    return v === "slider" || v === "side" || v === "onion" ? v : null;
  } catch {
    return null;
  }
}

const NO_STEP_SHOTS = "no screenshots were taken for this step: only prompt edits are screenshotted, and a step that was redone or rebuilt loses its shots";

/** What to compare for step `n` of the session. */
export function stepCompare(shots: SessionShots, n: number): CompareView {
  const title = `Step ${n}: before / after`;
  const step = shots.steps.find((s) => s.n === n);
  if (!step) return { title, pairs: [], reason: NO_STEP_SHOTS };
  const { before = {}, after = {} } = step;
  const pairs: ComparePair[] = [];
  // The element first: a change made on a selection opens on it (#1369).
  if (before.element && after.element) pairs.push({ label: "Element", before: before.element, after: after.element });
  if (before.page && after.page) pairs.push({ label: "Screen", before: before.page, after: after.page });
  const conditions = conditionsText(step.conditions);
  if (pairs.length) return { title, pairs, ...(conditions ? { conditions } : {}) };
  return { title, pairs, reason: before.skipped ?? after.skipped ?? (step.pending ? "the after shot is still being taken" : NO_STEP_SHOTS) };
}

/** The whole session: its start vs. its current state (the session handoff's base vs. final). */
export function sessionCompareView(shots: SessionShots): CompareView {
  const { before, after, fromStep } = shots.compare;
  const title = fromStep && fromStep > 1 ? `Session: before step ${fromStep} / now` : "Session: start / now";
  if (before && after) return { title, pairs: [{ label: "Screen", before, after }] };
  const skipped = shots.steps.map((s) => s.before?.skipped ?? s.after?.skipped).find(Boolean);
  return { title, pairs: [], reason: skipped ?? "no step of this session has screenshots yet" };
}

const MODES: Array<{ mode: CompareMode; label: string }> = [
  { mode: "slider", label: "Slider" },
  { mode: "side", label: "Side by side" },
  { mode: "onion", label: "Onion skin" },
];

export interface VisualCompareProps {
  view: CompareView;
  onClose: () => void;
  /** Starting mode. Default: the last one used, else slider. */
  initialMode?: CompareMode;
}

export function VisualCompare({ view, onClose, initialMode }: VisualCompareProps) {
  const [mode, setModeState] = useState<CompareMode>(() => initialMode ?? savedMode() ?? "slider");
  const setMode = (m: CompareMode) => {
    setModeState(m);
    try {
      window.localStorage.setItem(COMPARE_MODE_KEY, m);
    } catch {
      /* private mode: the choice lasts for this view */
    }
  };
  const [which, setWhich] = useState(0);
  const [pos, setPos] = useState(50);
  const [opacity, setOpacity] = useState(50);
  const pair = view.pairs[Math.min(which, view.pairs.length - 1)];

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="ip-compare-backdrop" onClick={onClose}>
      <div
        className="ip-compare"
        role="dialog"
        aria-modal="true"
        aria-label={view.title}
        data-testid="visual-compare"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="ip-compare-bar">
          <strong className="ip-compare-title">{view.title}</strong>
          {pair && (
            <div className="ip-compare-modes" role="group" aria-label="Compare mode">
              {MODES.map((m) => (
                <button
                  key={m.mode}
                  type="button"
                  aria-pressed={mode === m.mode}
                  className={mode === m.mode ? "ip-compare-on" : undefined}
                  onClick={() => setMode(m.mode)}
                >
                  {m.label}
                </button>
              ))}
            </div>
          )}
          {view.pairs.length > 1 && (
            <div className="ip-compare-modes" role="group" aria-label="Screenshot">
              {view.pairs.map((p, i) => (
                <button key={p.label} type="button" aria-pressed={pair === p} onClick={() => setWhich(i)}>
                  {p.label}
                </button>
              ))}
            </div>
          )}
          <button type="button" className="ip-compare-close" onClick={onClose} aria-label="Close compare">
            ✕
          </button>
        </div>

        {!pair ? (
          <p className="ip-compare-empty" data-testid="compare-empty">
            No screenshots ({view.reason ?? "none were taken"}).
          </p>
        ) : mode === "side" ? (
          <div className="ip-compare-side" data-testid="compare-side">
            <figure>
              <figcaption>Before</figcaption>
              <img src={pair.before} alt={`${pair.label} before`} />
            </figure>
            <figure>
              <figcaption>After</figcaption>
              <img src={pair.after} alt={`${pair.label} after`} />
            </figure>
          </div>
        ) : (
          <>
            <div className="ip-compare-stack" data-testid={`compare-${mode}`}>
              <img src={pair.before} alt={`${pair.label} before`} />
              <img
                className="ip-compare-top"
                src={pair.after}
                alt={`${pair.label} after`}
                style={mode === "slider" ? { clipPath: `inset(0 0 0 ${pos}%)` } : { opacity: opacity / 100 }}
              />
              {mode === "slider" && <div className="ip-compare-line" style={{ left: `${pos}%` }} aria-hidden="true" />}
            </div>
            <label className="ip-compare-range">
              {mode === "slider" ? "Before ◂ ▸ After" : "Opacity of after"}
              <input
                type="range"
                min={0}
                max={100}
                value={mode === "slider" ? pos : opacity}
                aria-label={mode === "slider" ? "Slider position" : "After opacity"}
                onChange={(e) => (mode === "slider" ? setPos : setOpacity)(Number(e.target.value))}
              />
            </label>
          </>
        )}
        {pair && view.conditions && (
          <p className="ip-compare-conditions" data-testid="compare-conditions">
            Before and after were both shot at {view.conditions}.
          </p>
        )}
      </div>
    </div>
  );
}
