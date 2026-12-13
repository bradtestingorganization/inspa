/**
 * Flow-level options (#232, #594, #1073; master doc › Decisions › "Losing options", Screens › C06 Options, P1-2, P0-11,
 * FR-19): when a designer asks for ×3 on a whole flow and picks one option, or mixes sections of several ("header from
 * A, table from B"), the options are not thrown away. A pick keeps every other option; a mix keeps every option (A, B
 * and C), since the mix lands as its own result and no option is in the session as it was. Each is kept as an **explore draft** on `refs/inspa/explore/<session>`
 * (`explore-drafts.ts`), Rejected, with the vote's reasons and the metrics the check pass measured. They never enter
 * the working tree, the session branch or a hand-off; Make it real (`makeExploreDraftReal`) brings one back. The
 * pick's intent record, kept on the same ref, lists every take, the winner and why each loser lost.
 *
 * Running the options and merging the winner are engine's (`variants.ts`, `combineVariants`); this module only
 * keeps, behind {@link keepRejectedOptions}. It reads the option branches with git and never changes them, their
 * worktrees, the session or the working tree: cleanup stays with the caller.
 *
 * The format is written down on {@link keepRejectedOptions} (it was in `docs/drafts.md`, gone since #1088).
 */
import { execFile } from "node:child_process";
import path from "node:path";
import type { ExploreParent, OptionMetrics } from "@inspa/protocol";
import { DESIGN_DIR, DRAFTS_PATH, isDraftName } from "./design-workspace.js";
import {
  PICKED_MIX,
  withCriteria,
  withPick,
  withPickedAt,
  withPickedStep,
  withStatus,
  withTake,
  withVote,
  type IntentRecord,
  type IntentTake,
  type IntentVote,
} from "./draft-intent.js";
import { freeTakeLetters, isTakeLetter } from "./draft-takes.js";
import { createExploreDraft, exploreRef, readPickIntent, writePickIntent } from "./explore-drafts.js";
import { repointImports } from "./proposals.js";
import { SCRATCH_DIR } from "./scratch.js";

/** One option of a flow-level ×N run, as engine has it after the run. */
export interface FlowOption {
  /** The option's letter (`a` or `A`). Becomes the take's letter unless the pick's record already has that take. */
  letter: string;
  /** What the option tried: the planned direction's name (and changes), or a one-line summary. */
  direction?: string | { name: string; changes?: string[] };
  /** The commit the option branch started from; its diff to `branch` is what the option changed. */
  baseCommit: string;
  /** The option's branch (or any commit-ish naming its result). */
  branch: string;
  /** Why this option lost, when someone said so (`too busy`). Its one reason when `reasons` is not given. */
  why?: string;
  /** The vote's reasons this option lost, each one line. */
  reasons?: string[];
  /** Votes this option got. */
  votes?: number;
  /** What the check pass measured for it (E15 › RN-13). Supplied by the caller, never computed here. */
  metrics?: OptionMetrics;
}

/** One section of a mix: which option it came from (`A`) and what it is (`header`). */
export interface FlowMixPart {
  letter: string;
  section: string;
}

/** The winner: one option's letter, or a mix of sections from several. */
export type FlowPick = string | { mixed: FlowMixPart[] };

export interface KeepRejectedOptionsInput {
  /** The session the run belongs to: the losers go on its explore ref, `refs/inspa/explore/<session>`. */
  session: string;
  /** The pick's name (a lower-case draft name, `onboarding`): its intent record and the losers' `rejected.pick`. */
  name: string;
  /** What the designer asked for, as typed. Written as `## Asked`. */
  prompt: string;
  options: FlowOption[];
  picked: FlowPick;
  /** Why the winner won, when given. */
  why?: string;
  /** The criteria the pick was judged on (RN-13), kept on each loser. */
  criteria?: string[];
  /** The screen the run was on, kept as each loser's parent. */
  parent?: ExploreParent | null;
  /** Who asked (`Maya, with Claude Code`). */
  by?: string;
  /** The votes cast, by option letter, each with an optional reason (E15 › RN-13 "A vote"); written to the pick's `## Votes` (#657). */
  votes?: IntentVote[];
  /** When the pick was made (an ISO time), written as the pick's `picked-at:` (#657). */
  at?: string;
  /** The session's History step the pick made (`continueWithVariant`'s checkpoint), written as `picked-step:` (#657). */
  step?: number;
}

export interface KeptTake {
  /** The option's letter as it was given. */
  option: string;
  /** The take's letter in the pick's record (the option's letter, or the next free one on a re-run). */
  letter: string;
  /** `picked` for the winner of a single pick and for every option a mix took sections from; else `rejected`. */
  verdict: "picked" | "rejected";
  /**
   * The explore draft the option now lives at, Rejected: every take but a single pick's winner (that one is in the
   * session). None when the option changed no file to keep.
   */
  explore?: string;
  /** The explore draft's files, relative to it (`src/flow/Welcome.tsx`). Empty when nothing was kept. */
  files: string[];
}

