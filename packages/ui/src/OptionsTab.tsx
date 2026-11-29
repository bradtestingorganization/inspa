/**
 * The right panel's Options tab (#148; master doc › Canvas screens › C06 Options, the right pane "Options"): while the
 * screen in focus has options (the same set CanvasOptions.tsx draws above it), compare and pick them here instead of
 * hunting for the frames on the canvas.
 *
 *   header   the target and the prompt: `<InvoiceSummary> “Make the totals stand out” · 3 options`
 *   View     Side by side (the canvas row) or Phone (the option frames at the phone width)
 *   rows     one per option: letter, short name, state (Writing… with the live mark / Ready with its diff summary /
 *            Failed with the reason) and Pick X
 *   Pick     Pick X, Ask for 3 more like X (More like this, #444) and Discard all options, for the chosen row
 *
 * Votes need Cloud: without it none are drawn (no fake counts). Every action calls the same handler as the tiles.
 */
import { useState } from "react";
import type { OptionFrame } from "./CanvasOptions.js";

/** How the option frames are shown on the canvas: the row as it is, or each frame at the phone width. */
export type OptionsView = "side" | "phone";

export type OptionRowState = "writing" | "ready" | "failed";

/** An option frame's state as the tab shows it (a frame with no url yet is being written). */
export function optionState(o: OptionFrame): OptionRowState {
  return o.error ? "failed" : o.url ? "ready" : "writing";
}

export interface OptionsTabProps {
  /** What the options change, e.g. `<InvoiceSummary>`; null = not known (the screen). */
  target: string | null;
  prompt: string | null;
  options: readonly OptionFrame[];
  /** The View switch; omitted = not offered (the options aren't frames on the canvas). */
  view?: OptionsView;
  onView?: (v: OptionsView) => void;
  /** A Pick or More like this is running: the actions wait. */
  busy?: boolean;
  /** The last action's error, in plain words. */
  note?: string | null;
  onPick: (letter: string) => void;
  /** More like this (#444); omitted = the server can't. */
  onMore?: (letter: string) => void;
  onDiscard: () => void;
}

export function OptionsTab({ target, prompt, options, view, onView, busy = false, note, onPick, onMore, onDiscard }: OptionsTabProps) {
  const [chosenLetter, setChosen] = useState<string | null>(null);
  const ready = options.filter((o) => optionState(o) === "ready");
  // The chosen row, while it is ready; else the first ready one.
  const chosen = ready.find((o) => o.letter === chosenLetter) ?? ready[0] ?? null;
  const writing = options.some((o) => optionState(o) === "writing");
  const count = options.length;
  return (
    <div className="ip-quick" data-testid="options-tab">
      <div className="ip-review-head" data-testid="options-tab-head">
        <strong>{target ?? "This screen"}</strong>
        <span>
          {prompt ? `“${prompt}” · ` : ""}
          {count} option{count === 1 ? "" : "s"}
        </span>
      </div>
      {view && onView && (
        <section className="ip-quick-section" aria-label="View">
          <h3>View</h3>
          <span className="ip-seg" role="group" aria-label="Options view">
            <button type="button" className="ip-toggle" aria-pressed={view === "side"} onClick={() => onView("side")}>
              Side by side
            </button>
            <button type="button" className="ip-toggle" aria-pressed={view === "phone"} onClick={() => onView("phone")}>
              Phone
            </button>
          </span>
        </section>
      )}
      <section className="ip-quick-section" aria-label="Options">
        <h3>Options</h3>
        <div className="ip-quick" role="list">
          {options.map((o) => {
            const state = optionState(o);
            return (
              <div key={o.letter} role="listitem" className="ip-quick-field" data-testid="options-tab-row" data-letter={o.letter} data-state={state}>
                <button
                  type="button"
                  className="ip-toggle"
                  aria-pressed={chosen?.letter === o.letter}
                  disabled={state !== "ready"}
                  onClick={() => setChosen(o.letter)}
                  title={state === "ready" ? `Choose option ${o.letter}` : undefined}
                >
                  <b>{o.letter}</b> {o.name}
                </button>
                <span className="ip-quick-meta" data-testid="options-tab-state">
                  {state === "writing" ? (
                    <>
                      <span className="ip-live" data-state="busy" aria-hidden="true" /> Writing…
                    </>
                  ) : state === "failed" ? (
                    `Failed: ${o.error}`
                  ) : (
                    `Ready${o.summary ? ` · ${o.summary}` : ""}`
                  )}
                </span>
                {state === "ready" && (
                  <button type="button" className="ip-hbtn" data-testid="options-tab-row-pick" disabled={busy} onClick={() => onPick(o.letter)}>
                    Pick {o.letter}
                  </button>
                )}
              </div>
            );
          })}
        </div>
      </section>
      <section className="ip-quick-section" aria-label="Pick">
        <h3>Pick</h3>
        <div className="ip-quick-more">
          <button type="button" className="ip-submit" data-testid="options-tab-pick" disabled={!chosen || busy} onClick={() => chosen && onPick(chosen.letter)}>
            Pick {chosen?.letter ?? ""}
          </button>
          {onMore && (
            <button
              type="button"
              className="ip-toggle"
              data-testid="options-tab-more"
              disabled={!chosen || busy || writing}
              onClick={() => chosen && onMore(chosen.letter)}
            >
              Ask for {count} more like {chosen?.letter ?? ""}
            </button>
          )}
          <button type="button" className="ip-toggle" data-testid="options-tab-discard" disabled={busy || writing} onClick={onDiscard}>
            Discard all options
          </button>
        </div>
        {note && (
          <p className="ip-quick-meta" role="alert">
            {note}
          </p>
        )}
      </section>
      <section className="ip-quick-section">
        <p className="ip-quick-meta">
          Each option is a real branch. Picking merges it into this session as one step and deletes the others. Votes need Cloud; picking works
          offline.
        </p>
      </section>
    </div>
  );
}
