import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { editDetailLines, marksFor } from "./editMarks.js";
import { type EditedElement, type InspaStyles, isInspaMessage, PROTOCOL_VERSION, type UiToOverlayMessage } from "./protocol.js";
import { atPath, type HighlightTarget, pagePath, pathOf, VIEWPORT_PRESETS, type ViewportPreset } from "./VariantFullscreen.js";
import type { VariantInfo } from "./variantsApi.js";

/** One option shown side by side (#272). */
export interface ComparePane {
  v: VariantInfo;
  letter: string;
}

/** How the panes are laid out: a row, a 2×2 grid (3–4 panes), or stacked. */
export type CompareLayout = "side" | "grid" | "stack";

export interface VariantCompareProps {
  /** The selected options, 2–4. */
  panes: ComparePane[];
  /** Back to board, selection kept (also Esc). */
  onClose: () => void;
  /** Show this one alone (the #187 single view). */
  onOpenAlone: (id: string) => void;
  /** Take this one out of the comparison (deselect it). */
  onRemove: (id: string) => void;
  /** The main app's URL, for the Original pane and the "before" side of each edit. */
  originalUrl?: string | null;
  /** Open with the Original pane already shown (the board's Original tile was ticked or opened, #336). */
  initialCompare?: boolean;
  /** The element the designer selected, outlined in each pane. */
  highlight?: HighlightTarget | null;
  /** The selected element's styles in the app before the options (#188), the fallback "before" for it. */
  beforeStyles?: InspaStyles;
  notes: Record<string, string>;
  onNotes: (id: string, value: string) => void;
  /** **Pick** (#335): apply this option to the session and go back to the app. */
  onPick: (v: VariantInfo) => void;
  pickLabel: (v: VariantInfo) => string;
  /** **Pick and hand off** (secondary): push this option alone and open its own draft PR. */
  onHandoff?: (v: VariantInfo) => void;
  handoffLabel?: (v: VariantInfo) => string;
  pickDisabled: boolean;
  notesDisabled: boolean;
  /** Handoff error, shown under the top bar. */
  error?: ReactNode;
  /** How long a pane we just moved ignores its own view reports (so it doesn't echo back). Default 400 ms. */
  echoMs?: number;
}

const ORIGINAL = "original";
const BEFORE = "before";

