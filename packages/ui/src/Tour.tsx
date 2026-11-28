/**
 * Try the loop (Ink v8, ui-revamp §12.9): a short checklist at the foot of the left panel that ticks itself as the
 * designer does each step for real: select, prompt, 3 options, Design, a note, Hand off. Its state is per browser
 * (`localStorage`); it can be folded to the next step, or closed for good.
 */
import { useCallback, useEffect, useLayoutEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Icon } from "./Icon.js";

export const TOUR_STEPS = [
  { id: "select", text: "Click any element in your app to select it" },
  { id: "prompt", text: "Describe a change in the bar below and press ↵" },
  { id: "options", text: "Ask for 3 options instead, then Pick one" },
  { id: "design", text: "Choose Design (the second tool) and drag a padding handle" },
  { id: "note", text: "Press N and leave a note for the engineer" },
  { id: "handoff", text: "Hand off the session as one branch and draft PR" },
] as const;

export type TourStep = (typeof TOUR_STEPS)[number]["id"];

const KEY = "inspa:tour";

interface TourState {
  done: TourStep[];
  open: boolean;
  closed: boolean;
}

function load(): TourState {
  try {
    const v = JSON.parse(globalThis.localStorage?.getItem(KEY) ?? "null") as Partial<TourState> | null;
    if (v && Array.isArray(v.done)) return { done: v.done.filter((d): d is TourStep => TOUR_STEPS.some((s) => s.id === d)), open: !!v.open, closed: !!v.closed };
  } catch {
    /* none, or storage blocked */
  }
  return { done: [], open: false, closed: false };
}

function save(s: TourState): void {
  try {
    globalThis.localStorage?.setItem(KEY, JSON.stringify(s));
  } catch {
    /* storage blocked: the tour lasts for this page */
  }
}

/** The tour's state, and `tick(step)` for the places where a step really happens. */
export function useTour() {
  const [state, setState] = useState<TourState>(load);
  useEffect(() => save(state), [state]);
  const tick = (step: TourStep) => setState((s) => (s.done.includes(step) ? s : { ...s, done: [...s.done, step] }));
  return { state, setState, tick };
}

