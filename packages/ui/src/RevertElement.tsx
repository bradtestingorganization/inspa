/**
 * Reset element to session start (#470): the "Reset to session start" command (palette) and the
 * Inspector's context action for the selected element. Both are disabled, with the server's
 * reason as the tooltip, while the element is unchanged in this session (or new, or unmatchable).
 *
 * The hook asks `GET /api/revert-element` again whenever the target or the session moves (`stamp`),
 * and `POST`s the reset, which the server records as one `revert` step (Undo / History).
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { InspaApi, RevertElementInfo, RevertElementResponse } from "./api.js";
import type { Command } from "./commands.js";

export interface RevertElementOptions {
  /** The selected element's source location (its call site for an instance), or null. */
  target: string | null;
  info: InspaApi["revertElementInfo"];
  revert: InspaApi["revertElement"];
  /** Changes whenever the session does (step count, current step), so the check is redone. */
  stamp: string;
  /** Another edit is running. */
  busy: boolean;
  route: () => { route?: string };
  onApplied: (res: RevertElementResponse) => void;
  onError: (message: string, reason?: string) => void;
}

export interface RevertElementUi {
  command: Command;
  /** The Inspector's context action, or null when there is no single selected element. */
  action: ReactNode;
}

export function useRevertElement(opts: RevertElementOptions): RevertElementUi {
  const { target, info, revert, stamp, busy } = opts;
  const [state, setState] = useState<{ target: string; info: RevertElementInfo } | null>(null);
  const [running, setRunning] = useState(false);
  // The api functions may be new objects every render; only the target and the session re-check.
  const infoRef = useRef(info);
  infoRef.current = info;
  const hasInfo = !!info;

  useEffect(() => {
    const ask = infoRef.current;
    if (!target || !ask) return;
    let live = true;
    ask(target).then(
      (r) => live && setState({ target, info: r }),
      (e: unknown) => live && setState({ target, info: { changed: false, error: (e as Error).message } }),
    );
    return () => {
      live = false;
    };
  }, [target, hasInfo, stamp]);

  const current = state && state.target === target ? state.info : null;
  const available = !!target && !!revert;
  const enabled = available && !!current?.changed && !busy && !running;
  const reason = !available
    ? "Select one element first"
    : !current
      ? "Checking whether it changed…"
      : !current.changed
        ? (current.error ?? "This element hasn't changed in this session.")
        : undefined;

  const run = () => {
    if (!enabled || !target || !revert) return;
    setRunning(true);
    revert({ target, ...opts.route() }).then(
      (res) => {
        setRunning(false);
        setState({ target, info: { changed: false, error: "This element hasn't changed in this session." } });
        opts.onApplied(res);
      },
      (e: unknown) => {
        setRunning(false);
        opts.onError(`Couldn't reset it: ${(e as Error).message}`, (e as { reason?: string }).reason);
      },
    );
  };

  const command: Command = {
    id: "revert-element",
    title: "Reset to session start",
    group: "Selection",
    keywords: "revert restore original undo element put back discard changes",
    disabled: !enabled,
    ...(reason ? { reason } : {}),
    run,
  };

  const action = available ? (
    <button
      type="button"
      className="ip-link-btn ip-insp-swap"
      data-testid="inspector-revert"
      disabled={!enabled}
      title={reason ?? "Put this element's code (and its own CSS rules) back the way it was at the session start, keeping your other edits"}
      onClick={run}
    >
      Reset to session start
    </button>
  ) : null;

  return { command, action };
}