export interface KeepRejectedOptionsResult {
  /** The explore ref the losers and the pick's record are on. */
  ref: string;
  /** One entry per option, in the order given. */
  takes: KeptTake[];
  /** The pick's intent record as written (on the ref, `_picks/<name>/intent.md`). */
  intent: IntentRecord;
}

/** Files whose relative imports are re-pointed: what TypeScript's pre-processor reads. */
const SOURCE_EXT = /\.(?:[cm]?[jt]sx?)$/;
/** What a relative specifier may leave off, probed when deciding whether it names a file of the same take. */
const PROBE_EXT = ["", ".ts", ".tsx", ".d.ts", ".js", ".jsx", ".mjs", ".cjs", ".mts", ".cts"];
/**
 * Where a loser's files are re-pointed from: an explore draft's files are written as if it lived in
 * `inspa/drafts/<id>/`, and only the folder's depth matters to a relative import, so any one draft name will do.
 */
export const AS_IF_IN = `${DRAFTS_PATH}/explore`;

/**
 * Keep the options that lost as explore drafts on the session's explore ref, and record the run in the pick's intent
 * record on the same ref. Nothing is written to the working tree or `inspa/drafts/`.
 *
 * - A single pick keeps every other option; the winner is in the session, so it is not copied. A mix keeps every
 *   option, the ones it took sections from included (C06 "Keep the mix": A, B and C stay as explore drafts marked
 *   Rejected): the mix lands as its own result, so none of them is in the session as it was. Each kept option's
 *   `rejected.won` is the mix (`header from A, table from B`).
 * - A loser is the files its option changed (`git diff --name-only base..branch`, deletions and anything under
 *   `inspa/` or `.inspa/` left out), read from the branch (`git show`), kept at their repo-relative paths in one
 *   explore draft (`<name>-<letter>`, fidelity `real`), with a `rejected` block: the pick, the winner, the vote's
 *   reasons, its votes, the criteria and the metrics given. Relative imports are re-pointed as if the draft lived in
 *   `inspa/drafts/<id>/`, except imports of files the same option holds.
 * - The pick's intent: `## Asked` is the prompt; one `## Takes` line per option, its direction and
 *   `rejected: <reasons> · explore/<id>` or `picked` (a mix: `picked: header from A, table from B · explore/<id>` on
 *   each option it took from, so the record links every take); `status: picked <letter>` or `picked mix`; the why
 *   after the pick (a mix: after the sections, before the link). It is kept at `_picks/<name>/intent.md` on the ref
 *   (`readPickIntent`).
 * - Running it again for the same pick adds takes and never drops earlier ones: an option whose letter the record
 *   already has gets the next free letter.
 *
 * Every git read happens before anything is written, so a bad branch writes nothing.
 */
