/**
 * Agent failures you cannot miss (#1509). A failed edit already shows inline in the thread with Retry
 * (#256, #1222); with the thread closed nothing said so. This file holds the two things that do:
 *
 * - what the live mark shows (`LiveMark` in shell/TopBar.tsx): it turns to its failed state, and its
 *   popover (`AgentFailurePop`) names the failure and the fix, with Retry and Dismiss;
 * - the banner under the top bar (`AgentFailureBanner`, the one `.ip-banner` pattern), for a failure
 *   that blocks every edit until the designer does something: not signed in, not installed, rate
 *   limited, model unavailable (core's `AgentErrorKind`), or the connection to Inspa is gone.
 *   A one-off failure (timed out, crashed, rejected, changed nothing) gets the mark only.
 *
 * `describeAgentFailure` turns what the edit reported into plain words; `useAgentFailure` keeps the
 * current failure until the next successful edit or a dismiss. The banner never takes focus and is an
 * `alert` that mounts once per failure, so assistive tech reads it once.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError } from "./api.js";
import { Icon } from "./Icon.js";

export type AgentFailureKind =
  | "auth"
  | "not-installed"
  | "rate-limited"
  | "model-unavailable"
  | "connection"
  | "timeout"
  | "crashed"
  | "rejected"
  | "no-change";

export interface AgentFailure {
  kind: AgentFailureKind;
  /** What happened, in plain words: one sentence. */
  title: string;
  /** What to do about it: the adapter's hint (#1222) when it gave one. */
  fix?: string;
  /** The adapter's or the server's own message, when it adds something to the title. */
  detail?: string;
  /** Every edit will fail the same way until the designer acts: this one gets the banner. */
  blocking: boolean;
}

const BLOCKING: Partial<Record<AgentFailureKind, string>> = {
  auth: "The agent is not signed in.",
  "not-installed": "The agent is not installed.",
  "rate-limited": "The agent hit its rate or usage limit.",
  "model-unavailable": "The chosen model is not available.",
};

const CONNECTION_FIX = "Check that `inspa` is still running in your terminal, then retry.";

/** What a failed edit reported: the error the API threw, and the `agentErrorKind` of the stream's `error` event. */
export interface FailureReport {
  message: string;
  /** Core's `EditErrorReason`, when the edit stream ended with one. */
  reason?: string | undefined;
  hint?: string | undefined;
  agentErrorKind?: string | undefined;
  /** The request never got an answer from the Inspa server (fetch threw, or the stream was cut). */
  network?: boolean | undefined;
}

/** The failure in plain words, or null when it is not one (the designer pressed Stop). Pure. */
export function describeAgentFailure(r: FailureReport): AgentFailure | null {
  if (r.reason === "cancelled") return null;
  const fix = r.hint ? { fix: r.hint } : {};
  const blocking = r.agentErrorKind ? BLOCKING[r.agentErrorKind as AgentFailureKind] : undefined;
  if (blocking) return { kind: r.agentErrorKind as AgentFailureKind, title: blocking, ...fix, detail: r.message, blocking: true };
  if (r.network) return { kind: "connection", title: "Lost the connection to Inspa.", fix: CONNECTION_FIX, detail: r.message, blocking: true };
  if (r.reason === "timeout" || (r.reason === "agent-failed" && /\btimed out\b|\btimeout\b/i.test(r.message))) {
    return { kind: "timeout", title: "The agent timed out before it finished.", fix: r.hint ?? "Retry, or ask for a smaller change.", detail: r.message, blocking: false };
  }
  if (r.reason === "agent-failed" || r.reason === undefined) {
    return { kind: "crashed", title: "The agent stopped before it finished.", ...fix, detail: r.message, blocking: false };
  }
  return { kind: "rejected", title: "The edit was rejected.", ...fix, detail: r.message, blocking: false };
}

/** An edit that finished without changing a file: nothing the designer asked for happened. */
export const NO_CHANGE_FAILURE: AgentFailure = {
  kind: "no-change",
  title: "The agent finished without changing anything.",
  fix: "Retry, or say more exactly what should change.",
  blocking: false,
};

/** `FailureReport` for whatever `api.edit` threw. `agentErrorKind` comes from the stream (`streamErrorKind`). */
export function failureReportOf(err: unknown, agentErrorKind?: string): FailureReport {
  const message = err instanceof Error ? err.message : String(err);
  if (err instanceof ApiError) {
    // 502: the stream closed before the edit finished (api/edit.ts).
    // No reason and a 4xx: the server refused the request before a job started (bad request, another edit running).
    const reason = err.reason ?? (err.status >= 400 && err.status < 500 ? "invalid-request" : undefined);
    return { message, reason, hint: err.hint, agentErrorKind, network: !err.reason && err.status === 502 };
  }
  if (err instanceof Error && err.name === "AbortError") return { message, reason: "cancelled" };
  // fetch itself threw: the server is gone or the network is.
  return { message, network: true };
}

/** `agentErrorKind` of an edit stream's `error` event (core's `EditEvent`), else undefined. */
export function streamErrorKind(ev: unknown): string | undefined {
  if (!ev || typeof ev !== "object") return undefined;
  const e = ev as { type?: unknown; agentErrorKind?: unknown };
  return e.type === "error" && typeof e.agentErrorKind === "string" ? e.agentErrorKind : undefined;
}

