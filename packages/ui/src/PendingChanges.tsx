import { type PendingGroup, pendingCount, pendingLabels } from "./design.js";

export interface PendingChangesProps {
  groups: PendingGroup[];
  /** Run the changes as one edit (diff, undo, guardrail, hot reload). */
  onApply: () => void;
  /** Drop them and put the app back the way the code renders it. */
  onDiscard: () => void;
  /** An edit is running: the buttons wait. */
  busy?: boolean;
}

/**
 * The pending design changes (#190): what design-mode drags previewed, not yet
 * in the code. Kept in its own component so the style inspector (#189) and the
 * workspace shell's right panel (#209) can reuse or move it.
 */
export function PendingChanges({ groups, onApply, onDiscard, busy }: PendingChangesProps) {
  const n = pendingCount(groups);
  if (!n) return null;
  return (
    <section className="ip-pending" aria-label="Pending design changes" data-testid="pending-changes">
      <span className="ip-pending-title">
        {n} pending change{n === 1 ? "" : "s"}
      </span>
      <ul className="ip-pending-list">
        {pendingLabels(groups).map((g) => (
          <li key={g.key}>
            <code>{g.element}</code> {g.items.join(", ")}
          </li>
        ))}
      </ul>
      <span className="ip-pending-actions">
        <button type="button" className="ip-submit" onClick={onApply} disabled={busy}>
          Apply changes
        </button>
        <button type="button" className="ip-cancel" onClick={onDiscard} disabled={busy}>
          Discard
        </button>
      </span>
    </section>
  );
}
