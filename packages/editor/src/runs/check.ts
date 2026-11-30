/**
 * RN-11 the check pass rows and RN-12 the on-system score on a run card (#610, master doc › Canvas screens › E15
 * Trust). The engine looks at every step before it lands and sends the agent back at most once (#444,
 * `@inspa/protocol` StepCheck); this turns what the step landed with into the card's rows and its score chip.
 *
 * Rows, in order: Edited → Check (findings) → Retry 1 → Check, the retry rows only when the first look failed. A card
 * with no check (the server ran none) draws no rows and no score rather than made-up ones.
 */
import type { CheckFinding, CheckResult, OnSystemScore, StepCheck } from "@inspa/protocol";

export interface CheckRow {
  /** 1, 2, 3, 4: the row's place, drawn in mono. */
  n: number;
  /** "Edited", "Check" or "Retry 1". */
  verb: string;
  /** What it saw or did. */
  text: string;
  /** The row's verdict word: a pass ("On-system 100%", "Passed") or a miss ("2 issues"). */
  result?: { text: string; ok: boolean };
  /** The row the findings went back in. */
  retry?: true;
}

/** Each finding kind as the card says it, singular and plural (E15 RN-11 › Look). */
const KIND_WORDS: Record<CheckFinding["kind"], [string, string]> = {
  "off-token": ["off-token value", "off-token values"],
  contrast: ["contrast issue", "contrast issues"],
  overflow: ["overflow", "overflows"],
  console: ["console error", "console errors"],
  "layout-shift": ["layout shift", "layout shifts"],
  critic: ["critic's note", "critic's notes"],
};

const plural = (n: number, [one, many]: [string, string]) => `${n} ${n === 1 ? one : many}`;

/** "2 off-token values, 1 contrast issue", or "Nothing found". Blocking findings are counted first. */
export function findingsLine(result: CheckResult): string {
  const counts = new Map<CheckFinding["kind"], number>();
  const ordered = [...result.findings].sort((a, b) => Number(b.blocking) - Number(a.blocking));
  for (const f of ordered) counts.set(f.kind, (counts.get(f.kind) ?? 0) + 1);
  if (!counts.size) return result.rendered ? "Nothing found in the rendered frames" : "Nothing found in the change";
  const parts = [...counts].map(([kind, n]) => plural(n, KIND_WORDS[kind]));
  if (result.more) parts.push(`${result.more} more`);
  return parts.join(", ");
}

/** "On-system 92%", or null when the step changed no values (nothing to score is not 100%). */
export function scoreText(score: OnSystemScore | undefined): string | null {
  if (!score || score.share === undefined) return null;
  return `On-system ${Math.round(score.share * 100)}%`;
}

/** The score chip's look: a miss under 100% (the kit's .v-score--miss). */
export function scoreMiss(score: OnSystemScore | undefined): boolean {
  return !!score && score.share !== undefined && score.share < 1;
}

function checkRow(n: number, result: CheckResult): CheckRow {
  const blocking = result.findings.filter((f) => f.blocking).length;
  if (!result.passed) return { n, verb: "Check", text: findingsLine(result), result: { text: plural(blocking, ["issue", "issues"]), ok: false } };
  // A pass says its score in the pass colour only at 100%; under it, "Passed", and the card's score chip shows the miss.
  const score = scoreMiss(result.score) ? null : scoreText(result.score);
  return { n, verb: "Check", text: findingsLine(result), result: { text: score ?? "Passed", ok: true } };
}

/** The check pass rows for a step (RN-11): Edited, Check, and Retry 1 then Check again when the first look failed. */
export function checkRows(check: StepCheck, file?: string): CheckRow[] {
  const rows: CheckRow[] = [{ n: 1, verb: "Edited", text: file ?? "The change" }];
  if (check.retried && check.first) {
    rows.push(checkRow(2, check.first));
    rows.push({ n: 3, verb: "Retry 1", text: "The findings went back to the agent", retry: true });
    rows.push(checkRow(4, check.result));
  } else {
    rows.push(checkRow(2, check.result));
  }
  return rows;
}

/** The card's one word on the check: "Checked", or "Needs a look" when it landed still failing. */
export function checkWord(check: StepCheck): string {
  return check.marked ? "Needs a look" : "Checked";
}

/** A score chip as History and Send to dev draw it (the kit's .v-score; `miss` adds .v-score--miss). */
export interface ScoreChip {
  text: string;
  miss: boolean;
  /** The plain word ("Checked", "Needs a look") for the chip's title when the text is a number. */
  title?: string;
}

/**
 * RN-12 on a step in History: "On-system 92%", in the miss colours under 100% or when it landed still failing. A draft
 * file (SY-3, `simple`) says "Checked" or "Needs a look", no score. A step that changed no values shows "Needs a look"
 * when marked and nothing otherwise; a step the check pass never saw shows nothing.
 */
export function stepScoreChip(check: StepCheck | undefined, simple: boolean): ScoreChip | null {
  if (!check) return null;
  if (simple) return { text: checkWord(check), miss: check.marked };
  const score = scoreText(check.result.score);
  if (!score) return check.marked ? { text: checkWord(check), miss: true } : null;
  return { text: score, miss: check.marked || scoreMiss(check.result.score), title: checkWord(check) };
}

/** The on-system counts of several steps added up, never their shares averaged (as the PR body's line, core's `onSystemLines`). */
export function sumScores(scores: readonly OnSystemScore[]): OnSystemScore {
  const sum = { tokens: 0, components: 0, raw: 0 };
  for (const s of scores) {
    sum.tokens += s.tokens;
    sum.components += s.components;
    sum.raw += s.raw;
  }
  const total = sum.tokens + sum.components + sum.raw;
  return total ? { ...sum, share: (sum.tokens + sum.components) / total } : sum;
}

/** RN-12 in Send to dev's summary: the ticked steps' score summed, how many were checked and how many need a look. */
export interface HandoffScore {
  chip: ScoreChip;
  /** "3 checked steps · 1 needs a look". */
  line: string;
}

const count = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** Nothing when no ticked step was checked. A draft file (SY-3) gets "Checked" or "Needs a look", no score. */
export function handoffScore(checks: readonly (StepCheck | undefined)[], simple: boolean): HandoffScore | null {
  const checked = checks.filter((c): c is StepCheck => !!c);
  if (!checked.length) return null;
  const marked = checked.filter((c) => c.marked).length;
  const line = [count(checked.length, "checked step"), ...(marked ? [`${marked} need${marked === 1 ? "s" : ""} a look`] : [])].join(" · ");
  const word = marked ? "Needs a look" : "Checked";
  if (simple) return { chip: { text: word, miss: marked > 0 }, line };
  const sum = sumScores(checked.map((c) => c.result.score));
  const score = scoreText(sum);
  if (!score) return { chip: { text: word, miss: marked > 0 }, line };
  return { chip: { text: score, miss: marked > 0 || scoreMiss(sum), title: word }, line };
}
