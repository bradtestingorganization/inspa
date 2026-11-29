/**
 * Options are frames (Ink v8, change list B9): a screen's options sit on the canvas above it, in a dashed group, one
 * frame per option, as the Ink VariantTile: a header with its letter and short name, the option's live app on its
 * branch, and a footer with the diff summary (`+3 −1 · 1 file`) and the tile's one primary, **Pick A**. While an option
 * is being generated its frame is "not real yet": the agent's spark stroke, the prototype's skeleton on a 25% dither,
 * and a Generating badge with the LiveMark. Picking one keeps it (its changes land in the session) and the others go.
 *
 * The same row is the options of a focused screen (focus on the canvas): asked in the editor, they appear above the
 * screen being edited instead of on a separate board. Each live frame is keyed by its letter and keeps its `src`, so a
 * re-render (a zoom, a pan, an option arriving) never reloads one.
 */
import type { BoardState } from "./App.js";
import { Skeleton } from "./Board.js";
import { TITLE_BAR, type Screen } from "./canvasModel.js";
import { atPath } from "./VariantFullscreen.js";

export interface OptionFrame {
  letter: string;
  name: string;
  /** The option's own dev server; null while it is being generated. */
  url: string | null;
  /** The diff summary, `+3 −1 · 1 file`, once it is ready. */
  summary?: string;
  /** Why it failed to start, when it did. */
  error?: string;
}

const GAP = 48;
/** The footer under each frame (the diff summary and Pick), in canvas units at 1:1. */
export const OPTION_FOOT = TITLE_BAR;

/** Where a screen's options go: a row above it, the same total width, each frame scaled to fit. `y` is the row's top (its headers). */
export function optionLayout(s: Screen, n: number): { x: number; y: number; w: number; h: number; scale: number } {
  const scale = Math.min(0.5, (s.w - GAP * (n - 1)) / n / s.w);
  const w = s.w * scale;
  const h = s.h * scale;
  return { x: s.x, y: s.y - TITLE_BAR - GAP - OPTION_FOOT - h - TITLE_BAR, w, h, scale };
}

/** `+3 −1 · 1 file` for an option's diffs (tabular numerals in the footer). */
export function diffSummary(diffs: ReadonlyArray<{ added?: number; removed?: number }> | undefined, files: number): string {
  const added = (diffs ?? []).reduce((n, d) => n + (d.added ?? 0), 0);
  const removed = (diffs ?? []).reduce((n, d) => n + (d.removed ?? 0), 0);
  return `+${added} −${removed} · ${files} file${files === 1 ? "" : "s"}`;
}

/**
 * A screen's options as frames, from its board state: generating (no url yet), live or failed; null when it has none
 * (no options, or a plan still being reviewed). The canvas draws these, and the right panel's Options tab lists them.
 */
export function boardFrames(b: BoardState): OptionFrame[] | null {
  if (b.kind === "pending") return b.branches.map((br, i) => ({ letter: "ABCDEFGH"[i] ?? String(i + 1), name: b.names?.[i] ?? br, url: null }));
  if (b.kind !== "ready") return null;
  return b.variants.map((v, i) => ({
    letter: (v.letter ?? "abcdefgh"[i] ?? String(i + 1)).toUpperCase(),
    // A short name (the direction, "Warm"), the headline when there is none.
    name: v.direction?.name ?? v.headline ?? v.branch,
    url: v.url,
    summary: diffSummary(v.diffs, v.changedFiles?.length ?? v.diffs?.length ?? 0),
    ...(v.state === "failed" || v.error ? { error: v.error ?? "This option failed to start." } : {}),
  }));
}

/** The phone width (the Phone preset): the Options tab's Phone view draws each option frame at it. */
export const PHONE_WIDTH = 390;

