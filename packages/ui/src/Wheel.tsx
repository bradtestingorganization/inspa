/**
 * The wheel (#1360, ui-revamp §11.6): the omnibar's verbs at the pointer. Hold `Q` and a wheel
 * opens where the pointer is; its centre names what is under it (an element inside a screen, a
 * screen on the canvas, or the session over empty canvas). Six slices in fixed positions,
 * clockwise from the top: Ask, Options, Note, Ticket, Check, Open (`palette/verbs.ts`). Move
 * toward a slice and release to run it; releasing in the centre does nothing. A flick toward a
 * slice before the wheel is drawn (the hold threshold is {@link WHEEL_HOLD_MS}) runs it too.
 *
 * A slice that does not apply is dimmed and inert, never removed, so positions hold. The wheel is
 * pointer-only sugar: it is `aria-hidden`, adds nothing to the Tab order, and every slice runs
 * what the omnibar runs, so keyboard users lose nothing.
 *
 * - {@link wheelSlice}: which slice a pointer offset from the centre is over (pure, unit-tested).
 * - {@link useWheel}: the held key, the pointer, the flick and the release.
 *
 * The pointer is followed with a transparent layer over the whole window while `Q` is held, so
 * moves over the app's frame reach Inspa. The wheel is drawn in Inspa's window, never in the
 * app.
 */
import { type CSSProperties, type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { Icon } from "./Icon.js";
import type { OmnibarLevel } from "./palette/omnibar.js";
import { type Verb, type VerbId, VERBS } from "./palette/verbs.js";

/** Holding `Q` this long draws the wheel; a release before it is a flick (ms). */
export const WHEEL_HOLD_MS = 200;
/** Releasing within this distance of the centre does nothing (CSS px). */
export const WHEEL_DEAD_ZONE = 28;
/** How far from the centre a slice's label sits (CSS px). */
export const WHEEL_RADIUS = 92;

/**
 * The slice a pointer offset (`dx` right, `dy` down, from the wheel's centre) is over: 0 is the
 * top slice and they go clockwise, each `360 / count` degrees wide and centred on its position
 * (with six: Ask from -30° to 30°, Options from 30° to 90°, …). `null` inside the dead zone.
 */
export function wheelSlice(dx: number, dy: number, count: number = VERBS.length, dead: number = WHEEL_DEAD_ZONE): number | null {
  if (!Number.isFinite(dx) || !Number.isFinite(dy) || count < 1) return null;
  if (Math.hypot(dx, dy) < dead) return null;
  const width = 360 / count;
  // Clockwise from the top: straight up is 0°, right is 90°.
  const angle = ((Math.atan2(dx, -dy) * 180) / Math.PI + 360) % 360;
  return Math.floor(((angle + width / 2) % 360) / width) % count;
}

/** Where slice `i`'s label sits, as an offset from the centre. */
export function slicePosition(i: number, count: number = VERBS.length, radius: number = WHEEL_RADIUS): { x: number; y: number } {
  const a = (i * 2 * Math.PI) / count;
  return { x: Math.round(Math.sin(a) * radius), y: Math.round(-Math.cos(a) * radius) };
}

/** One slice for a target: what it runs, or why it is dimmed. */
export type WheelAction = { run: () => void } | { reason: string };

/** What the wheel opened on. */
export interface WheelTarget {
  level: OmnibarLevel;
  /** The centre's text: `<InvoiceTable>`, `/invoices`, the session's name. */
  label: string;
  /** Every verb, always: a verb that does not apply carries a `reason` and is dimmed. */
  actions: Record<VerbId, WheelAction>;
}

/** Where the pointer is, in this window's client coordinates; `null` when that isn't known yet. */
export type WheelPoint = { x: number; y: number } | null;

export interface UseWheelOptions<H> {
  /**
   * What is under the pointer. `under` is the topmost element of this window there (the wheel's
   * own layer aside), or null when the point isn't known yet; `hint` is whatever `hold` was given
   * (the app's frame says which element the pointer is on).
   */
  target: (at: WheelPoint, under: Element | null, hint: H | undefined) => WheelTarget | null;
}

export interface Wheel<H> {
  /** `Q` went down. `at`: where the pointer is, when the caller knows better than this window does. */
  hold: (at?: WheelPoint, hint?: H) => void;
  /** `Q` came up: run the slice the pointer is over. */
  release: () => void;
  cancel: () => void;
  /** `Q` is down (drawn or not). */
  held: boolean;
  /** Render this once, anywhere: it is fixed over the window. */
  layer: ReactNode;
}

interface Held {
  origin: WheelPoint;
  at: WheelPoint;
  target: WheelTarget | null;
}

const LEVEL_NAMES: Record<OmnibarLevel, string> = { session: "Session", screen: "Screen", element: "Element" };

export function useWheel<H = undefined>({ target }: UseWheelOptions<H>): Wheel<H> {
  /** The pointer in this window, as far as this window knows (it hears nothing while the pointer is over a frame). */
  const seen = useRef<{ x: number; y: number; stale: boolean } | null>(null);
  const held = useRef<(Held & { hint: H | undefined }) | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const layerEl = useRef<HTMLDivElement>(null);
  const resolve = useRef(target);
  resolve.current = target;
  /** Drawn state: `null` = not held; `drawn: false` = held, the layer is up, the wheel isn't drawn yet. */
  const [view, setView] = useState<{ drawn: boolean; origin: WheelPoint; target: WheelTarget | null; over: number | null } | null>(null);

  useEffect(() => {
    const move = (e: PointerEvent) => {
      seen.current = { x: e.clientX, y: e.clientY, stale: false };
    };
    // Over a frame this window stops hearing the pointer: what it last saw is the frame's edge.
    const over = (e: PointerEvent) => {
      if (e.target instanceof HTMLIFrameElement && seen.current) seen.current.stale = true;
    };
    window.addEventListener("pointermove", move, true);
    window.addEventListener("pointerover", over, true);
    return () => {
      window.removeEventListener("pointermove", move, true);
      window.removeEventListener("pointerover", over, true);
    };
  }, []);

  const under = (p: { x: number; y: number }): Element | null => {
    let stack: Element[] = [];
    try {
      // Not every document can hit-test (jsdom can't, and a polyfill of it may throw): then nothing is known to be there.
      if (typeof document.elementsFromPoint === "function") stack = document.elementsFromPoint(p.x, p.y);
    } catch {
      stack = [];
    }
    return stack.find((el) => !layerEl.current?.contains(el)) ?? null;
  };

  const cancel = useCallback(() => {
    if (timer.current !== undefined) clearTimeout(timer.current);
    timer.current = undefined;
    held.current = null;
    setView(null);
  }, []);

  const sliceAt = (h: Held): number | null => (h.origin && h.at ? wheelSlice(h.at.x - h.origin.x, h.at.y - h.origin.y) : null);

  const release = useCallback(() => {
    const h = held.current;
    if (!h) return;
    cancel();
    // Drawn or not: a flick toward a slice before the wheel shows runs it too.
    const i = sliceAt(h);
    const action = i === null || !h.target ? null : h.target.actions[VERBS[i]!.id];
    if (action && "run" in action) action.run();
  }, [cancel]);

  const hold = useCallback((at?: WheelPoint, hint?: H) => {
    if (held.current) return; // the key repeats while it is held
    const known = at ?? (seen.current && !seen.current.stale ? { x: seen.current.x, y: seen.current.y } : null);
    const h = { origin: known, at: known, hint, target: known ? resolve.current(known, under(known), hint) : hint !== undefined ? resolve.current(null, null, hint) : null };
    held.current = h;
    setView({ drawn: false, origin: h.origin, target: h.target, over: null });
    timer.current = setTimeout(() => {
      timer.current = undefined;
      const cur = held.current;
      if (cur) setView({ drawn: true, origin: cur.origin, target: cur.target, over: sliceAt(cur) });
    }, WHEEL_HOLD_MS);
  }, []);

  /** The layer heard the pointer: the first time is where the wheel opens, when that wasn't known. */
  const onPointer = (e: { clientX: number; clientY: number }) => {
    const h = held.current;
    if (!h) return;
    const p = { x: e.clientX, y: e.clientY };
    seen.current = { ...p, stale: false };
    if (!h.origin) {
      h.origin = p;
      h.target = resolve.current(p, under(p), h.hint);
    }
    h.at = p;
    setView((v) => (v ? { drawn: v.drawn, origin: h.origin, target: h.target, over: v.drawn ? sliceAt(h) : null } : v));
  };

  const active = view !== null;
  useEffect(() => {
    if (!active) return;
    const up = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() === "q") release();
      else if (e.key === "Escape") cancel();
    };
    const down = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        cancel();
      }
    };
    window.addEventListener("keyup", up, true);
    window.addEventListener("keydown", down, true);
    window.addEventListener("blur", cancel);
    return () => {
      window.removeEventListener("keyup", up, true);
      window.removeEventListener("keydown", down, true);
      window.removeEventListener("blur", cancel);
    };
  }, [active, release, cancel]);
  useEffect(() => () => clearTimeout(timer.current), []);

  const layer = view ? (
    <div ref={layerEl} className="ip-wheel-layer" data-testid="wheel-layer" aria-hidden="true" onPointerMove={onPointer} onPointerEnter={onPointer} onPointerDown={(e) => e.preventDefault()} onContextMenu={(e) => e.preventDefault()}>
      {view.drawn && view.origin && view.target && <WheelView at={view.origin} target={view.target} over={view.over} />}
    </div>
  ) : null;

  return { hold, release, cancel, held: active, layer };
}

