/**
 * Design-system health with one-click fixes (the Design system UX docs page), the same in the System tab and on the Design
 * system page's panel: the issues `healthIssues` ranks (./systemHealthModel.ts), each with its fix. **Review** asks the
 * server for the preview (every line that changes); **Apply** writes it as one session step (one Undo).
 */
import { useState } from "react";
import { Icon } from "./Icon.js";
import { type HealthIssue, healthLabel, type SystemFix, type SystemFixPlan } from "./systemHealthModel.js";
import "./system-health.css";

export interface SystemHealthProps {
  issues: readonly HealthIssue[];
  /** The audit is being read. */
  loading?: boolean;
  error?: string | null;
  /** The server's fixes: without them the issues are listed with no button. */
  fix?: ((fix: SystemFix, dryRun?: boolean) => Promise<SystemFixPlan>) | undefined;
  /** A fix was written: read the audit (and the tokens) again. */
  onApplied?: (plan: SystemFixPlan) => void;
  /** Issues shown before "Show more". */
  limit?: number;
}

type Review = { id: string; state: "loading" } | { id: string; state: "ready"; plan: SystemFixPlan } | { id: string; state: "applying"; plan: SystemFixPlan } | { id: string; state: "error"; message: string };

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const SHOWN_LINES = 6;

export function SystemHealth({ issues, loading, error, fix, onApplied, limit = 4 }: SystemHealthProps) {
  const [all, setAll] = useState(false);
  const [review, setReview] = useState<Review | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const shown = all ? issues : issues.slice(0, limit);
  const open = async (issue: HealthIssue) => {
    if (!fix) return;
    if (review?.id === issue.id) return setReview(null);
    setDone(null);
    setReview({ id: issue.id, state: "loading" });
    try {
      const plan = await fix(issue.fix, true);
      setReview((r) => (r?.id === issue.id ? { id: issue.id, state: "ready", plan } : r));
    } catch (e) {
      setReview((r) => (r?.id === issue.id ? { id: issue.id, state: "error", message: errText(e) } : r));
    }
  };
  const apply = async (issue: HealthIssue, plan: SystemFixPlan) => {
    if (!fix) return;
    setReview({ id: issue.id, state: "applying", plan });
    try {
      const result = await fix(issue.fix);
      setReview(null);
      setDone(`${result.summary.replace(/^Design system: /, "").replace(/^./, (c) => c.toUpperCase())}. One step in History: Undo reverts it`);
      onApplied?.(result);
    } catch (e) {
      setReview({ id: issue.id, state: "error", message: errText(e) });
    }
  };
  const state = loading ? "loading" : issues.length ? "warn" : "ok";
  return (
    <section className="ip-health" data-testid="system-health-panel" aria-label="Design system health">
      <h3 className="ip-health-head">
        <span>Health</span>
        <span className="ip-health-state" data-state={state} data-testid="system-health-state">
          {loading ? "Checking…" : (
            <>
              <Icon name={issues.length ? "warn" : "ok"} />
              {healthLabel(issues)}
            </>
          )}
        </span>
      </h3>
      {error && (
        <p className="ip-health-note" role="alert">
          Couldn't check the design system: {error}
        </p>
      )}
      {done && (
        <p className="ip-health-note" role="status" data-testid="system-health-done">
          {done}
        </p>
      )}
      {!loading && !issues.length && !error && <p className="ip-health-note">Every value written by hand matches a token, and every token is used.</p>}
      {shown.length > 0 && (
        <ul className="ip-health-list" aria-label="Health issues">
          {shown.map((issue) => {
            const r = review?.id === issue.id ? review : null;
            return (
              <li key={issue.id} className="ip-health-item" data-kind={issue.kind} data-testid="system-health-issue">
                <div className="ip-health-row">
                  {issue.swatches && (
                    <span className="ip-health-swatches" aria-hidden="true">
                      {issue.swatches.map((c, i) => (
                        <span key={i} style={{ background: c }} />
                      ))}
                    </span>
                  )}
                  <span className="ip-health-title">{issue.title}</span>
                  {fix && (
                    <button type="button" className="ip-toggle ip-health-act" aria-expanded={!!r} aria-label={`${issue.action}: review`} title={`${issue.action}. Review the lines it changes first`} onClick={() => void open(issue)}>
                      {issue.kind === "snap" ? "Snap" : issue.kind === "merge" ? "Merge" : issue.kind === "remove" ? "Remove" : "Make token"}
                    </button>
                  )}
                </div>
                {r && (
                  <div className="ip-health-review" data-testid="system-health-review">
                    {r.state === "loading" && <p className="ip-health-note">Reading what it changes…</p>}
                    {r.state === "error" && (
                      <p className="ip-health-note" role="alert">
                        {r.message}
                      </p>
                    )}
                    {(r.state === "ready" || r.state === "applying") && (
                      <>
                        <p className="ip-health-note">
                          {issue.action}: {r.plan.changes.length} {r.plan.changes.length === 1 ? "line" : "lines"} in {r.plan.files.length} {r.plan.files.length === 1 ? "file" : "files"}
                          {r.plan.stale ? ` (${r.plan.stale} changed since the check, left alone)` : ""}
                        </p>
                        <ul className="ip-health-changes" aria-label="Lines it changes">
                          {r.plan.changes.slice(0, SHOWN_LINES).map((c) => (
                            <li key={`${c.file}:${c.line}:${c.after}`}>
                              <code className="ip-health-where">{c.line ? `${c.file}:${c.line}` : `${c.file} (new)`}</code>
                              {c.before && <code className="ip-health-before">{c.before}</code>}
                              {c.after !== null ? <code className="ip-health-after">{c.after}</code> : <span className="ip-health-deleted">deleted</span>}
                            </li>
                          ))}
                        </ul>
                        {r.plan.changes.length > SHOWN_LINES && <p className="ip-health-note">and {r.plan.changes.length - SHOWN_LINES} more</p>}
                        <div className="ip-health-foot">
                          <button type="button" className="ip-toggle" onClick={() => setReview(null)}>
                            Cancel
                          </button>
                          <button type="button" className="ip-submit" data-testid="system-health-apply" disabled={r.state === "applying"} onClick={() => void apply(issue, r.plan)}>
                            {r.state === "applying" ? "Applying…" : "Apply"}
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {issues.length > limit && (
        <button type="button" className="ip-health-more" onClick={() => setAll(!all)}>
          {all ? "Show fewer" : `Show ${issues.length - limit} more`}
        </button>
      )}
    </section>
  );
}