export function CanvasOptions({
  screen,
  route = screen.route,
  options,
  live,
  chrome,
  focused = false,
  phone = false,
  onPick,
  onDiscard,
}: {
  screen: Screen;
  /** The screen's page (with its data state): each option's dev server is opened on it, not on the app's start page. */
  route?: string;
  options: readonly OptionFrame[];
  live: boolean;
  chrome: number;
  /** The screen is focused (its editor is open over the canvas): the row stays bright and usable above it. */
  focused?: boolean;
  /** The Options tab's Phone view (#148): each option's page at the phone width, at the row's scale. */
  phone?: boolean;
  onPick: (s: Screen, letter: string) => void;
  /** Drop every option (none kept); omitted = no Discard. */
  onDiscard?: (s: Screen) => void;
}) {
  if (!options.length) return null;
  const { x, y, w: rowW, h, scale } = optionLayout(screen, options.length);
  // Phone: each frame shows the option's page at the phone width (never wider than the row's frame).
  const pageW = phone ? Math.min(PHONE_WIDTH, screen.w) : screen.w;
  const w = phone ? pageW * scale : rowW;
  const pad = GAP / 2;
  const mark = focused ? { "data-focused": "" } : {};
  const stop = (e: { stopPropagation: () => void }) => e.stopPropagation();
  return (
    <>
      <div
        className="ip-options-group"
        data-testid="canvas-options"
        aria-hidden="true"
        {...mark}
        style={{ left: x - pad, top: y - pad, width: options.length * w + (options.length - 1) * GAP + pad * 2, height: TITLE_BAR + h + OPTION_FOOT + pad * 2 }}
      />
      {onDiscard && options.every((o) => o.url || o.error) && (
        <div className="ip-options-bar" {...mark} style={{ left: x + options.length * w + (options.length - 1) * GAP + pad, top: y - pad, transform: `scale(${chrome})` }}>
          <button type="button" className="ip-hbtn" data-testid="canvas-options-discard" onPointerDown={stop} onClick={() => onDiscard(screen)} title="Drop these options and keep the screen as it is">
            Discard
          </button>
        </div>
      )}
      {options.map((o, i) => {
        const ready = !!o.url && !o.error;
        const state = o.error ? "failed" : o.url ? "ready" : "generating";
        return (
          <div key={o.letter} className="ip-option-frame" data-testid="canvas-option" data-letter={o.letter} data-state={state} data-view={phone ? "phone" : "side"} {...mark} style={{ left: x + i * (w + GAP), top: y, width: w, paddingTop: TITLE_BAR, paddingBottom: OPTION_FOOT }}>
            <div className="ip-option-head" style={{ width: w / chrome, height: TITLE_BAR, transform: `scale(${chrome})` }}>
              <span className="ip-option-letter">{o.letter}</span>
              <span className="ip-option-name" title={o.name}>
                {o.name}
              </span>
              {state === "generating" && (
                <span className="ip-option-busy">
                  <span className="ip-live" data-state="busy" aria-hidden="true" />
                  Generating
                </span>
              )}
            </div>
            <div className={ready ? "ip-option-body" : state === "generating" ? "ip-option-body ip-spark" : "ip-option-body"} style={{ height: h }}>
              {o.error ? (
                <div className="ip-option-error" role="alert">
                  {o.error}
                </div>
              ) : o.url && live ? (
                <iframe className="ip-option-live" title={`Option ${o.letter}`} src={atPath(o.url, route)} tabIndex={-1} style={{ width: pageW, height: screen.h, transform: `scale(${scale})` }} />
              ) : (
                <>
                  <span className="ip-option-dither" aria-hidden="true" />
                  <Skeleton />
                </>
              )}
            </div>
            <div className="ip-option-foot" style={{ top: TITLE_BAR + h, width: w / chrome, height: OPTION_FOOT, transform: `scale(${chrome})` }}>
              <span className="ip-option-sum" data-testid="canvas-option-summary">
                {ready ? (o.summary ?? "") : state === "failed" ? "Didn’t start" : "Not real yet"}
              </span>
              {ready && (
                <button type="button" className="ip-hbtn ip-option-pick" data-testid="canvas-option-pick" onPointerDown={stop} onClick={() => onPick(screen, o.letter)} title={`Keep option ${o.letter} (its changes land in your session)`}>
                  Pick {o.letter}
                </button>
              )}
            </div>
          </div>
        );
      })}
    </>
  );
}
