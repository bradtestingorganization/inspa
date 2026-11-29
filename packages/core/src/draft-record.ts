/**
 * Keeping a draft's `intent.md` up to date from what happens to the draft (#29, part 2). Callers
 * say what happened, in the words they already have, and this module reads the record, changes
 * it through the updaters in `draft-intent.ts` and writes it back:
 *
 * - {@link recordDraftAsked}: a prompt made the draft, or more takes of it (`## Asked`, `by`,
 *   `references`, the new takes). The status becomes `draft` unless it is already further along.
 * - {@link recordDraftTakes}: takes were added or their summaries changed.
 * - {@link recordDraftPick}: a take was picked (`status: picked B`); the other takes are kept and
 *   marked rejected, with a reason when someone gave one.
 * - {@link recordDraftStage}: the draft moved up the ladder (promoted: `proposal`; in a hand-off:
 *   `handed-off`). A status is never moved back down.
 * - {@link recordOffSystem}: proposed tokens found in the takes (`## Off-system`).
 *
 * Each call is one synchronous read, change and write, so two calls in one process never lose
 * each other's change, and a call that changes nothing does not touch the file. People edit the
 * file by hand: everything a call does not change is written back as it was (`formatIntent`).
 * Every call throws on bad input (a bad draft name, a bad take letter); a caller that records on
 * the side of real work (+ New screen, Promote) catches and logs, and never fails the work.
 *
 * The format is in `docs/drafts.md` ("intent.md").
 */
import { execFileSync } from "node:child_process";
import {
  formatIntent,
  isIntentStatus,
  readIntent,
  withCriteria,
  withOffSystem,
  withPick,
  withPickedAt,
  withPickedStep,
  withReference,
  withStatus,
  withTake,
  withVote,
  writeIntent,
  type DraftStage,
  type IntentOffSystem,
  type IntentRecord,
  type IntentStatus,
  type IntentVote,
} from "./draft-intent.js";

/** The longest summary {@link takeSummary} makes, in characters. */
export const TAKE_SUMMARY_MAX = 48;

/**
 * A take's one-line summary from free text (a prompt, a planned direction): white space folded to
 * single spaces, a lone `#` (it would start the line's note) left out, and text past `max` cut at
 * a word with `…`. Empty in, empty out.
 */