export function Tour({ state, setState, onWatch }: Pick<ReturnType<typeof useTour>, "state" | "setState"> & { onWatch?: () => void }) {
  if (state.closed) return null;
  const next = TOUR_STEPS.find((s) => !state.done.includes(s.id));
  const shown = state.open || !next ? TOUR_STEPS : TOUR_STEPS.filter((s) => s.id === next.id);
  return (
    <section className="ip-tour" aria-label="Try the loop" data-testid="tour">
      <div className="ip-tour-head">
        <strong>{next ? "Try the loop" : "That is the whole loop"}</strong>
        <span className="ip-tour-count">
          {state.done.length}/{TOUR_STEPS.length}
        </span>
        {onWatch && (
          <button type="button" className="ip-icon-btn" aria-label="Watch the tour" title="Watch the tour: each step shown on the editor" data-testid="tour-watch" onClick={onWatch}>
            <Icon name="play" />
          </button>
        )}
        <button type="button" className="ip-icon-btn" aria-label={state.open ? "Show only the next step" : "Show every step"} onClick={() => setState((s) => ({ ...s, open: !s.open }))}>
          <Icon name={state.open ? "chevron-down" : "chevron-right"} />
        </button>
        <button type="button" className="ip-icon-btn" aria-label="Close the tour" onClick={() => setState((s) => ({ ...s, closed: true }))}>
          <Icon name="close" />
        </button>
      </div>
      <ol className="ip-tour-list">
        {shown.map((s) => {
          const done = state.done.includes(s.id);
          return (
            <li key={s.id} data-state={done ? "done" : next?.id === s.id ? "next" : undefined} data-testid={`tour-${s.id}`}>
              <span className="ip-tour-tick" aria-hidden="true">
                {done && <Icon name="tick" />}
              </span>
              <span>
                {s.text}
                {done && <span className="ip-sr-only"> (done)</span>}
              </span>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

/** Where each step happens in the editor, for the demo's spotlight. */
const TOUR_TARGET: Record<TourStep, (doc: Document) => Element | null> = {
  select: (d) => d.querySelector('iframe[title="Your app"]'),
  prompt: (d) => d.querySelector(".ip-dockbar") ?? d.querySelector('[aria-label="Describe the change"]'),
  options: (d) => d.querySelector(".ip-dock .ip-options"),
  design: (d) => d.querySelector('[data-testid="tools"]'),
  note: (d) => [...d.querySelectorAll('[role="tab"]')].find((t) => t.textContent?.trim().startsWith("Review")) ?? null,
  handoff: (d) => d.querySelector('[data-testid="topbar-handoff"]'),
};

/** How long each step of the demo stays up. */
export const TOUR_DEMO_MS = 4000;

/**
 * Watch the tour (Ink v8 §12.9): the loop shown on the editor itself. Each step lights up where it happens (the app,
 * the bar, the options, Design, Review, Hand off) with its line, and moves on by itself; arrows step, Esc stops.
 * Nothing is clicked or changed: the designer does the steps for real afterwards and the checklist ticks.
 */
export function TourDemo({ onClose }: { onClose: () => void }) {
  const [i, setI] = useState(0);
  const [paused, setPaused] = useState(false);
  const [rect, setRect] = useState<DOMRect | null>(null);
  const step = TOUR_STEPS[i]!;
  const go = useCallback((n: number) => (n >= TOUR_STEPS.length ? onClose() : setI(Math.max(0, n))), [onClose]);
  useLayoutEffect(() => {
    const measure = () => setRect(TOUR_TARGET[step.id](document)?.getBoundingClientRect() ?? null);
    measure();
    addEventListener("resize", measure);
    return () => removeEventListener("resize", measure);
  }, [step.id]);
  useEffect(() => {
    if (paused) return;
    const t = setTimeout(() => go(i + 1), TOUR_DEMO_MS);
    return () => clearTimeout(t);
  }, [i, paused, go]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      else if (e.key === "ArrowRight") go(i + 1);
      else if (e.key === "ArrowLeft") go(i - 1);
      else return;
      e.preventDefault();
      e.stopPropagation();
    };
    addEventListener("keydown", key, true);
    return () => removeEventListener("keydown", key, true);
  }, [i, go, onClose]);
  const pad = 6;
  const ring = rect && rect.width > 0 ? { left: rect.left - pad, top: rect.top - pad, width: rect.width + pad * 2, height: rect.height + pad * 2 } : null;
  // The caption sits under the spotlight, or above it when there is no room below.
  const below = !ring || ring.top + ring.height + 140 < innerHeight;
  const cap = ring ? { left: Math.min(Math.max(16, ring.left), innerWidth - 336), top: below ? ring.top + ring.height + 12 : Math.max(16, ring.top - 132) } : { left: innerWidth / 2 - 160, top: innerHeight / 2 - 60 };
  return createPortal(
    <div className="ip-tourdemo" data-testid="tour-demo" data-step={step.id} role="dialog" aria-modal="false" aria-label="The loop, step by step">
      {ring ? <div className="ip-tourdemo-ring" style={ring} aria-hidden="true" /> : <div className="ip-tourdemo-dim" aria-hidden="true" />}
      <div className="ip-tourdemo-cap" style={cap} onMouseEnter={() => setPaused(true)} onMouseLeave={() => setPaused(false)}>
        <span className="ip-tourdemo-count">
          {i + 1} of {TOUR_STEPS.length}
        </span>
        <p aria-live="polite">{step.text}</p>
        <div className="ip-tourdemo-bar" aria-hidden="true">
          <span key={`${i}-${paused}`} data-paused={paused || undefined} />
        </div>
        <div className="ip-tourdemo-actions">
          <button type="button" className="ip-toggle" onClick={onClose}>
            Stop
          </button>
          <span className="ip-grow" />
          <button type="button" className="ip-toggle" disabled={i === 0} onClick={() => go(i - 1)}>
            Back
          </button>
          <button type="button" className="ip-toggle" onClick={() => go(i + 1)} autoFocus>
            {i === TOUR_STEPS.length - 1 ? "Done" : "Next"}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
