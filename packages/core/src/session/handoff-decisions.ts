/**
 * The hand-off's Decisions section (#686; master doc › Canvas screens › E15 › PN-10 Decisions: "Hand-off: the PR
 * description gets a Decisions section from the picks it contains, in the designer's words (P1-12)").
 *
 * Which picks a hand-off contains, from decision memory's index (`listDecisions`, #657):
 * - a flow-level pick (×3 over a screen) of this design whose History step is one the hand-off carries: a pick
 *   whose step was unticked is not in it. A pick recorded before picks had a step is this design's and is listed;
 * - a draft's pick only when that draft becomes a page in this hand-off: hand-offs leave unpromoted drafts out.
 *
 * The section is written for anyone: what was asked, the chosen take and why, each loser with its reasons and where it
 * is kept, the criteria and the votes, in the designer's words. It never uses a git word (master doc › Decisions ›
 * No git words), whatever "I ship code" is, because the daemon doesn't know who reads it. Designer text is made safe
 * for markdown (no mentions, tags or code spans).
 */
import type { Decision } from "@inspa/protocol";
import { clipText, safeText } from "../pr-body.js";

/** Most picks the section lists; the rest are counted. */
export const MAX_HANDOFF_DECISIONS = 20;
/** Longest piece of designer text in the section. */
const MAX_TEXT = 300;

export interface HandoffDecisionScope {
  /** The design (session id) being handed off. */
  session: string;
  /** The History steps the hand-off carries (the ticked ones). */
  steps: readonly number[];
  /** The drafts that become pages in this hand-off. */
  drafts?: readonly string[];
}

/** The picks a hand-off contains, newest first as the index has them. */
export function handoffDecisions(index: readonly Decision[], scope: HandoffDecisionScope): Decision[] {
  const steps = new Set(scope.steps);
  const drafts = new Set(scope.drafts ?? []);
  return index.filter((d) => {
    if (d.kind === "draft") return drafts.has(d.name);
    if (!d.id.startsWith(`pick:${scope.session}:`)) return false;
    if (d.links.session !== undefined && d.links.session !== scope.session) return false;
    return d.links.step === undefined || steps.has(d.links.step);
  });
}

const text = (s: string) => safeText(clipText(s.replace(/\s+/g, " ").trim(), MAX_TEXT));
const quote = (s: string) => `“${text(s)}”`;
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

function title(d: Decision): string {
  const about = d.about.component ?? d.about.screen;
  const head = d.asked?.trim() ? text(d.asked) : text(d.name);
  return about ? `${head} (${text(about)})` : head;
}

function chosen(d: Decision): string {
  const what =
    d.chosen.letter === "mix" ? `a mix: ${text(d.chosen.summary)}` : `${d.chosen.letter}${d.chosen.summary.trim() ? `, ${text(d.chosen.summary)}` : ""}`;
  return `Chose ${what}${d.chosen.why?.trim() ? `. Why: ${quote(d.chosen.why)}` : ""}`;
}

function votes(d: Decision): string | undefined {
  if (!d.votes.length) return undefined;
  const each = d.votes.map((v) => `${v.letter}${v.who ? ` (${text(v.who)})` : ""}${v.reason ? `: ${quote(v.reason)}` : ""}`);
  return `${plural(d.votes.length, "vote")}: ${each.join("; ")}`;
}

function loser(l: Decision["losers"][number]): string {
  const reasons = l.reasons.length ? `: ${l.reasons.map(quote).join("; ")}` : "";
  const kept = l.lives.kind === "explore-draft" ? "kept as an explore draft" : l.lives.kind === "thrown-away" ? "thrown away" : "kept in the draft";
  return `Not picked: ${l.letter}${l.summary.trim() ? `, ${text(l.summary)}` : ""}${reasons} (${kept})`;
}

/** The "## Decisions" section of a hand-off summary; empty when it contains no pick. */
export function decisionsSection(decisions: readonly Decision[] | undefined): string[] {
  if (!decisions?.length) return [];
  const lines = ["## Decisions", "", "The picks between options in this hand-off, and why, in the designer's words.", ""];
  for (const d of decisions.slice(0, MAX_HANDOFF_DECISIONS)) {
    lines.push(`- **${title(d)}**`);
    lines.push(`  - ${chosen(d)}`);
    if (d.criteria.length) lines.push(`  - Judged on: ${d.criteria.map(text).join(", ")}`);
    const v = votes(d);
    if (v) lines.push(`  - ${v}`);
    for (const l of d.losers) lines.push(`  - ${loser(l)}`);
    const by = d.who.person ?? d.who.by;
    if (by) lines.push(`  - Picked by ${text(by)}${d.who.agent ? `, with ${text(d.who.agent)}` : ""}`);
  }
  if (decisions.length > MAX_HANDOFF_DECISIONS)
    lines.push("", `_…and ${plural(decisions.length - MAX_HANDOFF_DECISIONS, "more pick")} (see Decisions in inspa)_`);
  lines.push("");
  return lines;
}