export async function keepRejectedOptions(root: string, input: KeepRejectedOptionsInput): Promise<KeepRejectedOptionsResult> {
  const { session, name, prompt, options, picked, why } = input;
  const ref = exploreRef(session);
  if (!isDraftName(name)) throw new Error(`Not a draft name: ${JSON.stringify(name)} (use lower-case letters, digits and hyphens)`);
  if (typeof prompt !== "string" || !prompt.trim()) throw new Error("The prompt the options were made for is required");
  if (!Array.isArray(options) || options.length === 0) throw new Error("No options to keep");
  if (why !== undefined) oneLine(why, "Why the winner won");
  for (const c of input.criteria ?? []) oneLine(c, "A criterion");
  if (input.step !== undefined && (!Number.isInteger(input.step) || input.step < 0)) throw new Error(`Not a step number: ${JSON.stringify(input.step)}`);

  const given = options.map((o) => normLetter(o.letter));
  if (new Set(given).size !== given.length) throw new Error(`Two options share a letter: ${given.join(", ")}`);
  for (const o of options) {
    if (o.why !== undefined) oneLine(o.why, "Why an option lost");
    for (const r of o.reasons ?? []) oneLine(r, "A reason an option lost");
  }
  const known = new Set(given);
  const mix = typeof picked === "string" ? undefined : picked.mixed;
  if (mix) {
    if (!Array.isArray(mix) || mix.length === 0) throw new Error("A mix needs at least one section");
    for (const part of mix) {
      if (!known.has(normLetter(part.letter)))
        throw new Error(`The mix takes ${JSON.stringify(part.section)} from option ${JSON.stringify(part.letter)}, which is not one of the options`);
      oneLine(part.section, "A mixed section");
      if (!part.section.trim()) throw new Error("A mixed section needs a name");
    }
  } else if (!known.has(normLetter(picked as string))) {
    throw new Error(`The picked option ${JSON.stringify(picked)} is not one of the options`);
  }
  const used = new Set(mix ? mix.map((p) => normLetter(p.letter)) : [normLetter(picked as string)]);

  const top = path.resolve(root);
  const before = await readPickIntent(top, session, name);

  // Letters: an option keeps its own unless the pick's record has that take; then it gets the first free letter.
  const taken = new Set((before?.takes ?? []).map((t) => t.letter));
  const letterOf = new Map<string, string>();
  for (const l of given) {
    const letter = !taken.has(l) ? l : freeTakeLetters(taken, 1)[0]!;
    taken.add(letter);
    letterOf.set(l, letter);
  }
  const mixNote = mix ? mix.map((p) => `${p.section.trim()} from ${letterOf.get(normLetter(p.letter))}`).join(", ") : undefined;
  const won = mixNote ?? letterOf.get(normLetter(picked as string))!;

  // Read every kept option's files first: all of them for a mix, all but the winner for a single pick.
  const reads: Array<{ option: FlowOption; letter: string; files: Array<{ rel: string; data: Buffer }> }> = [];
  for (const option of options) {
    const l = normLetter(option.letter);
    if (!mix && used.has(l)) continue;
    reads.push({ option, letter: letterOf.get(l)!, files: await changedFiles(top, option) });
  }

  // Keep each loser as an explore draft.
  const kept = new Map<string, { id: string; files: string[] }>();
  for (const { option, letter, files } of reads) {
    if (files.length === 0) continue;
    const set = new Set(files.map((f) => f.rel));
    const body: Record<string, Buffer> = {};
    for (const { rel, data } of files) {
      body[rel] = SOURCE_EXT.test(rel)
        ? Buffer.from(
            repointImports(data.toString("utf8"), rel, `${AS_IF_IN}/${rel}`, (spec) => sameTake(rel, spec, set)),
            "utf8",
          )
        : data;
    }
    const reasons = (option.reasons ?? (option.why?.trim() ? [option.why] : [])).map((r) => r.trim()).filter(Boolean);
    const record = await createExploreDraft(top, session, {
      name: `${name}-${letter.toLowerCase()}`,
      parent: input.parent ?? null,
      intent: { asked: prompt.trim(), ...(input.by?.trim() ? { by: input.by } : {}) },
      fidelity: "real",
      files: body,
      rejected: {
        pick: name,
        option: letter,
        won,
        reasons,
        ...(option.votes !== undefined ? { votes: option.votes } : {}),
        ...(input.criteria?.length ? { criteria: input.criteria.map((c) => c.trim()) } : {}),
        ...(option.metrics ? { metrics: option.metrics } : {}),
      },
    });
    kept.set(normLetter(option.letter), { id: record.id, files: record.files });
  }

  // The pick's intent record.
  let record: IntentRecord = before ?? { draft: name, references: [], takes: [], offSystem: [] };
  record = { ...record, asked: prompt.trim() };
  if (input.by?.trim() && !record.by) record = { ...record, by: input.by.replace(/\s+/g, " ").trim() };
  const takes: KeptTake[] = [];
  for (const option of options) {
    const l = normLetter(option.letter);
    const letter = letterOf.get(l)!;
    const summary = summaryOf(option, letter);
    let note: string | undefined;
    const where = kept.get(l) ? ` · explore/${kept.get(l)!.id}` : " · no changes to keep";
    if (used.has(l)) note = mix ? `picked: ${mixNote}${why?.trim() ? `, ${why.trim()}` : ""}${where}` : undefined;
    else {
      const reasons = (option.reasons ?? (option.why ? [option.why] : [])).map((r) => r.trim()).filter(Boolean);
      note = `rejected${reasons.length ? `: ${reasons.join("; ")}` : ""}${where}`;
    }
    record = withTake(record, note ? { letter, summary, note } : { letter, summary });
    const k = kept.get(l);
    takes.push({ option: option.letter, letter, verdict: used.has(l) ? "picked" : "rejected", ...(k ? { explore: k.id } : {}), files: k?.files ?? [] });
  }
  if (mix) {
    // An earlier run's pick is no longer the pick: its note goes, as withPick does for one letter.
    const now = new Set([...used].map((l) => letterOf.get(l)!));
    record = withStatus({ ...record, takes: record.takes.map((t) => (!now.has(t.letter) && isPickNote(t) ? bare(t) : t)) }, PICKED_MIX);
  } else {
    record = withPick(record, letterOf.get(normLetter(picked as string))!, why);
  }
  // Decision memory (#657): what it was judged on, who voted for what and why, and when.
  if (input.criteria?.length) record = withCriteria(record, input.criteria);
  for (const v of input.votes ?? []) {
    const letter = letterOf.get(normLetter(v.letter));
    if (letter) record = withVote(record, { ...v, letter });
  }
  if (input.at) record = withPickedAt(record, input.at);
  if (input.step !== undefined) record = withPickedStep(record, input.step);
  const intent = await writePickIntent(top, session, name, record);
  return { ref, takes, intent };
}

