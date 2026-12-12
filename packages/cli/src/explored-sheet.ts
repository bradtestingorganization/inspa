/**
 * The Send to dev sheet's "Explored" part (DX-15, #1602): the explore picks the ticked changes make real, as plain
 * data the sheet puts in words. It says what the PR body's "## Explored" section says (core's `pickSummaryForHandoff`):
 * the takes, the one picked, the criteria, the reasons and the metric. No git or host words, no links.
 */
import * as core from "@inspa/core";

/** One explore pick the hand-off makes real, for the sheet. */
export interface HandoffExplored {
  /** The pick's name (the explore set). */
  name: string;
  /** The picked take's letter. */
  picked: string;
  /** Every take's letter, in order. */
  takes: string[];
  /** Who picked it. */
  by?: string;
  criteria: string[];
  /** Why the picked take won. */
  why?: string;
  /** Each take not picked, with its reasons. */
  notPicked: Array<{ option: string; reasons: string[] }>;
  /** "B 92% on-system · 0 off-tokens (A …; C …)" when the pick kept its metrics. */
  metric?: string;
}

const line = (s: string, max = 300) => {
  const one = s.replace(/\s+/g, " ").trim();
  return one.length > max ? `${one.slice(0, max - 1)}…` : one;
};

/** The sheet's words for each trail, oldest pick first (the order `pickSummaryForHandoff` gives). */
export function exploredForSheet(trails: readonly core.ExplorePickTrail[]): HandoffExplored[] {
  return trails.map((t) => {
    const takes = [t.option, ...t.losers.map((l) => l.option)].sort();
    const metric = new Map(t.metrics.map((m) => [m.id, m]));
    const won = metric.get(t.winner);
    const others = [...t.losers]
      .sort((a, b) => a.option.localeCompare(b.option))
      .filter((l) => metric.has(l.id))
      .map((l) => `${l.option} ${core.pickMetricNote(metric.get(l.id)!)}`);
    const why = t.why ? line(t.why) : "";
    const by = t.by ? line(t.by, 80) : "";
    return {
      name: line(t.name, 80),
      picked: t.option,
      takes,
      ...(by ? { by } : {}),
      criteria: t.criteria.map((c) => line(c, 120)).filter(Boolean),
      ...(why ? { why } : {}),
      notPicked: [...t.losers]
        .sort((a, b) => a.option.localeCompare(b.option))
        .map((l) => ({ option: l.option, reasons: l.reasons.map((r) => line(r)).filter(Boolean) })),
      ...(won ? { metric: `${t.option} ${core.pickMetricNote(won)}${others.length ? ` (${others.join("; ")})` : ""}` } : {}),
    };
  });
}

/**
 * The explore picks a session's hand-off of its ticked steps would make real (`exclude` = unticked), for the sheet.
 * Mirrors the hand-off: the steps it would hold are the session minus `exclude`. Never throws: a project without
 * explore drafts, or one that can't be read, has nothing explored.
 */
export async function sessionExplored(session: core.Session, exclude: readonly number[]): Promise<HandoffExplored[]> {
  try {
    const copy = exclude.length ? await core.withoutSteps(session, [...exclude]) : session;
    const made = copy.checkpoints.slice(1, copy.cur + 1).map((cp) => cp.at);
    const summary = await core.pickSummaryForHandoff(session.root, session.id, made);
    return exploredForSheet(summary.trails);
  } catch {
    return [];
  }
}
