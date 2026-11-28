/**
 * How long a change took and where the time went (#1372), for the rows of the Changes tab.
 *
 *  - `ChangeTotal`: the total on the row itself, e.g. `18.4 s`.
 *  - `ChangeTiming`: in the row's details, the breakdown as a small bar with its four parts
 *    labelled (Start, Reading, Writing, Reload), and how the edit ran (mode, model).
 *  - `SessionTiming`: above the list, the session's changes grouped by how they ran (direct,
 *    scoped, open), each group with its count, its time and the same bar.
 *
 * The numbers come from the step's `timing` (core's `EditTiming`, recorded by the server); the
 * arithmetic is core's (`@inspa/core/timing`), so the table of `inspa doctor --timings` and
 * these rows always agree. A step without a timing (made before timings existed, an outside
 * edit) renders nothing.
 *
 * `StepTiming` (#1494) hands a step's timing to what is drawn inside its row, so the prompt's
 * entry there can say the path and the time itself (Thread.tsx).
 */
import { createContext, type ReactNode } from "react";
import {
  formatSeconds,
  groupMs,
  modeLabel,
  parallelSavedMs,
  sumTimings,
  timingParts,
  timingTotalMs,
  type EditMode,
  type EditTiming,
  type TimingPart,
} from "@inspa/core/timing";
import type { SessionStep } from "./api.js";
import "./multi.css";

/** What each part covers, for its tooltip. */
const PART_HELP: Record<TimingPart["key"], string> = {
  start: "From sending the change to the agent's first tool call",
  reading: "From the first tool call to the first file write",
  writing: "From the first write to the agent finishing",
  reload: "From the agent finishing to the change recorded and on screen",
};

const MODE_NAME: Record<EditMode, string> = { direct: "Direct", scoped: "Scoped", open: "Open" };
export const MODE_HELP: Record<EditMode, string> = {
  direct: "Inspa wrote the change itself, without the agent",
  scoped: "The agent was limited to the element's own files",
  open: "The agent could search the whole project",
};

/** What `warm` on an edit means. No claim about speed: none has been measured (#1701). */
export const WARM_HELP = "Ran in the agent session that is kept ready between edits";

/** The timing of the step whose row is being drawn (#1494); undefined outside a row, or for a step that was not timed. */
export const StepTimingContext = createContext<EditTiming | undefined>(undefined);

/** Gives a step's timing to the detail drawn in its row. */
export function StepTiming({ timing, children }: { timing: EditTiming | undefined; children: ReactNode }) {
  return <StepTimingContext.Provider value={timing}>{children}</StepTimingContext.Provider>;
}

/** How many elements a step's edit ran on (multi-select, #257; select matching, #445). */
export function elementCount(step: Pick<SessionStep, "src" | "also" | "count">): number {
  const listed = (step.src ? 1 : 0) + (step.also?.length ?? 0);
  return Math.max(listed, step.count ?? 0);
}

/** The total on a change's row: `18.4 s`. Nothing for a step that was not timed. */
export function ChangeTotal({ step }: { step: Pick<SessionStep, "n" | "timing"> }) {
  if (!step.timing) return null;
  return (
    <span className="ip-timing-total" data-testid={`history-total-${step.n}`} title="How long this change took, from sending it to seeing it">
      {formatSeconds(timingTotalMs(step.timing))}
    </span>
  );
}

/** The bar: one segment per part, as wide as its share of the total. Parts of 0 take no room. */
function TimingBar({ parts, totalMs, label }: { parts: readonly TimingPart[]; totalMs: number; label: string }) {
  return (
    <span className="ip-timing-bar" role="img" aria-label={label}>
      {parts
        .filter((p) => p.ms > 0)
        .map((p) => (
          <span key={p.key} className="ip-timing-seg" data-part={p.key} style={{ flexGrow: totalMs > 0 ? p.ms / totalMs : 0 }} />
        ))}
    </span>
  );
}

function TimingLegend({ parts, note }: { parts: readonly TimingPart[]; note?: (p: TimingPart) => string | undefined }) {
  return (
    <ul className="ip-timing-legend">
      {parts.map((p) => (
        <li key={p.key} data-part={p.key} title={PART_HELP[p.key]}>
          <span className="ip-timing-key" data-part={p.key} aria-hidden="true" />
          <span>{p.label}</span>
          <span className="ip-timing-value">
            {formatSeconds(p.ms)}
            {note?.(p)}
          </span>
        </li>
      ))}
    </ul>
  );
}

const spoken = (parts: readonly TimingPart[]) => parts.map((p) => `${p.label} ${formatSeconds(p.ms)}`).join(", ");