export function takeSummary(text: string, max = TAKE_SUMMARY_MAX): string {
  const s = String(text ?? "")
    .replace(/(^|\s)#(?=\s|$)/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
  if (s.length <= max) return s;
  const cut = s.slice(0, Math.max(1, max - 1));
  const word = cut.lastIndexOf(" ");
  return `${(word >= max / 2 ? cut.slice(0, word) : cut).replace(/[\s,;:.-]+$/, "")}…`;
}

/** Who made a draft, as the format writes it: `Maya, with Claude Code`, or whichever of the two is known. */
export function draftBy(who: { person?: string; agent?: string }): string | undefined {
  const fold = (v?: string) => v?.replace(/\s+/g, " ").trim() || undefined;
  const person = fold(who.person);
  const agent = fold(who.agent);
  if (person && agent) return `${person}, with ${agent}`;
  return person ?? agent;
}

/** The person's name from git (`git config user.name` in `root`), or undefined when git has none. */
export function gitUserName(root: string): string | undefined {
  try {
    const out = execFileSync("git", ["config", "user.name"], { cwd: root, encoding: "utf8", timeout: 5000, stdio: ["ignore", "pipe", "ignore"] });
    return out.trim() || undefined;
  } catch {
    return undefined;
  }
}

/** The web addresses (`http://`, `https://`) a prompt names, in order, once each, without the punctuation that ends a sentence. */
export function promptReferences(prompt: string): string[] {
  const out: string[] = [];
  for (const m of String(prompt ?? "").matchAll(/\bhttps?:\/\/[^\s<>"'`]+/gi)) {
    let url = m[0].replace(/[.,;:!?]+$/, "");
    // A closing bracket the address did not open is the sentence's: "(see https://x.dev/a)".
    for (const [open, close] of [
      ["(", ")"],
      ["[", "]"],
    ] as const) {
      while (url.endsWith(close) && url.split(open).length < url.split(close).length) url = url.slice(0, -1);
    }
    if (!out.includes(url)) out.push(url);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------

/** A prompt that made a draft, or made more takes of it. */
export interface DraftAsked {
  /** The prompt as it was typed. It becomes `## Asked` (a later ask replaces an earlier one). */
  prompt: string;
  /** Who asked (see {@link draftBy}). Written only when the record has no `by` yet. */
  by?: string;
  /** Sketches, images and files sent with the prompt. Web addresses in the prompt are added too. */
  references?: readonly string[];
  /** The takes this prompt made. A take the record has already keeps its line. Summary: {@link takeSummary} of the prompt. */
  takes?: ReadonlyArray<{ letter: string; summary?: string }>;
}

/** `## Asked`, `by`, `references` and the new takes from a prompt; status `draft` unless the draft is further along. */
export function recordDraftAsked(root: string, name: string, asked: DraftAsked): IntentRecord {
  const prompt = String(asked.prompt ?? "").trim();
  if (!prompt) throw new Error("A draft's prompt cannot be empty");
  return update(root, name, (r) => {
    let next: IntentRecord = { ...r, asked: prompt.replace(/\r\n?/g, "\n") };
    if (!next.by && asked.by?.trim()) next = { ...next, by: asked.by.replace(/\s+/g, " ").trim() };
    for (const ref of [...(asked.references ?? []), ...promptReferences(prompt)]) if (ref.trim()) next = withReference(next, ref.replace(/[\r\n]+/g, " "));
    for (const t of asked.takes ?? []) {
      if (next.takes.some((x) => x.letter === t.letter)) continue;
      next = withTake(next, { letter: t.letter, summary: takeSummary(t.summary ?? prompt) });
    }
    return rank(next.status) < rank("draft") ? withStatus(next, "draft") : next;
  });
}

/** Add takes, or change their summaries. A take's verdict note is kept unless a new one is given. */
export function recordDraftTakes(root: string, name: string, takes: ReadonlyArray<{ letter: string; summary: string; note?: string }>): IntentRecord {
  return update(root, name, (r) => {
    let next = r;
    for (const t of takes) {
      const note = t.note ?? next.takes.find((x) => x.letter === t.letter)?.note;
      next = withTake(next, { letter: t.letter, summary: takeSummary(t.summary), ...(note ? { note: note.replace(/\s+/g, " ") } : {}) });
    }
    return next;
  });
}

/** Why a take was picked, and why others lost, by letter. */
export interface DraftPickReasons {
  why?: string;
  rejected?: Readonly<Record<string, string>>;
  /** What the pick was judged on (RN-13), set in the composer before ×3; replaces the record's criteria (#657). */
  criteria?: readonly string[];
  /** The votes cast, each with an optional reason (E15 › RN-13 "A vote"); added to `## Votes` (#657). */
  votes?: readonly IntentVote[];
  /** When the pick was made (an ISO time), written as `picked-at:` (#657). Left out, the record keeps what it had. */
  at?: string;
  /**
   * The History step the pick makes, and the design (session id) it is in, written as `picked-step:` and
   * `picked-session:` so the Decisions panel links to it (E15 › PN-10 "Each links to its step", #657).
   */
  step?: { n: number; session?: string };
}

/**
 * Record a pick: status `picked <letter>`, that take's note `picked, <why>`. Every other take is
 * kept: one given a reason gets `rejected: <reason>`, one with no note gets `rejected`, and a
 * note someone wrote by hand stays. A letter the record has no line for yet gets one.
 */
export function recordDraftPick(root: string, name: string, letter: string, reasons: DraftPickReasons = {}): IntentRecord {
  return update(root, name, (r) => {
    let next = r.takes.some((t) => t.letter === letter) ? r : withTake(r, { letter, summary: "" });
    next = withPick(next, letter, reasons.why === undefined ? undefined : reasons.why.replace(/\s+/g, " "));
    for (const t of next.takes) {
      if (t.letter === letter) continue;
      const reason = reasons.rejected?.[t.letter]?.replace(/\s+/g, " ").trim();
      if (reason) next = withTake(next, { ...t, note: `rejected: ${reason}` });
      else if (t.note === undefined) next = withTake(next, { ...t, note: "rejected" });
    }
    if (reasons.criteria?.length) next = withCriteria(next, reasons.criteria);
    // A vote for a letter the draft has no take for counts for nothing, so it is left out rather than failing the pick.
    for (const v of reasons.votes ?? []) if (next.takes.some((t) => t.letter === v.letter)) next = withVote(next, v);
    if (reasons.at) next = withPickedAt(next, reasons.at);
    if (reasons.step) next = withPickedStep(next, reasons.step.n, reasons.step.session);
    return next;
  });
}

/**
 * Move the draft up the ladder: `proposal` when it is promoted into the app, `handed-off` when a
 * hand-off carries it. A status already as far along (or further) is kept, so a hand-off is never
 * undone by a late promote. A draft with no `intent.md` gets one.
 */
export function recordDraftStage(root: string, name: string, stage: DraftStage): IntentRecord {
  if (!isIntentStatus(stage) || stage.startsWith("picked ")) throw new Error(`Not a draft stage: ${JSON.stringify(stage)}`);
  return update(root, name, (r) => (rank(r.status) < rank(stage) ? withStatus(r, stage) : r));
}

/**
 * Write proposed tokens into `## Off-system`: each one added, or its value and note replaced. With
 * `replace`, tokens not in `items` are dropped (the takes no longer use them).
 */
export function recordOffSystem(root: string, name: string, items: readonly IntentOffSystem[], opts: { replace?: boolean } = {}): IntentRecord {
  return update(root, name, (r) => {
    let next: IntentRecord = r;
    for (const o of items) next = withOffSystem(next, o);
    if (opts.replace) {
      const keep = new Set(items.map((o) => o.token.trim()));
      next = { ...next, offSystem: next.offSystem.filter((o) => keep.has(o.token)) };
    }
    return next;
  });
}

// ---------------------------------------------------------------------------------------------

/** Where a status stands on the ladder; a pick sits between draft and proposal. */
function rank(status: IntentStatus | undefined): number {
  if (status === undefined) return -1;
  if (status.startsWith("picked ")) return 1.5;
  return ["sketch", "draft", "proposal", "handed-off"].indexOf(status);
}

/** Read the draft's record (an empty one when it has none), change it, and write it when the text changed. */
function update(root: string, name: string, change: (r: IntentRecord) => IntentRecord): IntentRecord {
  const had = readIntent(root, name);
  const before: IntentRecord = had ?? { draft: name, references: [], takes: [], offSystem: [] };
  const after = change(before);
  if (had && formatIntent(after) === had.source) return had;
  return writeIntent(root, name, after);
}