function originOf(url: string): string | null {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

export function defaultLayout(n: number): CompareLayout {
  return n >= 4 ? "grid" : "side";
}

/**
 * Two to four options full screen, side by side (#272): each live and interactive, labelled with its
 * letter and direction, with what it changed outlined (Show edits), route and scroll kept in sync
 * (Sync scroll), an optional Original pane, and Pick / Open alone / Remove from view on each.
 */
export function VariantCompare({
  panes,
  onClose,
  onOpenAlone,
  onRemove,
  originalUrl,
  initialCompare,
  highlight,
  beforeStyles,
  notes,
  onNotes,
  onPick,
  pickLabel,
  onHandoff,
  handoffLabel = () => "Pick and hand off",
  pickDisabled,
  notesDisabled,
  error,
  echoMs = 400,
}: VariantCompareProps) {
  const [layout, setLayout] = useState<CompareLayout>(() => defaultLayout(panes.length));
  const [viewport, setViewport] = useState<ViewportPreset>("fit");
  const [compare, setCompare] = useState(!!initialCompare && !!originalUrl);
  const [showEdits, setShowEdits] = useState(true);
  const [sync, setSync] = useState(true);
  /** What each option's overlay outlined, by option id. */
  const [edits, setEdits] = useState<Record<string, EditedElement[]>>({});
  /** "Before" styles per edit key, read from the original app: null when not there. */
  const [befores, setBefores] = useState<Record<string, InspaStyles | null>>({});

  const rootRef = useRef<HTMLDivElement>(null);
  const frames = useRef(new Map<string, HTMLIFrameElement>());
  const refFns = useRef(new Map<string, (el: HTMLIFrameElement | null) => void>());
  /** The route every pane follows: the page asked on, then the one the designer last moved a pane to. */
  const pathRef = useRef<string | null>(pagePath(originalUrl));
  /** Each frame's first src: later moves navigate it directly, so React never reloads it. */
  const initialSrc = useRef<Record<string, string>>({});
  const pendingScroll = useRef<Record<string, { scrollX: number; scrollY: number }>>({});
  const quietUntil = useRef<Record<string, number>>({});
  const asked = useRef(new Set<string>());
  /** Where each pane last said it was (its first report after loading only sets this). */
  const seen = useRef<Record<string, { path: string; scrollX: number; scrollY: number }>>({});

  const grid = panes.length + (compare && originalUrl ? 1 : 0) >= 3;
  useEffect(() => {
    if (layout === "grid" && !grid) setLayout("side");
  }, [grid, layout]);

  useEffect(() => {
    rootRef.current?.focus();
  }, []);

  const beforeFrame = showEdits && !!originalUrl;
  /** Every frame by id with its dev server's base URL. */
  const bases: Record<string, string> = {};
  for (const p of panes) bases[p.v.id] = p.v.url;
  if (originalUrl && compare) bases[ORIGINAL] = originalUrl;
  if (originalUrl && beforeFrame) bases[BEFORE] = originalUrl;
  const srcOf = (id: string) => (initialSrc.current[id] ??= atPath(bases[id]!, pathRef.current));

  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const live = useRef({ panes, bases, highlight, sync, showEdits, edits, echoMs });
  live.current = { panes, bases, highlight, sync, showEdits, edits, echoMs };

  const postTo = useCallback((id: string, msg: UiToOverlayMessage) => {
    const el = frames.current.get(id);
    const origin = originOf(live.current.bases[id] ?? "");
    if (!el?.contentWindow || !origin) return;
    try {
      el.contentWindow.postMessage(msg, origin);
    } catch {
      // Frame gone or still about:blank.
    }
  }, []);

  /** Ask the original app for the "before" styles of edits not read yet. */
  const askBefores = useCallback(
    (list: EditedElement[]) => {
      if (!frames.current.get(BEFORE)) return;
      for (const e of list) {
        if (asked.current.has(e.key)) continue;
        asked.current.add(e.key);
        postTo(BEFORE, {
          type: "inspa:inspect",
          version: PROTOCOL_VERSION,
          requestId: `before:${e.key}`,
          src: e.src,
          ...(e.usage ? { usage: e.usage } : {}),
          component: e.component,
          tag: e.tag,
        });
      }
    },
    [postTo],
  );

  const markEdits = useCallback(
    (id: string, on: boolean) => {
      const p = live.current.panes.find((x) => x.v.id === id);
      if (!p) return;
      postTo(id, { type: "inspa:mark-edits", version: PROTOCOL_VERSION, requestId: id, marks: on ? marksFor(p.v) : [] });
    },
    [postTo],
  );

  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (!isInspaMessage(e.data)) return;
      const { bases, highlight, sync, showEdits, echoMs } = live.current;
      let id: string | null = null;
      for (const [k, el] of frames.current) if (el.contentWindow && e.source === el.contentWindow) id = k;
      if (!id || !bases[id] || e.origin !== originOf(bases[id]!)) return;
      const isOption = id !== ORIGINAL && id !== BEFORE;
      const msg = e.data;
      if (msg.type === "inspa:ready") {
        delete seen.current[id];
        if (highlight && id !== BEFORE) postTo(id, { type: "inspa:highlight", version: PROTOCOL_VERSION, ...highlight });
        if (sync) postTo(id, { type: "inspa:watch-view", version: PROTOCOL_VERSION, on: true });
        const scroll = pendingScroll.current[id];
        if (scroll) {
          delete pendingScroll.current[id];
          quietUntil.current[id] = Date.now() + echoMs + 2000; // the overlay retries the scroll for ~2 s
          postTo(id, { type: "inspa:goto", version: PROTOCOL_VERSION, ...scroll });
        }
        if (isOption && showEdits) markEdits(id, true);
        if (id === BEFORE) {
          asked.current.clear();
          askBefores(Object.values(live.current.edits).flat());
        }
      } else if (msg.type === "inspa:view") {
        const path = pathOf(String(msg.url));
        const scroll = { scrollX: Number(msg.scrollX) || 0, scrollY: Number(msg.scrollY) || 0 };
        const last = seen.current[id];
        seen.current[id] = { path, ...scroll };
        if (!last || !sync || Date.now() < (quietUntil.current[id] ?? 0)) return;
        const moved = path !== last.path;
        if (!moved && scroll.scrollX === last.scrollX && scroll.scrollY === last.scrollY) return;
        if (moved) pathRef.current = path || null;
        for (const [other, el] of frames.current) {
          if (other === id || !bases[other]) continue;
          if (moved) {
            // Another route: load it in the other dev servers, then restore the scroll there.
            pendingScroll.current[other] = scroll;
            quietUntil.current[other] = Date.now() + 60_000;
            el.src = atPath(bases[other]!, path);
          } else {
            quietUntil.current[other] = Date.now() + echoMs;
            postTo(other, { type: "inspa:goto", version: PROTOCOL_VERSION, ...scroll });
          }
        }
      } else if (msg.type === "inspa:key") {
        // Esc with focus inside a pane: its overlay forwards the key, as the window never sees it (#618).
        if (msg.key === "Escape" && !msg.up && !msg.meta && !msg.ctrl && !msg.alt && !msg.shift) closeRef.current();
      } else if (msg.type === "inspa:edits" && isOption && msg.requestId === id) {
        const list = Array.isArray(msg.edits) ? msg.edits : [];
        setEdits((all) => ({ ...all, [id!]: list }));
        askBefores(list);
      } else if (msg.type === "inspa:styles" && id === BEFORE && typeof msg.requestId === "string" && msg.requestId.startsWith("before:")) {
        const key = msg.requestId.slice("before:".length);
        setBefores((b) => ({ ...b, [key]: msg.found && msg.styles ? msg.styles : null }));
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [postTo, askBefores, markEdits]);

  // Show edits on/off: tell every option's overlay.
  const firstEdits = useRef(true);
  useEffect(() => {
    if (firstEdits.current) {
      firstEdits.current = false;
      return;
    }
    for (const p of live.current.panes) markEdits(p.v.id, showEdits);
    if (!showEdits) setEdits({});
  }, [showEdits, markEdits]);

  // Sync scroll on/off.
  const firstSync = useRef(true);
  useEffect(() => {
    if (firstSync.current) {
      firstSync.current = false;
      return;
    }
    for (const id of frames.current.keys()) postTo(id, { type: "inspa:watch-view", version: PROTOCOL_VERSION, on: sync });
  }, [sync, postTo]);

  // Each badge's hover card: before → after per property.
  useEffect(() => {
    if (!showEdits) return;
    for (const p of panes) {
      const list = edits[p.v.id];
      if (!list) continue;
      const details = list.map((e) => {
        let before = befores[e.key];
        if (!before && beforeStyles && highlight && e.src === highlight.src) before = beforeStyles;
        return { key: e.key, lines: editDetailLines(e, before, before === undefined && beforeFrame) };
      });
      postTo(p.v.id, { type: "inspa:edit-details", version: PROTOCOL_VERSION, details });
    }
  }, [edits, befores, panes, showEdits, beforeStyles, highlight, beforeFrame, postTo]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      e.preventDefault();
      onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  const preset = VIEWPORT_PRESETS.find((p) => p.id === viewport)!;
  const frameStyle = preset.width ? { width: preset.width } : undefined;
  const count = panes.length + (compare && originalUrl ? 1 : 0);
  const letters = panes.map((p) => p.letter).join(", ");
  /** One stable ref callback per frame, so React doesn't detach and re-attach them on every render. */
  const frameRef = (id: string) => {
    let fn = refFns.current.get(id);
    if (!fn) {
      fn = (el: HTMLIFrameElement | null) => {
        if (el) frames.current.set(id, el);
        else {
          frames.current.delete(id);
          delete initialSrc.current[id];
          delete seen.current[id];
          if (id === BEFORE) asked.current.clear();
        }
      };
      refFns.current.set(id, fn);
    }
    return fn;
  };

  return (
    <div
      ref={rootRef}
      className="ip-fs ip-cmp"
      role="dialog"
      aria-modal="true"
      aria-label={`Options ${letters} full screen`}
      tabIndex={-1}
      data-testid="variant-compare"
    >
      <header className="ip-fs-bar">
        <strong className="ip-cmp-title">Comparing {letters}</strong>
        <div className="ip-fs-presets" role="group" aria-label="Layout">
          <button type="button" className="ip-fs-btn" aria-pressed={layout === "side"} onClick={() => setLayout("side")}>
            Side by side
          </button>
          {grid ? (
            <button type="button" className="ip-fs-btn" aria-pressed={layout === "grid"} onClick={() => setLayout("grid")}>
              Grid
            </button>
          ) : null}
          <button type="button" className="ip-fs-btn" aria-pressed={layout === "stack"} onClick={() => setLayout("stack")}>
            Stack
          </button>
        </div>
        <div className="ip-fs-presets" role="group" aria-label="Viewport">
          {VIEWPORT_PRESETS.map((p) => (
            <button
              key={p.id}
              type="button"
              className="ip-fs-btn ip-fs-preset"
              aria-pressed={viewport === p.id}
              onClick={() => setViewport(p.id)}
              title={p.width ? `${p.width}px wide` : "Fill the pane"}
            >
              {p.label}
            </button>
          ))}
        </div>
        <button
          type="button"
          className="ip-fs-btn"
          aria-pressed={showEdits}
          onClick={() => setShowEdits((s) => !s)}
          title="Outline what each option changed; hover a badge for before → after"
        >
          Show edits
        </button>
        <button
          type="button"
          className="ip-fs-btn"
          aria-pressed={sync}
          onClick={() => setSync((s) => !s)}
          title="Scroll or navigate one pane and the others follow"
        >
          Sync scroll
        </button>
        <button
          type="button"
          className="ip-fs-btn"
          aria-pressed={compare}
          onClick={() => setCompare((c) => !c)}
          disabled={!originalUrl}
          title={originalUrl ? "Add your app (before) as a pane" : "The main app's URL isn't known"}
        >
          Compare with original
        </button>
        <span className="ip-cmp-spacer" />
        <button type="button" className="ip-fs-btn" onClick={onClose} title="Back to board (Esc)">
          Back to board
        </button>
      </header>
      {error ? (
        <div className="ip-fs-error" role="alert">
          {error}
        </div>
      ) : null}
      <div className="ip-cmp-stage" data-layout={layout} data-count={count} data-viewport={viewport}>
        {compare && originalUrl ? (
          <figure className="ip-cmp-pane" aria-label="Original" data-testid="compare-pane-original">
            <figcaption className="ip-cmp-head">
              <strong>Original</strong> <span className="ip-cmp-dir">your app</span>
            </figcaption>
            <div className="ip-fs-scroller">
              <iframe ref={frameRef(ORIGINAL)} className="ip-fs-frame" src={srcOf(ORIGINAL)} title="Original full screen" style={frameStyle} />
            </div>
          </figure>
        ) : null}
        {panes.map(({ v, letter }) => {
          const list = edits[v.id];
          const notesId = `ip-cmp-notes-${v.id}`;
          return (
            <figure key={v.id} className="ip-cmp-pane" aria-label={`Option ${letter}`} data-testid={`compare-pane-${v.id}`}>
              <figcaption className="ip-cmp-head">
                <strong className="ip-cmp-letter" title={v.branch}>
                  {letter}
                </strong>
                {v.direction ? <span className="ip-cmp-dir">{v.direction.name}</span> : null}
                {showEdits ? (
                  <span className="ip-cmp-edits" data-testid={`edits-count-${v.id}`} title={v.changedFiles?.join("\n")}>
                    {list === undefined ? "Finding edits…" : `${list.length} edit${list.length === 1 ? "" : "s"}`}
                    {list?.some((e) => e.outside) ? " · ⚠ also changed" : ""}
                  </span>
                ) : null}
                <span className="ip-cmp-spacer" />
                <label className="ip-fs-noteslabel" htmlFor={notesId}>
                  Notes for {letter}
                </label>
                <input
                  id={notesId}
                  className="ip-fs-notes ip-cmp-notes"
                  placeholder="Why this one?"
                  value={notes[v.id] ?? ""}
                  onChange={(e) => onNotes(v.id, e.target.value)}
                  disabled={notesDisabled}
                />
                <button type="button" className="ip-pick" onClick={() => onPick(v)} disabled={pickDisabled}>
                  {pickLabel(v)}
                </button>
                {onHandoff ? (
                  <button
                    type="button"
                    className="ip-fs-btn"
                    onClick={() => onHandoff(v)}
                    disabled={pickDisabled}
                    title="Push this option alone and open its own draft PR"
                  >
                    {handoffLabel(v)}
                  </button>
                ) : null}
                <button type="button" className="ip-fs-btn" onClick={() => onOpenAlone(v.id)} title="Show this option alone">
                  Open alone
                </button>
                <button type="button" className="ip-fs-btn" onClick={() => onRemove(v.id)} aria-label={`Remove ${letter} from view`} title="Remove from view">
                  Remove from view
                </button>
              </figcaption>
              <div className="ip-fs-scroller">
                <iframe ref={frameRef(v.id)} className="ip-fs-frame" src={srcOf(v.id)} title={`Option ${letter} full screen`} style={frameStyle} />
              </div>
            </figure>
          );
        })}
        {beforeFrame && originalUrl ? (
          <iframe
            ref={frameRef(BEFORE)}
            className="ip-cmp-before"
            src={srcOf(BEFORE)}
            title="Original (reads styles before the edits)"
            aria-hidden="true"
            tabIndex={-1}
          />
        ) : null}
      </div>
    </div>
  );
}
