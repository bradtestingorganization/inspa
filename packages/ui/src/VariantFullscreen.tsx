import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { isInspaMessage, PROTOCOL_VERSION, type UiToOverlayMessage, type ViewMessage } from "./protocol.js";
import { type VariantInfo, variantLetter } from "./variantsApi.js";
import { headlineOf, useViewMore } from "./ViewMore.js";

/** The element the designer selected in the main app, outlined in each option (#187). */
export interface HighlightTarget {
  src: string;
  usage?: string;
  component: string;
  tag: string;
}

/** Viewport presets in full screen. `fit` fills the available width. */
export const VIEWPORT_PRESETS = [
  { id: "desktop", label: "Desktop", width: 1280 },
  { id: "tablet", label: "Tablet", width: 768 },
  { id: "mobile", label: "Mobile", width: 390 },
  { id: "fit", label: "Fit", width: null },
] as const;
export type ViewportPreset = (typeof VIEWPORT_PRESETS)[number]["id"];

export interface VariantFullscreenProps {
  variants: VariantInfo[];
  /** Index into `variants` of the option shown. */
  index: number;
  onIndex: (index: number) => void;
  /** Back to board (also Esc). */
  onClose: () => void;
  /** Where Back goes: "board" (default) or "canvas" (#329, options on the canvas). */
  backTo?: "board" | "canvas";
  /** The main app's URL, for **Compare with original**. Without it the toggle is disabled. */
  originalUrl?: string | null;
  /** Open with the Original pane already shown (the board's Original tile was ticked or opened, #336). */
  initialCompare?: boolean;
  highlight?: HighlightTarget | null;
  notes: string;
  onNotes: (value: string) => void;
  /** **Pick** (#335): apply this option to the session and go back to the app. */
  onPick: () => void;
  pickLabel: string;
  /** **Pick and hand off** (secondary): push this option alone and open its own draft PR. */
  onHandoff?: () => void;
  handoffLabel?: string;
  pickDisabled: boolean;
  notesDisabled: boolean;
  /** Handoff error, shown under the top bar. */
  error?: ReactNode;
  /** What this option planned and changed (#188), shown in a side panel next to the preview. */
  details?: ReactNode;
  /** How long to wait for the option being left to report its URL and scroll. Default 300 ms. */
  viewTimeoutMs?: number;
}

