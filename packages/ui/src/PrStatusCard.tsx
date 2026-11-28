/**
 * PR status card (#1510): where a handed-off session's pull request stands, in the app.
 *
 *   PR #12  Invoice polish                      [In review]  Refresh
 *   ✓ Checks passing      Changed since handoff · 1 new change
 *
 * It shows the PR's number and title, its state (Draft / In review / Approved / Shipped / Closed),
 * its checks (passing, failing with the first failing check's name, running) and "Changed since
 * handoff" when the session moved on. All of it is read by the server with one `gh pr view`
 * (core's `session/status.ts`). When that can't be read (no `gh`, signed out, offline) the card
 * says "Handed off" with the link and "Status unavailable": that is a state, not an error.
 *
 * {@link PrStatusCard} only draws what it is given: the Sessions view hands it each card.
 * {@link SessionPrStatus} reads one session's status for the Hand off sheet: once when it mounts
 * (the sheet opened, or a handoff just finished) and again on **Refresh**. Nothing here polls.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { PrChecks, SessionCard } from "./api.js";
import { Icon } from "./Icon.js";
import "./prstatus.css";

/** What the card draws: the status fields of a Sessions view card. */
export type PrStatusInfo = Pick<SessionCard, "status" | "label" | "branch" | "pr" | "changedSinceHandoff" | "changesSinceHandoff">;

/**
 * The state in words. A pull request that is still a draft reads "Draft" until someone approves
 * it; everything else is the server's label.
 */
export function prStatusLabel(info: Pick<PrStatusInfo, "status" | "label" | "pr">): string {
  return info.status === "in-review" && info.pr?.draft ? "Draft" : info.label;
}

/** The checks line: its words and whether it needs a look. */
export function checksLabel(checks: PrChecks): { text: string; tone: "ok" | "warn" | "busy" } {
  if (checks.state === "passing") return { text: "Checks passing", tone: "ok" };
  if (checks.state === "running") return { text: "Checks running", tone: "busy" };
  const more = checks.failed - 1;
  const name = checks.failing ? `: ${checks.failing}` : "";
  return { text: `Checks failing${name}${checks.failing && more > 0 ? ` and ${more} more` : ""}`, tone: "warn" };
}

/** "Changed since handoff", with how many changes came after it when that is known. */
export function changedLabel(info: Pick<PrStatusInfo, "changesSinceHandoff">): string {
  const n = info.changesSinceHandoff;
  return n > 0 ? `Changed since handoff · ${n} new ${n === 1 ? "change" : "changes"}` : "Changed since handoff";
}

/** The status a handoff's own answer gives before (or without) a read of the PR: "Handed off" with the link. */
export function handedOffInfo(handoff: { branch?: string | null; prUrl?: string | null }): PrStatusInfo {
  const url = handoff.prUrl && /^https?:\/\//.test(handoff.prUrl) ? handoff.prUrl : undefined;
  const number = url ? Number(/\/pull\/(\d+)/.exec(url)?.[1]) : NaN;
  return {
    status: "handed-off",
    label: "Handed off",
    ...(handoff.branch ? { branch: handoff.branch } : {}),
    ...(Number.isInteger(number) ? { pr: { number, ...(url ? { url } : {}) } } : {}),
    changedSinceHandoff: false,
    changesSinceHandoff: 0,
  };
}

export interface PrStatusCardProps {
  info: PrStatusInfo;
  /** Read the status again; shows **Refresh**. */
  onRefresh?: () => void;
  /** A read is running. */
  refreshing?: boolean;
  /** Leave the state badge out (the Sessions view's card already has it in its heading). */
  hideState?: boolean;
}

export function PrStatusCard({ info, onRefresh, refreshing = false, hideState = false }: PrStatusCardProps) {
  // A session that was never handed off has no pull request to talk about.
  if (info.status === "draft") return null;
  const { pr } = info;
  const unread = info.status === "handed-off";
  const checks = !unread && pr?.checks ? checksLabel(pr.checks) : null;
  const prName = pr ? (
    <>
      <Icon name="pr" />
      PR #{pr.number}
    </>
  ) : null;
  return (
    <div className="ip-prstatus" role="group" aria-label="Pull request" data-status={info.status} data-testid="pr-status-card">
      <div className="ip-prstatus-head">
        {pr ? (
          pr.url ? (
            <a className="ip-session-pr" href={pr.url} target="_blank" rel="noreferrer" data-testid="session-pr">
              {prName}
            </a>
          ) : (
            <span className="ip-session-pr" data-testid="session-pr">
              {prName}
            </span>
          )
        ) : (
          info.branch && (
            <span className="ip-session-pr" data-testid="session-branch">
              <Icon name="pr" />
              Branch <code className="ip-history-chip">{info.branch}</code>
            </span>
          )
        )}
        <span className="ip-prstatus-title" data-testid="pr-status-title" title={pr?.title}>
          {pr?.title}
        </span>
        {!hideState && (
          <span className="ip-session-status" data-status={info.status} data-testid="pr-status-state">
            {info.status === "shipped" && <Icon name="tick" />}
            {prStatusLabel(info)}
          </span>
        )}
        {onRefresh && (
          <button type="button" className="ip-link-btn ip-prstatus-refresh" data-testid="pr-status-refresh" disabled={refreshing} onClick={onRefresh}>
            {refreshing ? "Reading…" : "Refresh"}
          </button>
        )}
      </div>
      {(checks || unread || info.changedSinceHandoff) && (
        <div className="ip-prstatus-facts">
          {checks && (
            <span className="ip-session-check" data-tone={checks.tone} data-testid="pr-status-checks">
              {checks.tone !== "busy" && <Icon name={checks.tone === "ok" ? "ok" : "warn"} />}
              {checks.text}
            </span>
          )}
          {unread && (
            <span
              className="ip-prstatus-note"
              data-testid="pr-status-unavailable"
              title="Inspa reads the pull request with the GitHub CLI (gh). It isn't installed or signed in, GitHub can't be reached, or no pull request is open for the branch yet."
            >
              {refreshing ? "Reading the status…" : "Status unavailable"}
            </span>
          )}
          {info.changedSinceHandoff && (
            <span className="ip-session-changed" data-testid="session-changed">
              {changedLabel(info)}
            </span>
          )}
        </div>
      )}
    </div>
  );
}

export interface SessionPrStatusProps {
  /** The session's status as the server reads it now; undefined when the session isn't there. */
  load: () => Promise<PrStatusInfo | undefined>;
  /** What to show until the first read answers, and when it fails (after a handoff: {@link handedOffInfo}). */
  initial?: PrStatusInfo;
}

/**
 * One session's card for the Hand off sheet. It reads once when it mounts and once per click on
 * **Refresh**: no timer, no polling. A read that fails keeps what was there and never shows an error.
 */
export function SessionPrStatus({ load, initial }: SessionPrStatusProps) {
  const [info, setInfo] = useState<PrStatusInfo | undefined>(initial);
  const [reading, setReading] = useState(true);
  const live = useRef(true);
  const loadRef = useRef(load);
  loadRef.current = load;

  const read = useCallback(async () => {
    setReading(true);
    try {
      const next = await loadRef.current();
      if (live.current && next && next.status !== "draft") setInfo(next);
    } catch {
      // Unreadable is a state the card already has words for.
    } finally {
      if (live.current) setReading(false);
    }
  }, []);

  useEffect(() => {
    live.current = true;
    void read();
    return () => {
      live.current = false;
    };
  }, [read]);

  if (!info) return null;
  return <PrStatusCard info={info} onRefresh={() => void read()} refreshing={reading} />;
}