/** The drawn wheel: the six slices around the target's name. */
export function WheelView({ at, target, over }: { at: { x: number; y: number }; target: WheelTarget; over: number | null }) {
  const width = 360 / VERBS.length;
  const lit = over !== null && "run" in target.actions[VERBS[over]!.id];
  return (
    <div className="ip-wheel" data-testid="wheel" data-level={target.level} data-over={over === null ? "" : VERBS[over]!.id} style={{ left: at.x, top: at.y }}>
      <div className="ip-wheel-ring" data-lit={lit || undefined} style={{ "--ip-wheel-from": `${(over ?? 0) * width - width / 2}deg`, "--ip-wheel-width": `${width}deg` } as CSSProperties} />
      {VERBS.map((v: Verb, i) => {
        const action = target.actions[v.id];
        const p = slicePosition(i);
        const dimmed = "reason" in action;
        return (
          <div key={v.id} className="ip-wheel-slice" data-testid={`wheel-${v.id}`} data-active={(over === i && !dimmed) || undefined} data-disabled={dimmed || undefined} title={dimmed ? action.reason : v.title} style={{ transform: `translate(calc(-50% + ${p.x}px), calc(-50% + ${p.y}px))` }}>
            <Icon name={v.icon} />
            <span>{v.label}</span>
          </div>
        );
      })}
      <div className="ip-wheel-centre" data-testid="wheel-centre">
        <span className="ip-wheel-level">{LEVEL_NAMES[target.level]}</span>
        <span className="ip-wheel-label">{target.label}</span>
      </div>
    </div>
  );
}