/**
 * An option's files as an explore draft keeps them (#1309): what it changed (`git diff base..branch`, deletions and
 * `inspa/`, `.inspa/` left out), read from the branch, at their repo-relative paths, relative imports re-pointed as
 * if the draft lived in `inspa/drafts/<id>/` except imports of files the same option holds. Reads git only.
 */
export async function optionDraftFiles(root: string, option: Pick<FlowOption, "baseCommit" | "branch">): Promise<Record<string, Buffer>> {
  const files = await changedFiles(path.resolve(root), option as FlowOption);
  const set = new Set(files.map((f) => f.rel));
  const body: Record<string, Buffer> = {};
  for (const { rel, data } of files) {
    body[rel] = SOURCE_EXT.test(rel)
      ? Buffer.from(
          repointImports(data.toString("utf8"), rel, `${AS_IF_IN}/${rel}`, (spec) => sameTake(rel, spec, set)),
          "utf8",
        )
      : data;
  }
  return body;
}

/** The files an option changed, relative to `root`, with their content on the option's branch. */
async function changedFiles(root: string, option: FlowOption): Promise<Array<{ rel: string; data: Buffer }>> {
  const base = await commitOf(root, option.baseCommit, "base commit");
  const head = await commitOf(root, option.branch, "branch");
  // --relative: paths relative to root (which may sit below the repository's top); -z: no quoting.
  const list = (await git(root, ["diff", "--name-only", "--no-renames", "--diff-filter=d", "--relative", "-z", base, head, "--"])).toString("utf8");
  const out: Array<{ rel: string; data: Buffer }> = [];
  for (const rel of list.split("\0").filter(Boolean).sort()) {
    const first = rel.split("/")[0];
    if (first === DESIGN_DIR || first === SCRATCH_DIR) continue;
    out.push({ rel, data: await git(root, ["show", `${head}:./${rel}`]) });
  }
  return out;
}

async function commitOf(root: string, ref: string, what: string): Promise<string> {
  if (typeof ref !== "string" || !ref || ref.startsWith("-")) throw new Error(`Not a ${what}: ${JSON.stringify(ref)}`);
  try {
    return (await git(root, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`])).toString("utf8").trim();
  } catch {
    throw new Error(`No such ${what}: ${JSON.stringify(ref)}`);
  }
}

function git(cwd: string, args: string[]): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    execFile("git", args, { cwd, encoding: "buffer", maxBuffer: 64 * 1024 * 1024, windowsHide: true }, (err, stdout, stderr) => {
      if (err) reject(new Error(`git ${args[0]} failed: ${stderr.toString("utf8").trim() || err.message}`));
      else resolve(stdout);
    });
  });
}

/** True when a relative import in `fromRel` names another file of the same take, so it should keep pointing there. */
export function sameTake(fromRel: string, spec: string, files: Set<string>): boolean {
  const target = path.posix.normalize(path.posix.join(path.posix.dirname(fromRel), spec));
  const stems = [target];
  // `./Header.js` written for TypeScript's ESM resolution names `Header.ts(x)`.
  const js = /\.([cm]?)js(x?)$/.exec(target);
  if (js) stems.push(target.slice(0, -js[0].length));
  for (const stem of stems) {
    for (const ext of PROBE_EXT) {
      if (files.has(`${stem}${ext}`)) return true;
      if (files.has(`${stem}/index${ext}`)) return true;
    }
  }
  return false;
}

function summaryOf(option: FlowOption, letter: string): string {
  const d = option.direction;
  const text = typeof d === "string" ? d : d?.name ? [d.name, ...(d.changes ?? [])].join(", ") : "";
  const line = text.replace(/\s+/g, " ").trim();
  return line || `option ${letter}`;
}

function normLetter(l: unknown): string {
  const up = typeof l === "string" ? l.trim().toUpperCase() : "";
  if (!isTakeLetter(up)) throw new Error(`Not an option letter: ${JSON.stringify(l)} (use one letter, a to z)`);
  return up;
}

function isPickNote(t: IntentTake): boolean {
  return t.note !== undefined && /^picked\b/i.test(t.note);
}

function bare(t: IntentTake): IntentTake {
  return { letter: t.letter, summary: t.summary };
}

function oneLine(v: string, what: string): void {
  if (typeof v !== "string" || /[\r\n]/.test(v)) throw new Error(`${what} must be one line`);
}
