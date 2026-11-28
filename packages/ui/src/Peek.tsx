/**
 * Peek before (#1369): hold `B` in the editor and the app frame shows the before screenshot of the
 * current change, laid exactly over the app, with a "Before" tag. Release to see the live app
 * again. With an element selected the peek is cropped to that element and the rest of the screen
 * is dimmed. Nothing else changes: no selection, no step, no file.
 *
 * - {@link peekShot}: which picture the peek shows (the current change's before screen shot).
 * - {@link usePeek}: the held state. `B` down in the Inspa window comes through the shortcut map
 *   (`peek-before`), `B` up through the listener here; with focus in the app the overlay forwards
 *   both as `inspa:key` (`up: true` on release). The palette's "Peek before" shows it for a moment.
 * - {@link PeekLayer}: the picture over the frame. It is the full screen shot at the frame's own
 *   width, moved by the page's scroll, so a pixel of the shot sits on the same pixel of the app.
 */
import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import type { SessionShots } from "./api.js";
import { isInspaMessage, PROTOCOL_VERSION, type UiToOverlayMessage } from "./protocol.js";

export interface PeekShot {
  /** The change the picture is the before of. */
  step: number;
  src: string;
}

/** The before screen shot of the current change, or why there is nothing to peek at. */
export function peekShot(shots: SessionShots | null): PeekShot | { reason: string } {
  if (!shots || shots.cur < 1) return { reason: "No change yet: make one, then hold \\ to see the screen before it" };
  const step = shots.steps.find((s) => s.n === shots.cur);
  if (step?.before?.page) return { step: shots.cur, src: step.before.page };
  const why = step?.before?.skipped ?? step?.after?.skipped;
  return { reason: why ? `No before shot of the current change: ${why}` : "The current change has no before shot" };
}

/** How long the palette's "Peek before" shows the picture (there is no key to hold). */
export const PEEK_FLASH_MS = 2500;

export interface Peek {
  /** The before shot is showing. */
  on: boolean;
  /** `B` went down (the shortcut map calls it); ignored when there is nothing to show. */
  hold(): void;
  release(): void;
  /** Show it for {@link PEEK_FLASH_MS} (the command palette). */
  flash(): void;
}

/** The peek's held state. `can`: there is a before shot to show right now. */
export function usePeek(can: boolean): Peek {
  const [on, setOn] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const release = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = undefined;
    setOn(false);
  }, []);
  const hold = useCallback(() => {
    if (!can) return;
    if (timer.current) clearTimeout(timer.current);
    timer.current = undefined;
    setOn(true);
  }, [can]);
  const flash = useCallback(() => {
    if (!can) return;
    if (timer.current) clearTimeout(timer.current);
    setOn(true);
    timer.current = setTimeout(() => {
      timer.current = undefined;
      setOn(false);
    }, PEEK_FLASH_MS);
  }, [can]);
  // Releasing \\ (B before Ink v8), or leaving the window, ends it; so does losing the shot (an undo while it shows).
  useEffect(() => {
    if (!on) return;
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === "\\") release();
    };
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", release);
    return () => {
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", release);
    };
  }, [on, release]);
  useEffect(() => {
    if (!can) release();
  }, [can, release]);
  useEffect(() => () => clearTimeout(timer.current), []);
  return { on: on && can, hold, release, flash };
}

export interface PeekLayerProps {
  shot: PeekShot;
  /** The app frame's own box (`frameLayout(viewport, zoom).frame`): the layer sits exactly on it. */
  frameStyle: CSSProperties;
  /** The app frame's window and origin, to ask its overlay for the page's scroll and the selection's box. */
  sessionWindow: () => Window | null;
  sessionOrigin: string | null;
  /** Crop to the selected element and dim the rest. */
  crop: boolean;
}

interface FrameView {
  x: number;
  y: number;
  selected?: { x: number; y: number; width: number; height: number };
}

/** The before shot over the app frame. */
export function PeekLayer({ shot, frameStyle, sessionWindow, sessionOrigin, crop }: PeekLayerProps) {
  const [view, setView] = useState<FrameView>({ x: 0, y: 0 });
  useEffect(() => {
    const ask = () => {
      const win = sessionWindow();
      if (!win || !sessionOrigin) return;
      try {
        win.postMessage({ type: "inspa:get-view", version: PROTOCOL_VERSION } satisfies UiToOverlayMessage, sessionOrigin);
      } catch {
        /* frame gone */
      }
    };
    const onMessage = (e: MessageEvent) => {
      if (!isInspaMessage(e.data) || !e.source || e.source !== sessionWindow() || e.origin !== sessionOrigin) return;
      if (e.data.type !== "inspa:view") return;
      const s = e.data.selected;
      const next: FrameView = {
        x: Number(e.data.scrollX) || 0,
        y: Number(e.data.scrollY) || 0,
        ...(s && [s.x, s.y, s.width, s.height].every((n) => typeof n === "number" && Number.isFinite(n)) ? { selected: { x: s.x, y: s.y, width: s.width, height: s.height } } : {}),
      };
      setView((cur) => (JSON.stringify(cur) === JSON.stringify(next) ? cur : next));
    };
    window.addEventListener("message", onMessage);
    ask();
    // The peek is held for a moment: ask again while it shows, in case the page scrolls under it.
    const timer = setInterval(ask, 120);
    return () => {
      window.removeEventListener("message", onMessage);
      clearInterval(timer);
    };
  }, [sessionWindow, sessionOrigin]);
  const sel = crop ? view.selected : undefined;
  const clip = sel ? `inset(${sel.y}px calc(100% - ${sel.x + sel.width}px) calc(100% - ${sel.y + sel.height}px) ${sel.x}px)` : undefined;
  return (
    <div
      className="ip-peek-layer"
      style={frameStyle}
      aria-hidden
      data-testid="peek-layer"
      data-step={shot.step}
      data-scroll-x={view.x}
      data-scroll-y={view.y}
      {...(sel ? { "data-cropped": "" } : {})}
    >
      <div className="ip-peek-clip" style={clip ? { clipPath: clip } : undefined} data-testid="peek-clip">
        <img
          className="ip-peek-img"
          src={shot.src}
          alt=""
          draggable={false}
          style={{ transform: `translate(${-view.x}px, ${-view.y}px)` }}
          data-testid="peek-img"
        />
      </div>
      <span className="ip-peek-tag" data-testid="peek-tag">
        Before
      </span>
    </div>
  );
}
