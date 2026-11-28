/**
 * Before and after on the canvas home (#1369, step 5): a screen whose page was changed in this
 * session shows a **Changed** chip on its title, and holding `B` with the pointer over it (or
 * with it selected) lays its before screenshot over it, with a "Before" tag; release to see the
 * live screen again. Nothing else changes.
 *
 * The before picture of a page is the before shot of the first change made on it (the page as it
 * was when the session started on it), from `GET /api/session/shots` (core's `session/shots.ts`,
 * the same shots the editor's Changes rows and its hold-B peek use, ./Peek.tsx). It was taken at
 * the size the editor's frame had; here it is drawn at the screen's width from its top-left.
 */
import { useEffect, useRef, useState } from "react";
import type { SessionInfo, SessionShots } from "./api.js";
import { type Screen, screenTitle } from "./canvasModel.js";
import { routePath } from "./sessionScreens.js";

export interface BeforeShot {
  /** The change the picture is the before of. */
  step: number;
  src: string;
  /** The width it was shot at, when known. */
  width?: number;
}

/** Each changed page's before picture: the before shot of the first change (1..current) made on it, by page path. */
export function beforeShots(session: Pick<SessionInfo, "cur" | "steps"> | null | undefined, shots: Pick<SessionShots, "steps"> | null | undefined): Record<string, BeforeShot> {
  const out: Record<string, BeforeShot> = {};
  if (!session || !shots) return out;
  const steps = session.steps.filter((s) => s.n >= 1 && s.n <= session.cur).sort((a, b) => a.n - b.n);
  for (const step of steps) {
    const path = routePath(step.route);
    if (!path || out[path]) continue;
    const shot = shots.steps.find((x) => x.n === step.n);
    if (shot?.before?.page) out[path] = { step: step.n, src: shot.before.page, ...(shot.conditions ? { width: shot.conditions.width } : {}) };
  }
  return out;
}

/** The chip on a changed screen's title. */
export function ChangedChip({ screen, canPeek }: { screen: Screen; canPeek: boolean }) {
  return (
    <span
      className="ip-screen-changed"
      data-testid="canvas-changed-chip"
      title={canPeek ? "Changed in this session. Hold \\ over the screen to see it before." : "Changed in this session"}
      aria-label={`${screenTitle(screen)} was changed in this session${canPeek ? ". Hold \\ over it to see it before." : ""}`}
    >
      Changed
    </span>
  );
}

const isTyping = (t: EventTarget | null): boolean => {
  const el = t as HTMLElement | null;
  return !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable);
};

export interface CanvasPeekProps {
  /** The screens as drawn. */
  screens: Screen[];
  /** Ids of the screens the session changed. */
  changed: ReadonlySet<string>;
  before: Readonly<Record<string, BeforeShot>>;
  /** The selected screen: `B` peeks at it when the pointer is over no screen. */
  selected: string | null;
  /** Undoes the zoom for the tag (canvasModel's `titleScale`). */
  chrome: number;
}

/** The before shot of a screen: its page's, when the session changed it. */
export const beforeOf = (s: Screen, changed: ReadonlySet<string>, before: Readonly<Record<string, BeforeShot>>): BeforeShot | undefined =>
  changed.has(s.id) ? before[routePath(s.route) ?? ""] : undefined;

/** Hold `B`: the before shot over the changed screen under the pointer. Rendered inside the canvas layer. */
export function CanvasPeek({ screens, changed, before, selected, chrome }: CanvasPeekProps) {
  const [peek, setPeek] = useState<string | null>(null);
  const over = useRef<string | null>(null);
  const live = useRef({ screens, changed, before, selected });
  live.current = { screens, changed, before, selected };
  const any = Object.keys(before).length > 0 && changed.size > 0;

  useEffect(() => {
    if (!any) return;
    const onMove = (e: PointerEvent) => {
      over.current = (e.target as HTMLElement | null)?.closest?.("[data-screen]")?.getAttribute("data-screen") ?? null;
    };
    const onDown = (e: KeyboardEvent) => {
      if (e.key !== "\\" || e.repeat || e.metaKey || e.ctrlKey || e.altKey || isTyping(e.target)) return;
      if ((e.target as HTMLElement | null)?.closest?.("[role=dialog]")) return;
      const c = live.current;
      const id = over.current ?? c.selected;
      const s = c.screens.find((x) => x.id === id);
      if (s && beforeOf(s, c.changed, c.before)) setPeek(s.id);
    };
    const release = () => setPeek(null);
    const onUp = (e: KeyboardEvent) => {
      if (e.key === "\\") release();
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("keydown", onDown);
    window.addEventListener("keyup", onUp);
    window.addEventListener("blur", release);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("keydown", onDown);
      window.removeEventListener("keyup", onUp);
      window.removeEventListener("blur", release);
    };
  }, [any]);

  const s = peek ? screens.find((x) => x.id === peek) : undefined;
  const shot = s && beforeOf(s, changed, before);
  if (!s || !shot) return null;
  return (
    <div className="ip-canvas-peek" data-testid="canvas-peek" data-screen-id={s.id} data-step={shot.step} style={{ left: s.x, top: s.y, width: s.w, height: s.h }}>
      <img className="ip-canvas-peek-img" src={shot.src} alt={`${screenTitle(s)} before change ${shot.step}`} draggable={false} />
      <span className="ip-peek-tag ip-canvas-peek-tag" style={{ transform: `scale(${chrome})` }}>
        Before{shot.width && shot.width !== s.w ? ` · shot at ${shot.width} wide` : ""}
      </span>
    </div>
  );
}