/** The failure being shown, with what Retry reruns (`R`: the thread's retry input). */
export interface ShownFailure<R> {
  failure: AgentFailure;
  /** Counts failures, so a second one in a row is a new banner (announced again). */
  n: number;
  retry: R;
  /** The banner's close was pressed: the mark stays failed, the banner goes. */
  bannerClosed: boolean;
}

export interface AgentFailureState<R> {
  shown: ShownFailure<R> | null;
  /** A failed edit. A null failure (Stop) changes nothing. */
  report: (failure: AgentFailure | null, retry: R) => void;
  /** A successful edit, or Dismiss in the mark's popover: back to normal. */
  clear: () => void;
  closeBanner: () => void;
}

/** The current agent failure: set by a failed edit, kept until a successful one or a dismiss. */
export function useAgentFailure<R>(): AgentFailureState<R> {
  const [shown, setShown] = useState<ShownFailure<R> | null>(null);
  const report = useCallback((failure: AgentFailure | null, retry: R) => {
    if (failure) setShown((cur) => ({ failure, retry, n: (cur?.n ?? 0) + 1, bannerClosed: false }));
  }, []);
  const clear = useCallback(() => setShown(null), []);
  const closeBanner = useCallback(() => setShown((cur) => (cur ? { ...cur, bannerClosed: true } : cur)), []);
  return { shown, report, clear, closeBanner };
}

/** What the live mark needs to show a failure (`LiveMark`'s `failure`). */
export interface LiveFailure {
  failure: AgentFailure;
  /** An edit is running: Retry waits. */
  busy: boolean;
  onRetry: () => void;
  onDismiss: () => void;
}

/** The retry button's words: "Check again" when the agent is not signed in (#1453), which reads the status again and sends. */
export function retryLabel(f: AgentFailure): string {
  return f.kind === "auth" ? "Check again" : "Retry";
}

/** One line for the mark's name and tooltip. */
export function failureLabel(f: AgentFailure): string {
  return `Agent failed: ${f.title}`;
}

/** The mark's popover rows for a failure: the fix, the adapter's message, then Retry and Dismiss. */
export function AgentFailurePop({ failure, busy, onRetry, onDismiss }: LiveFailure) {
  return (
    <>
      {failure.fix && (
        <div className="ip-live-pop-row" data-kind="warn" data-testid="agent-failure-fix">
          <span>{failure.fix}</span>
        </div>
      )}
      {failure.detail && (
        <div className="ip-live-pop-row" data-testid="agent-failure-detail">
          <span>{failure.detail}</span>
        </div>
      )}
      <div className="ip-live-pop-row">
        <span />
        <button type="button" className="ip-toggle" data-testid="agent-failure-pop-retry" disabled={busy} onClick={onRetry}>
          {retryLabel(failure)}
        </button>
        <button type="button" className="ip-toggle" data-testid="agent-failure-dismiss" onClick={onDismiss}>
          Dismiss
        </button>
      </div>
    </>
  );
}

export interface AgentFailureBannerProps {
  /** The failure to show; the banner renders only for a blocking one whose banner was not closed. */
  shown: Pick<ShownFailure<unknown>, "failure" | "n" | "bannerClosed"> | null;
  busy: boolean;
  onRetry: () => void;
  onClose: () => void;
  /**
   * The field the banner's actions follow in the tab order (#1633): the composer. The banner sits above
   * it in the page, so Tab from that field goes to the banner's first action, and Shift+Tab from there
   * goes back. Nothing moves focus on its own.
   */
  after?: () => HTMLElement | null;
}

/**
 * The banner under the top bar. It is an `alert` keyed by the failure's number: it mounts once per
 * failure (read once), stays put while a retry runs, and is gone when `shown` is (a successful retry).
 * Nothing in it is focused on mount; its actions come right after `after` (the composer) in the tab order.
 */
export function AgentFailureBanner({ shown, busy, onRetry, onClose, after }: AgentFailureBannerProps) {
  const first = useRef<HTMLButtonElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const visible = !!shown && shown.failure.blocking && !shown.bannerClosed;
  useEffect(() => {
    if (!visible || !after) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Tab" || e.defaultPrevented || e.altKey || e.metaKey || e.ctrlKey) return;
      const field = after();
      const target = first.current && !first.current.disabled ? first.current : close.current;
      if (!field || !target) return;
      if (!e.shiftKey && document.activeElement === field) {
        e.preventDefault();
        target.focus();
      } else if (e.shiftKey && document.activeElement === target) {
        e.preventDefault();
        field.focus();
      }
    };
    // Bubble phase: a field that uses Tab itself (and prevents the default) keeps it.
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [visible, after]);
  if (!shown || !visible) return null;
  const { failure } = shown;
  const text = failure.fix ? `${failure.title} ${failure.fix}` : failure.title;
  return (
    <div key={shown.n} className="ip-banner" data-kind="error" data-failure={failure.kind} role="alert" data-testid="agent-failure-banner">
      <Icon name="warn" className="ip-banner-icon" />
      <span className="ip-banner-text" title={text}>
        {text}
      </span>
      <span className="ip-banner-action">
        <button ref={first} type="button" className="ip-toggle" data-testid="agent-failure-retry" disabled={busy} onClick={onRetry}>
          {retryLabel(failure)}
        </button>
      </span>
      <button ref={close} type="button" className="ip-icon-btn ip-banner-close" aria-label="Dismiss" onClick={onClose}>
        <Icon name="close" />
      </button>
    </div>
  );
}
