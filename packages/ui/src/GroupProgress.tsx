/**
 * Parallel multi-select (#1367), in a change's entry in Changes:
 *
 *  - `GroupProgress`: while the change runs, one row per agent call (one per file) with the
 *    file's name and what that call is doing right now (a running one has the live mark, its step shimmers).
 *  - `PartialResult`: when a call failed and the others landed, what was left unchanged and why,
 *    with the choice the designer has: keep what landed, or discard all (undo the step).
 */
import { fileName, groupStepLabel, partialNote, type EditGroup } from "./editGroups.js";
import "./multi.css";

export function GroupProgress({ groups }: { groups: readonly EditGroup[] }) {
  return (
    <ul className="ip-groups" data-testid="thread-groups" aria-label="Files being changed at the same time">
      {groups.map((g, i) => (
        <li key={i} className="ip-group" data-testid="thread-group" data-state={g.state} title={g.file}>
          {g.state === "running" && <span className="ip-live" data-state="busy" aria-hidden="true" />}
          <span className="ip-group-file">{fileName(g.file) || `File ${i + 1}`}</span>
          <span className="ip-group-step">{groupStepLabel(g)}</span>
        </li>
      ))}
    </ul>
  );
}

export interface PartialResultProps {
  groups: readonly EditGroup[];
  /** The designer has not chosen yet: show Keep and Discard. */
  ask: boolean;
  /** Another edit (or a history move) is running: the choice waits. */
  busy?: boolean;
  onKeep?: () => void;
  onDiscard?: () => void;
}

export function PartialResult({ groups, ask, busy = false, onKeep, onDiscard }: PartialResultProps) {
  const failed = groups.filter((g) => g.state === "failed");
  if (!failed.length) return null;
  return (
    <div className="ip-partial" data-testid="thread-partial" {...(ask ? { role: "alertdialog", "aria-label": "Some files were left unchanged" } : {})}>
      <p className="ip-partial-note">{partialNote(groups)}</p>
      <ul className="ip-partial-list">
        {failed.map((g) => (
          <li key={g.file} title={g.file}>
            <span className="ip-group-file">{fileName(g.file)}</span>
            <span>{g.error ?? "The agent failed on this file."}</span>
          </li>
        ))}
      </ul>
      {ask && (onKeep || onDiscard) && (
        <div className="ip-partial-actions">
          {onKeep && (
            <button type="button" data-testid="partial-keep" disabled={busy} onClick={onKeep}>
              Keep what landed
            </button>
          )}
          {onDiscard && (
            <button type="button" className="ip-cancel" data-testid="partial-discard" disabled={busy} onClick={onDiscard}>
              Discard all
            </button>
          )}
        </div>
      )}
    </div>
  );
}
