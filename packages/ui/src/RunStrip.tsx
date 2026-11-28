/**
 * The run strip (Ink v8, the canvas prototype's `#strip` while the agent works): one quiet bar just above the dock with
 * the live mark, the step the agent is on (shimmering), how long it has been running, how many prompts wait, and
 * Cancel. It is the one place a running edit is shown; the composer under it carries the comet.
 *
 * The time counts from when the strip appears (a run starts it, the run's end removes it), in tenths of a second as
 * the prototype does. The step text is not a live region: the status line (the right panel's foot in the editor, the
 * resting bar's own status on the canvas) already announces it, so a screen reader hears each step once.
 */
import { useEffect, useState } from "react";

export interface RunStripProps {
  /** What the agent is doing now ("Reading InvoiceTable.tsx"). */
  step: string;
  /** Prompts waiting for this run (#733): a badge when there are any. */
  queued?: number;
  /** A picture of what the agent works from (a sketch Build sent): a small thumbnail before the step. */
  thumb?: string | undefined;
  /** Cancel the run. No button when it can't be cancelled. */
  onCancel?: (() => void) | undefined;
  /** Test ids: the strip, its step and its Cancel (the canvas's resting bar keeps its own). */
  testId?: string;
  stepTestId?: string;
  queuedTestId?: string;
  cancelTestId?: string;
}

/** Seconds since `t0`, to a tenth. */
export function elapsedLabel(t0: number, now: number): string {
  return `${(Math.max(0, now - t0) / 1000).toFixed(1)}s`;
}

const now = () => (typeof performance !== "undefined" ? performance.now() : Date.now());

export function RunStrip({ step, queued = 0, thumb, onCancel, testId = "run-strip", stepTestId = "run-strip-step", queuedTestId = "run-strip-queued", cancelTestId = "run-strip-cancel" }: RunStripProps) {
  const [t0] = useState(now);
  const [t, setT] = useState(t0);
  useEffect(() => {
    const id = setInterval(() => setT(now()), 100);
    return () => clearInterval(id);
  }, []);
  return (
    <div className="ip-strip ip-run-strip" data-testid={testId}>
      <span className="ip-live" data-state="busy" aria-hidden="true" />
      {thumb && <img className="ip-strip-thumb" data-testid="run-strip-thumb" src={thumb} alt="The sketch sent to the agent" />}
      <span className="ip-shimmer ip-strip-step" data-testid={stepTestId}>
        {step}
      </span>
      <span className="ip-strip-timer" aria-hidden="true">
        {elapsedLabel(t0, t)}
      </span>
      {queued > 0 && (
        <span className="ip-strip-badge" data-testid={queuedTestId}>
          {queued} queued
        </span>
      )}
      {onCancel && (
        <button type="button" className="ip-strip-btn" data-testid={cancelTestId} onClick={onCancel}>
          Cancel
        </button>
      )}
    </div>
  );
}
