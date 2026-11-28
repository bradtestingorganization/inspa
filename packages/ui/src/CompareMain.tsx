import { type CSSProperties, useEffect, useRef } from "react";
import { isInspaMessage, PROTOCOL_VERSION, type UiToOverlayMessage } from "./protocol.js";
import { atPath } from "./VariantFullscreen.js";

/** Compare with main (#303): the base app side by side with the session, or laid over it. */
export type CompareMainView = "side" | "overlay";

/** What the canvas shows while comparing. `off` = the session alone. */
export type CompareStatus =
  | { kind: "off" }
  | { kind: "starting" }
  | { kind: "ready"; url: string; ref: string; commit?: string }
  | { kind: "error"; error: string };

function originOf(url: string): string | null {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

export interface MainFrameProps {
  /** The base app's dev server. */
  url: string;
  /** The session canvas's route (Pages tab, back/forward): main opens the same one. */
  route: string | null;
  /** The session's overlay window, whose scroll main follows. */
  sessionWindow: () => Window | null;
  /** Origin of the session app, to ask its overlay for scroll reports. */
  sessionOrigin: string | null;
  /** The iframe's style: the session frame's (same viewport and zoom). */
  frameStyle: CSSProperties;
  /** Overlay view: opacity 0–100 and the difference blend. */
  opacity?: number;
  difference?: boolean;
  overlay?: boolean;
}

/**
 * The base app's iframe. It opens on the session's route, and follows the session frame's scroll
 * (`inspa:watch-view` there, `inspa:goto` here), so both show the same part of the same page.
 */
export function MainFrame({ url, route, sessionWindow, sessionOrigin, frameStyle, opacity = 50, difference = false, overlay = false }: MainFrameProps) {
  const ref = useRef<HTMLIFrameElement>(null);
  const scroll = useRef<{ scrollX: number; scrollY: number } | null>(null);
  const mainOrigin = originOf(url);
  const src = atPath(url, route);

  useEffect(() => {
    const watch = (on: boolean) => {
      const win = sessionWindow();
      if (!win || !sessionOrigin) return;
      try {
        win.postMessage({ type: "inspa:watch-view", version: PROTOCOL_VERSION, on } satisfies UiToOverlayMessage, sessionOrigin);
      } catch {
        /* frame gone */
      }
    };
    const toMain = (msg: UiToOverlayMessage) => {
      const win = ref.current?.contentWindow;
      if (!win || !mainOrigin) return;
      try {
        win.postMessage(msg, mainOrigin);
      } catch {
        /* frame gone */
      }
    };
    const onMessage = (e: MessageEvent) => {
      if (!isInspaMessage(e.data)) return;
      const fromSession = !!e.source && e.source === sessionWindow() && e.origin === sessionOrigin;
      const fromMain = !!e.source && e.source === ref.current?.contentWindow && e.origin === mainOrigin;
      if (fromSession && e.data.type === "inspa:ready") watch(true); // the session frame reloaded
      else if (fromSession && e.data.type === "inspa:view") {
        scroll.current = { scrollX: Number(e.data.scrollX) || 0, scrollY: Number(e.data.scrollY) || 0 };
        toMain({ type: "inspa:goto", version: PROTOCOL_VERSION, ...scroll.current });
      } else if (fromMain && e.data.type === "inspa:ready" && scroll.current) {
        toMain({ type: "inspa:goto", version: PROTOCOL_VERSION, ...scroll.current });
      }
    };
    window.addEventListener("message", onMessage);
    watch(true);
    return () => {
      window.removeEventListener("message", onMessage);
      watch(false);
    };
  }, [sessionWindow, sessionOrigin, mainOrigin]);

  const style: CSSProperties = overlay
    ? { ...frameStyle, opacity: opacity / 100, pointerEvents: "none", ...(difference ? { mixBlendMode: "difference" } : {}) }
    : frameStyle;
  return (
    <iframe
      ref={ref}
      className={`ip-frame ip-cmp-frame${overlay ? " ip-cmp-frame--overlay" : ""}`}
      src={src}
      title="main"
      style={style}
      data-testid="compare-main-frame"
      tabIndex={overlay ? -1 : undefined}
      aria-hidden={overlay ? true : undefined}
    />
  );
}

export interface CompareBarProps {
  status: CompareStatus;
  view: CompareMainView;
  onView: (v: CompareMainView) => void;
  opacity: number;
  onOpacity: (n: number) => void;
  difference: boolean;
  onDifference: (on: boolean) => void;
  onRetry: () => void;
  onClose: () => void;
}

/** The strip under the canvas toolbar while comparing: which side is which, the view, and the overlay knobs. */
export function CompareBar({ status, view, onView, opacity, onOpacity, difference, onDifference, onRetry, onClose }: CompareBarProps) {
  if (status.kind === "off") return null;
  const label = status.kind === "ready" ? `${status.ref}${status.commit ? ` @ ${status.commit.slice(0, 7)}` : ""}` : "main";
  return (
    <div className="ip-cmpbar" data-testid="compare-bar" data-state={status.kind}>
      {status.kind === "starting" ? (
        <span className="ip-cmpbar-note" role="status">
          Starting the app from main in a worktree…
        </span>
      ) : status.kind === "error" ? (
        <span className="ip-cmpbar-error" role="alert" data-testid="compare-error">
          Couldn't start main: {status.error}
          <button type="button" className="ip-link-btn" onClick={onRetry}>
            Try again
          </button>
        </span>
      ) : (
        <>
          <span className="ip-seg" role="group" aria-label="Compare view">
            <button type="button" className="ip-toggle" aria-pressed={view === "side"} onClick={() => onView("side")}>
              Side by side
            </button>
            <button type="button" className="ip-toggle" aria-pressed={view === "overlay"} onClick={() => onView("overlay")}>
              Overlay
            </button>
          </span>
          {view === "side" ? (
            <span className="ip-cmpbar-note" data-testid="compare-legend">
              Left: this session · Right: <code title={status.url}>{label}</code>
            </span>
          ) : (
            <>
              <label className="ip-cmpbar-slider">
                <code title={status.url}>{label}</code> opacity
                <input
                  type="range"
                  min={0}
                  max={100}
                  step={5}
                  value={opacity}
                  onChange={(e) => onOpacity(Number(e.target.value))}
                  aria-label="Main opacity"
                />
                <span className="ip-cmpbar-value">{opacity}%</span>
              </label>
              <button type="button" className="ip-toggle" aria-pressed={difference} onClick={() => onDifference(!difference)} title="Blend main over the session with difference: unchanged pixels go black">
                Difference
              </button>
            </>
          )}
        </>
      )}
      <button type="button" className="ip-link-btn ip-cmpbar-close" onClick={onClose}>
        Stop comparing
      </button>
    </div>
  );
}