/** The breakdown of one change, for its details. Nothing for a step that was not timed. */
export function ChangeTiming({ step }: { step: Pick<SessionStep, "n" | "timing" | "src" | "also" | "count"> }) {
  const t = step.timing;
  if (!t) return null;
  const parts = timingParts(t);
  const total = timingTotalMs(t);
  const calls = t.groups ?? [];
  const elements = Math.max(elementCount(step), calls.reduce((n, g) => n + g.elements, 0));
  const saved = parallelSavedMs(calls);
  return (
    <div className="ip-timing" data-testid={`history-timing-${step.n}`} data-mode={t.mode}>
      <div className="ip-timing-head">
        <strong>{formatSeconds(total)}</strong>
        <span title={MODE_HELP[t.mode]}>{modeLabel({ mode: t.mode, ...(t.widened ? { widened: true } : {}) })}</span>
        {t.warm && (
          <span data-testid={`history-timing-warm-${step.n}`} title={WARM_HELP}>
            warm
          </span>
        )}
        {t.model && t.mode !== "direct" && <span>{t.model}</span>}
        {/* Multi-select: elements in one file are changed in one run; several files get one run each, at the same time (#1367). */}
        {calls.length > 1 ? (
          <span data-testid={`history-timing-group-${step.n}`} title="One agent run per file, all at the same time">
            {calls.length} runs at the same time for {elements} elements
            {saved >= 100 ? `, ${formatSeconds(saved)} saved` : ""}
          </span>
        ) : (
          elements > 1 && <span data-testid={`history-timing-group-${step.n}`}>One run for {elements} elements</span>
        )}
      </div>
      {calls.length > 1 && (
        <ul className="ip-timing-calls" data-testid={`history-timing-calls-${step.n}`} aria-label="Time per file">
          {calls.map((g) => (
            <li key={g.file} title={g.file} data-ok={g.ok}>
              <span>{g.file.split("/").pop()}</span>
              <span className="ip-timing-value">
                {formatSeconds(groupMs(g))}
                {g.ok ? "" : " (failed)"}
              </span>
            </li>
          ))}
        </ul>
      )}
      <TimingBar parts={parts} totalMs={total} label={`Where the time went: ${spoken(parts)}`} />
      <TimingLegend parts={parts} note={(p) => (p.key === "reload" && t.reloadMs === undefined ? " (no reload seen)" : undefined)} />
    </div>
  );
}

/** One group of the session summary: the changes that ran in one mode. */
export interface TimingGroup {
  mode: EditMode;
  count: number;
  totalMs: number;
  parts: TimingPart[];
}

/** The session's timed changes up to the current step, grouped by how they ran (direct, scoped, open), in that order. */
export function sessionTimingGroups(steps: readonly Pick<SessionStep, "n" | "timing">[], cur: number): TimingGroup[] {
  const by = new Map<EditMode, EditTiming[]>();
  for (const s of steps) {
    if (s.n < 1 || s.n > cur || !s.timing) continue;
    by.set(s.timing.mode, [...(by.get(s.timing.mode) ?? []), s.timing]);
  }
  return (["direct", "scoped", "open"] as const).flatMap((mode) => {
    const list = by.get(mode);
    if (!list?.length) return [];
    const sum = sumTimings(list);
    return [{ mode, count: sum.count, totalMs: sum.totalMs, parts: sum.parts }];
  });
}

/**
 * The session's time, per group: how many changes ran direct, scoped and open, how long each
 * group took in all, and where that time went. Shown once two changes are timed.
 */
export function SessionTiming({ steps, cur }: { steps: readonly Pick<SessionStep, "n" | "timing">[]; cur: number }) {
  const groups = sessionTimingGroups(steps, cur);
  const count = groups.reduce((n, g) => n + g.count, 0);
  if (count < 2) return null;
  const totalMs = groups.reduce((n, g) => n + g.totalMs, 0);
  return (
    <details className="ip-timing-session" data-testid="history-session-timing">
      <summary>
        <span>
          {count} timed changes · {formatSeconds(totalMs)}
        </span>
      </summary>
      <ul className="ip-timing-groups">
        {groups.map((g) => (
          <li key={g.mode} data-testid={`history-timing-mode-${g.mode}`} title={MODE_HELP[g.mode]}>
            <div className="ip-timing-head">
              <strong>{MODE_NAME[g.mode]}</strong>
              <span>
                {g.count} {g.count === 1 ? "change" : "changes"}
              </span>
              <span>{formatSeconds(g.totalMs)}</span>
            </div>
            <TimingBar parts={g.parts} totalMs={g.totalMs} label={`${MODE_NAME[g.mode]} changes: ${spoken(g.parts)}`} />
            <TimingLegend parts={g.parts} />
          </li>
        ))}
      </ul>
    </details>
  );
}