function originOf(url: string): string | null {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

/** `/invoices?x=1#top` from a full URL ("" when it doesn't parse). */
export function pathOf(url: string): string {
  try {
    const u = new URL(url);
    return `${u.pathname}${u.search}${u.hash}`;
  } catch {
    return "";
  }
}

/** `base` opened at `path` (same route in another option's dev server); `base` itself without a path. */
export function atPath(base: string, path: string | null | undefined): string {
  if (!path) return base;
  try {
    return new URL(path, base).href;
  } catch {
    return base;
  }
}

/** The page the designer asked on (the Original's path, `/app/team?state=empty`), or null for an app's start page. */
export function pagePath(originalUrl: string | null | undefined): string | null {
  return (originalUrl && pathOf(originalUrl)) || null;
}

/**
 * An option's preview on the page the designer asked on: the option's dev server serves the app from its start page,
 * so without the Original's path a screen's options all showed the app's home page instead of that screen.
 */
export function optionAt(variantUrl: string, originalUrl: string | null | undefined): string {
  return atPath(variantUrl, pagePath(originalUrl));
}

const usable = (v: VariantInfo) => v.state !== "failed" && !v.error;

/** The next usable option from `index` in direction `dir` (wrapping), or `index` when there is none. */
export function nextIndex(variants: VariantInfo[], index: number, dir: 1 | -1): number {
  const n = variants.length;
  for (let step = 1; step < n; step++) {
    const i = (((index + dir * step) % n) + n) % n;
    if (usable(variants[i]!)) return i;
  }
  return index;
}

/** Ask a frame's overlay where it is (`inspa:get-view`); null when it doesn't answer in time. */
function requestView(win: Window | null | undefined, origin: string | null, timeoutMs: number): Promise<ViewMessage | null> {
  if (!win || !origin) return Promise.resolve(null);
  return new Promise((resolve) => {
    const done = (v: ViewMessage | null) => {
      window.removeEventListener("message", onMessage);
      clearTimeout(timer);
      resolve(v);
    };
    const onMessage = (e: MessageEvent) => {
      if (e.source !== win || !isInspaMessage(e.data) || e.data.type !== "inspa:view") return;
      done(e.data);
    };
    const timer = setTimeout(() => done(null), timeoutMs);
    window.addEventListener("message", onMessage);
    try {
      win.postMessage({ type: "inspa:get-view", version: PROTOCOL_VERSION } satisfies UiToOverlayMessage, origin);
    } catch {
      done(null);
    }
  });
}

/**
 * One option's live dev server at real size (#187): fully interactive, with a top bar to flip between
 * options (← / →, keeping the route and scroll), compare with the original app, switch viewport, open
 * in a new tab, and pick it. Esc goes back to the board.
 */
export function VariantFullscreen({
  variants,
  index,
  onIndex,
  onClose,
  backTo = "board",
  originalUrl,
  initialCompare,
  highlight,
  notes,
  onNotes,
  onPick,
  pickLabel,
  onHandoff,
  handoffLabel = "Pick and hand off",
  pickDisabled,
  notesDisabled,
  error,
  details,
  viewTimeoutMs = 300,
}: VariantFullscreenProps) {
  const v = variants[index]!;
  const letter = variantLetter(v, index);
  const [viewport, setViewport] = useState<ViewportPreset>("fit");
  /** The "View more" side panel (#188, #334); closed by default so the option shows at real size. */
  const [showDetails, setShowDetails] = useViewMore();
  const [compare, setCompare] = useState(!!initialCompare && !!originalUrl);
  /** Route the option opens at: first the page asked on, then the one the option we left was on (null: its start page). */
  const [path, setPath] = useState<string | null>(() => pagePath(originalUrl));
  /** Scroll to restore once the next option's overlay says ready. */
  const pendingScroll = useRef<{ scrollX: number; scrollY: number } | null>(null);
  const frameRef = useRef<HTMLIFrameElement>(null);
  const originalRef = useRef<HTMLIFrameElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const flipping = useRef(false);

  const src = atPath(v.url, path);
  const original = originalUrl ? atPath(originalUrl, path) : null;

  useEffect(() => {
    rootRef.current?.focus();
  }, []);

  // Read by the message listener, so it never sees a previous option's URL between a flip and the next effect run.
  const live = useRef({ src, original, highlight });
  live.current = { src, original, highlight };

  // When a frame's overlay is ready: outline the selected element, and restore the scroll after a flip.
  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (!isInspaMessage(e.data) || e.data.type !== "inspa:ready") return;
      const { src, original, highlight } = live.current;
      const frames = [
        { el: frameRef.current, url: src, isOption: true },
        { el: originalRef.current, url: original, isOption: false },
      ];
      const f = frames.find((x) => x.el && e.source === x.el.contentWindow);
      if (!f?.el?.contentWindow || !f.url) return;
      const origin = originOf(f.url);
      if (!origin || e.origin !== origin) return;
      const post = (msg: UiToOverlayMessage) => f.el!.contentWindow!.postMessage(msg, origin);
      if (highlight) post({ type: "inspa:highlight", version: PROTOCOL_VERSION, ...highlight });
      const scroll = pendingScroll.current;
      if (scroll) {
        post({ type: "inspa:goto", version: PROTOCOL_VERSION, ...scroll });
        if (f.isOption) pendingScroll.current = null;
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  const flip = useCallback(
    async (dir: 1 | -1) => {
      const next = nextIndex(variants, index, dir);
      if (next === index || flipping.current) return;
      flipping.current = true;
      try {
        const view = await requestView(frameRef.current?.contentWindow, originOf(src), viewTimeoutMs);
        if (view) {
          setPath(pathOf(view.url) || null);
          pendingScroll.current = { scrollX: Number(view.scrollX) || 0, scrollY: Number(view.scrollY) || 0 };
        }
        onIndex(next);
      } finally {
        flipping.current = false;
      }
    },
    [variants, index, onIndex, src, viewTimeoutMs],
  );

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
        return;
      }
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "TEXTAREA" || t.tagName === "INPUT" || t.tagName === "SELECT" || t.isContentEditable)) return;
      e.preventDefault();
      void flip(e.key === "ArrowLeft" ? -1 : 1);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [flip, onClose]);

  const preset = VIEWPORT_PRESETS.find((p) => p.id === viewport)!;
  const frameStyle = preset.width ? { width: preset.width } : undefined;
  const canFlip = nextIndex(variants, index, 1) !== index;
  const notesId = `ip-fs-notes-${v.id}`;

  return (
    <div
      ref={rootRef}
      className="ip-fs"
      role="dialog"
      aria-modal="true"
      aria-label={`Option ${letter} full screen`}
      tabIndex={-1}
      data-testid="variant-fullscreen"
      data-variant={v.id}
    >
      <header className="ip-fs-bar">
        <div className="ip-fs-nav">
          <button type="button" className="ip-fs-btn" onClick={() => void flip(-1)} disabled={!canFlip} aria-label="Previous option" title="Previous option (←)">
            ←
          </button>
          <span className="ip-chip ip-fs-chip" title={v.branch} data-testid="fullscreen-option">
            <strong>{letter}</strong> · {v.branch}
          </span>
          {v.direction ? (
            <strong className="ip-fs-direction" data-testid="fullscreen-direction">
              {v.direction.name}
            </strong>
          ) : null}
          <button type="button" className="ip-fs-btn" onClick={() => void flip(1)} disabled={!canFlip} aria-label="Next option" title="Next option (→)">
            →
          </button>
        </div>
        <p className="ip-fs-summary" data-testid="fullscreen-summary" title={v.summary}>
          {v.summary || v.headline ? headlineOf(v.summary, v.headline) : "No summary from the agent."}
          {v.changedFiles?.length ? (
            <span className="ip-fs-files">
              {" "}
              · {v.changedFiles.length} file{v.changedFiles.length === 1 ? "" : "s"} changed
            </span>
          ) : null}
        </p>
        <div className="ip-fs-presets" role="group" aria-label="Viewport">
          {VIEWPORT_PRESETS.map((p) => (
            <button
              key={p.id}
              type="button"
              className="ip-fs-btn ip-fs-preset"
              aria-pressed={viewport === p.id}
              onClick={() => setViewport(p.id)}
              title={p.width ? `${p.width}px wide` : "Fill the window"}
            >
              {p.label}
            </button>
          ))}
        </div>
        <button
          type="button"
          className="ip-fs-btn"
          aria-pressed={compare}
          onClick={() => setCompare((c) => !c)}
          disabled={!originalUrl}
          title={originalUrl ? "Your app (before) next to this option (after)" : "The main app's URL isn't known"}
        >
          Compare with original
        </button>
        {details ? (
          <button
            type="button"
            className="ip-fs-btn"
            aria-pressed={showDetails}
            onClick={() => setShowDetails(!showDetails)}
            title="The technical details: what this option planned and changed"
          >
            {showDetails ? "View less" : "View more"}
          </button>
        ) : null}
        <a className="ip-fs-link" href={src} target="_blank" rel="noreferrer" data-testid="fullscreen-newtab">
          Open in new tab ↗
        </a>
        <label className="ip-fs-noteslabel" htmlFor={notesId}>
          Notes for {letter}
        </label>
        <input
          id={notesId}
          className="ip-fs-notes"
          placeholder={onHandoff ? "Why this one? (kept as a session note)" : "Why this one? (goes in the PR)"}
          value={notes}
          onChange={(e) => onNotes(e.target.value)}
          disabled={notesDisabled}
        />
        <button type="button" className="ip-pick" onClick={onPick} disabled={pickDisabled}>
          {pickLabel}
        </button>
        {onHandoff ? (
          <button type="button" className="ip-fs-btn" onClick={onHandoff} disabled={pickDisabled} title="Push this option alone and open its own draft PR">
            {handoffLabel}
          </button>
        ) : null}
        <button type="button" className="ip-fs-btn" onClick={onClose} title={`Back to ${backTo} (Esc)`}>
          Back to {backTo}
        </button>
      </header>
      {error ? (
        <div className="ip-fs-error" role="alert">
          {error}
        </div>
      ) : null}
      <div className={`ip-fs-stage${compare && original ? " ip-fs-stage--compare" : ""}`} data-viewport={viewport}>
        {compare && original ? (
          <figure className="ip-fs-pane">
            <figcaption>Original (your app)</figcaption>
            <div className="ip-fs-scroller">
              <iframe ref={originalRef} className="ip-fs-frame" src={original} title="Original full screen" style={frameStyle} />
            </div>
          </figure>
        ) : null}
        <figure className="ip-fs-pane">
          {compare && original ? <figcaption>Option {letter}</figcaption> : null}
          <div className="ip-fs-scroller">
            <iframe
              key={v.id}
              ref={frameRef}
              className="ip-fs-frame"
              src={src}
              title={`Option ${letter} full screen`}
              style={frameStyle}
            />
          </div>
        </figure>
        {details && showDetails ? (
          <aside className="ip-fs-details" aria-label={`What option ${letter} changed`} data-testid="fullscreen-details">
            {v.summary ? <p className="ip-fs-fullsummary">{v.summary}</p> : null}
            {details}
          </aside>
        ) : null}
      </div>
    </div>
  );
}
