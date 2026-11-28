/**
 * Undo from the change list (Changes, in the editor's panel and the canvas's): **Undo this change** on one change,
 * **Undo all changes on this screen** / **Undo all design-system changes** on a group, and the toast after each with
 * Redo (and Undo again after a Redo).
 *
 * How an undo runs, by what history allows:
 * - The newest changes (every change from some step up to the current one): plain History moves (`goto`), so Redo
 *   keeps them and the session's list is unchanged.
 * - Anything else (an earlier change, with later ones kept): `revert` on the server, which reverse-applies those
 *   changes to the current files as one new step. It refuses, changing nothing, when a later change edited the same
 *   lines; the toast says so and names the files. Redo of a revert is a History move back to before it.
 */
import { createContext, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type { SessionAction, SessionActionResult } from "./api/session.js";
import { ApiError } from "./api/http.js";
import type { ChangeGroup } from "./changeScope.js";
import { Icon } from "./Icon.js";
import "./change-undo.css";

export type UndoOp = { action: "goto"; n: number } | { action: "revert"; steps: number[] };

/** Screen titles by route from the canvas workspace, for the editor's change list (Home provides it). */
export const ScreenTitlesContext = createContext<ReadonlyMap<string, string> | undefined>(undefined);

/**
 * How to undo `steps` from step `cur`: null when none of them is in the files (n 1..cur). The newest run of changes
 * up to the current one is a History move (Redo keeps it); anything else is a revert that keeps the later changes.
 */
export function undoOp(cur: number, steps: readonly number[]): UndoOp | null {
  const live = [...new Set(steps)].filter((n) => n > 0 && n <= cur).sort((a, b) => a - b);
  if (!live.length) return null;
  const k = cur - live.length;
  if (live.every((n, i) => n === k + 1 + i)) return { action: "goto", n: k };
  return { action: "revert", steps: live };
}

/** The steps of a group that can be undone: those whose change is in the files now. */
export function undoableSteps(group: Pick<ChangeGroup<{ n: number }>, "steps">, cur: number): number[] {
  return group.steps.map((s) => s.n).filter((n) => n > 0 && n <= cur);
}

/** The words for an undo of a group: "Undo all changes on Pricing", "Undo all design-system changes". */
export function groupUndoLabel(group: Pick<ChangeGroup<unknown>, "scope" | "label">): string {
  if (group.scope.kind === "system") return "Undo all design-system changes";
  if (group.scope.kind === "app") return "Undo all whole-app changes";
  return `Undo all changes on ${group.label.split(" · ")[0]}`;
}

type Act = (action: SessionAction, body: { n?: number; steps?: number[] }) => Promise<SessionActionResult>;

export interface ChangeToast {
  kind: "info" | "error";
  text: string;
  files?: string[];
  /** The toast's button: Redo after an undo, Undo after a redo. */
  button?: { label: "Redo" | "Undo"; run: () => void };
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/**
 * The undo actions of a change list. `act` runs a session action and applies its result (the host owns the session);
 * without it, nothing can be undone from the list.
 */
export function useChangeUndo({ cur: at, act, busy }: { cur: number | null; act?: Act | undefined; busy?: boolean }) {
  const [toast, setToast] = useState<ChangeToast | null>(null);
  const [running, setRunning] = useState(false);
  const cur = useRef(at ?? 0);
  cur.current = at ?? 0;
  // The toast goes away on its own after a while (not while it shows an error).
  useEffect(() => {
    if (!toast || toast.kind === "error") return;
    const t = setTimeout(() => setToast(null), 8000);
    return () => clearTimeout(t);
  }, [toast]);

  const runOp = useCallback(
    async (op: UndoOp, what: string, flipped: boolean): Promise<void> => {
      if (!act) return;
      const from = cur.current;
      setRunning(true);
      try {
        const res = await act(op.action, op.action === "goto" ? { n: op.n } : { steps: op.steps });
        const now = res.session?.cur ?? 0;
        // What brings it back: the History position before the move (before the revert step, for a revert).
        const back: UndoOp = { action: "goto", n: op.action === "goto" ? from : now - 1 };
        const label = flipped ? "Undo" : "Redo";
        const text = flipped ? `Brought back ${what}` : `Undid ${what}`;
        setToast({
          kind: "info",
          text,
          button: {
            label,
            run: () => {
              // History moved since (another edit or undo): a History move would land elsewhere. A revert's undo can
              // still be brought back by reverting the revert step itself.
              if (cur.current !== now) {
                if (op.action === "revert" && !flipped && now <= cur.current) void runOp({ action: "revert", steps: [now] }, what, true);
                else setToast({ kind: "error", text: "History moved since. Use Undo and Redo in History instead" });
                return;
              }
              void runOp(back, what, !flipped);
            },
          },
        });
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        const files = e instanceof ApiError ? e.files : undefined;
        setToast({ kind: "error", text: `Couldn't ${flipped ? "bring back" : "undo"} ${what}: ${msg}`, ...(files?.length ? { files } : {}) });
      } finally {
        setRunning(false);
      }
    },
    [act],
  );

  const can = !!act && at !== null && !busy && !running;
  /** Undo one change (it may be an earlier one: the later ones stay). */
  const undoChange = (n: number) => {
    if (!can) return;
    const op = undoOp(cur.current, [n]);
    if (op) void runOp(op, `change ${n}`, false);
  };
  /** Undo every change of a group that is in the files. */
  const undoGroup = (group: ChangeGroup<{ n: number }>) => {
    if (!can) return;
    const steps = undoableSteps(group, cur.current);
    const op = undoOp(cur.current, steps);
    const where = group.scope.kind === "system" ? "design-system " : group.scope.kind === "app" ? "whole-app " : "";
    const on = group.scope.kind === "screen" ? ` on ${group.label.split(" · ")[0]}` : "";
    if (op) void runOp(op, `${plural(steps.length, `${where}change`)}${on}`, false);
  };
  return { can, running, toast, dismiss: () => setToast(null), undoChange, undoGroup };
}

/** The toast after an undo (Ink Toast: inverse, past tense, no full stop). */
export function ChangeUndoToast({ toast, onDismiss, busy }: { toast: ChangeToast | null; onDismiss: () => void; busy?: boolean }) {
  if (!toast) return null;
  return (
    <div className="ip-change-toast" data-kind={toast.kind} role={toast.kind === "error" ? "alert" : "status"} data-testid="change-toast">
      <span className="ip-change-toast-text" title={toast.files?.join("\n")}>
        {toast.text}
        {toast.files?.length ? ` (${toast.files.join(", ")})` : ""}
      </span>
      {toast.button && (
        <button type="button" data-testid="change-toast-action" disabled={busy} onClick={toast.button.run}>
          {toast.button.label}
        </button>
      )}
      <button type="button" className="ip-change-toast-x" aria-label="Dismiss" onClick={onDismiss}>
        <Icon name="close" />
      </button>
    </div>
  );
}

/**
 * A group's head in the change list: a caret that opens and closes it, its icon, label and count, and its undo, which
 * asks first ("Undo 3 changes on Pricing?"). `onOpenScreen` makes the label a button (the canvas focuses the screen).
 */
export function ChangeGroupHead({
  group,
  open,
  onToggle,
  undoable,
  onUndoAll,
  onOpenScreen,
  disabled,
  testId,
}: {
  group: ChangeGroup<unknown>;
  open: boolean;
  onToggle: () => void;
  /** How many of its changes are in the files (0: nothing to undo). */
  undoable: number;
  onUndoAll?: (() => void) | undefined;
  onOpenScreen?: (() => void) | undefined;
  disabled?: boolean | undefined;
  testId?: string;
}) {
  const [confirming, setConfirming] = useState(false);
  const icon = group.scope.kind === "screen" ? "screen" : "design";
  const name = group.label;
  const count = group.steps.length;
  const ask = groupUndoLabel(group);
  return (
    <div className="ip-change-group-head" data-testid={testId ?? "change-group-head"} data-scope={group.scope.kind}>
      <button type="button" className="ip-change-group-caret" aria-expanded={open} aria-label={`${open ? "Collapse" : "Expand"} ${name}`} onClick={onToggle}>
        <Icon name={open ? "chevron-down" : "chevron-right"} />
      </button>
      <Icon name={icon} />
      {onOpenScreen ? (
        <button type="button" className="ip-change-group-name ip-change-group-open" title={`Focus ${name}`} onClick={onOpenScreen}>
          {name}
        </button>
      ) : (
        <span className="ip-change-group-name" title={name}>
          {name}
        </span>
      )}
      <span className="ip-change-group-count" aria-label={plural(count, "change")}>
        {count}
      </span>
      {onUndoAll && undoable > 0 && !confirming && (
        <button type="button" className="ip-icon-btn ip-change-group-undo" data-testid="change-group-undo" disabled={disabled} title={ask} aria-label={ask} onClick={() => setConfirming(true)}>
          <Icon name="undo" />
        </button>
      )}
      {confirming && onUndoAll && (
        <span className="ip-change-confirm" role="group" aria-label={ask} data-testid="change-group-confirm">
          <span>{group.scope.kind === "screen" ? `Undo ${plural(undoable, "change")} here?` : `Undo ${plural(undoable, "change")}?`}</span>
          <button
            type="button"
            data-testid="change-group-confirm-yes"
            disabled={disabled}
            onClick={() => {
              setConfirming(false);
              onUndoAll();
            }}
          >
            Undo all
          </button>
          <button type="button" onClick={() => setConfirming(false)}>
            Cancel
          </button>
        </span>
      )}
    </div>
  );
}

/** The undo button on a change row (shown on hover and focus), beside its ⋯ menu. */
export function UndoChangeButton({ n, onUndo, disabled }: { n: number; onUndo: (n: number) => void; disabled?: boolean | undefined }): ReactNode {
  return (
    <button
      type="button"
      className="ip-icon-btn ip-change-undo"
      data-testid={`change-undo-${n}`}
      disabled={disabled}
      title={`Undo this change (change ${n}); later changes stay`}
      aria-label={`Undo change ${n}`}
      onClick={(e) => {
        e.stopPropagation();
        onUndo(n);
      }}
    >
      <Icon name="undo" />
    </button>
  );
}
