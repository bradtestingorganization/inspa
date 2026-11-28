/**
 * Where the open-project pipeline is (#1484, open-project.ts): "Step 2 of 3" and the steps this project needs,
 * each with its state in words. The shell draws it above the step that is on screen.
 *
 * It takes no room for a project that needs one step or none: there is nothing to count. The list is not a live
 * region: the shell moves focus to the step's heading, which is described by the count ({@link COUNT_ID}).
 */
import "./open-progress.css";
import { stepCount, type OpenProgress as Progress, type StepState } from "./open-project.js";

/** The id of the "Step 2 of 3" line, for the heading's `aria-describedby`. */
export const COUNT_ID = "ipl-progress-count";

/** A step's state, in the words the list shows. */
export const STATE_WORDS: Record<StepState, string> = {
  pending: "Not started",
  running: "In progress",
  "needs-you": "Needs you",
  failed: "Did not work",
  done: "Done",
};

// The kit's status dot (live-mark.css `.ip-live`): green by default, moving while busy, red for an error, grey for unknown.
const DOT: Record<StepState, string | undefined> = { pending: "unknown", running: "busy", "needs-you": "busy", failed: "error", done: undefined };

export function OpenProgress({ progress }: { progress: Progress }) {
  const count = stepCount(progress);
  if (progress.items.length < 2) return null;
  return (
    <div className="ipl-progress" data-testid="open-progress">
      {count ? (
        <p className="ipl-progress-count" id={COUNT_ID} data-testid="open-progress-count">
          {count}
        </p>
      ) : null}
      <ol className="ipl-progress-list" aria-label="Set-up steps">
        {progress.items.map((item) => (
          <li key={item.id} className="ipl-progress-item" data-step={item.id} data-state={item.state} aria-current={progress.phase === "step" && item.id === progress.current ? "step" : undefined}>
            <span className="ip-live" data-state={DOT[item.state]} aria-hidden="true" />
            <span className="ipl-progress-name">{item.title}</span>
            <span className="ipl-progress-state">{STATE_WORDS[item.state]}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}
