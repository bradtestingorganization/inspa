/**
 * Flow-level options (#232, the drafts half of the master doc's P1-2): when a designer asks for ×3
 * on a whole flow and picks one option, or mixes sections of several ("header from A, table from
 * B"), the options that lost are not thrown away. Each is kept as a draft take in
 * `inspa/drafts/<name>/<letter>/`, holding the files that option changed at their repo-relative
 * paths, and the draft's `intent.md` says what was asked, what each take did, which won and why.
 *
 * Running the options and merging the winner are engine's (`variants.ts`, `combineVariants`); this
 * module only keeps, behind {@link keepRejectedOptions}. It reads the option branches with git and
 * never changes them, their worktrees, or the session: cleanup stays with the caller.
 *
 * The format is in `docs/drafts.md` ("Flow-level options").
 */
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { DESIGN_DIR, DRAFTS_PATH, draftDir, ensureDesignWorkspace, isDraftName } from "./design-workspace.js";
import { PICKED_MIX, readIntent, withPick, withStatus, withTake, writeIntent, type IntentRecord, type IntentTake } from "./draft-intent.js";
import { repointImports } from "./proposals.js";
import { SCRATCH_DIR } from "./scratch.js";

/** One option of a flow-level ×N run, as engine has it after the run. */
export interface FlowOption {
  /** The option's letter (`a` or `A`). Becomes the take's letter unless the draft already has that take. */
  letter: string;
  /** What the option tried: the planned direction's name (and changes), or a one-line summary. */
  direction?: string | { name: string; changes?: string[] };
  /** The commit the option branch started from; its diff to `branch` is what the option changed. */
  baseCommit: string;
  /** The option's branch (or any commit-ish naming its result). */
  branch: string;
  /** Why this option lost, when someone said so (`too busy`). Written into its take's note. */
  why?: string;
}

/** One section of a mix: which option it came from (`A`) and what it is (`header`). */
export interface FlowMixPart {
  letter: string;
  section: string;
}

/** The winner: one option's letter, or a mix of sections from several. */
export type FlowPick = string | { mixed: FlowMixPart[] };

export interface KeepRejectedOptionsInput {
  /** The draft to keep the takes in: `inspa/drafts/<name>/`. A draft name (lower-case slug). */
  name: string;
  /** What the designer asked for, as typed. Written as `## Asked`. */
  prompt: string;
  options: FlowOption[];
  picked: FlowPick;
  /** Why the winner won, when given. */
  why?: string;
}

export interface KeptTake {
  /** The option's letter as it was given. */
  option: string;
  /** The take's letter in the draft (the option's letter, or the next free one on a re-run). */
  letter: string;
  verdict: "picked" | "rejected";
  /** For a rejected take: the files written, root-relative with `/` (`inspa/drafts/<name>/A/src/...`). Empty for a picked one. */
  files: string[];
}

export interface KeepRejectedOptionsResult {
  /** The draft folder, root-relative (`inspa/drafts/<name>`). */
  dir: string;
  /** One entry per option, in the order given. */
  takes: KeptTake[];
  /** The intent record as written. */
  intent: IntentRecord;
}

const TAKE_LETTER = /^[A-Z]$/;
const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
/** Files whose relative imports are re-pointed: what TypeScript's pre-processor reads. */
const SOURCE_EXT = /\.(?:[cm]?[jt]sx?)$/;
/** What a relative specifier may leave off, probed when deciding whether it names a file of the same take. */
const PROBE_EXT = ["", ".ts", ".tsx", ".d.ts", ".js", ".jsx", ".mjs", ".cjs", ".mts", ".cts"];

/**
 * Keep the options that lost as takes of the draft `name`, and record the run in its `intent.md`.
 *
 * - A single pick keeps every other option. A mix keeps each option none of whose sections were used.
 * - A kept take is the files its option changed (`git diff --name-only base..branch`, deletions and
 *   anything under `inspa/` or `.inspa/` left out), read from the branch (`git show`) and written
 *   under `inspa/drafts/<name>/<letter>/` at their repo-relative paths. Relative imports are
 *   re-pointed so they still resolve from the new folder, except imports of files the same take
 *   holds, which keep pointing at the take's own copy.
 * - `intent.md`: `## Asked` is the prompt; one `## Takes` line per option, its direction and
 *   `rejected` or `picked` (a mix: `picked: header from A, table from B`); `status: picked <letter>`
 *   or `picked mix`; the why after the pick.
 * - Running it again for the same draft adds takes and never drops earlier ones: an option whose
 *   letter the draft already has gets the next free letter.
 *
 * Every git read happens before anything is written, so a bad branch writes nothing.
 */
export async function keepRejectedOptions(root: string, input: KeepRejectedOptionsInput): Promise<KeepRejectedOptionsResult> {
  const { name, prompt, options, picked, why } = input;
  if (!isDraftName(name)) throw new Error(`Not a draft name: ${JSON.stringify(name)} (use lower-case letters, digits and hyphens)`);
  if (typeof prompt !== "string" || !prompt.trim()) throw new Error("The prompt the options were made for is required");
  if (!Array.isArray(options) || options.length === 0) throw new Error("No options to keep");
  if (why !== undefined) oneLine(why, "Why the winner won");

  const given = options.map((o) => normLetter(o.letter));
  if (new Set(given).size !== given.length) throw new Error(`Two options share a letter: ${given.join(", ")}`);
  for (const o of options) if (o.why !== undefined) oneLine(o.why, "Why an option lost");
  const known = new Set(given);
  const mix = typeof picked === "string" ? undefined : picked.mixed;
  if (mix) {
    if (!Array.isArray(mix) || mix.length === 0) throw new Error("A mix needs at least one section");
    for (const part of mix) {
      if (!known.has(normLetter(part.letter))) throw new Error(`The mix takes ${JSON.stringify(part.section)} from option ${JSON.stringify(part.letter)}, which is not one of the options`);
      oneLine(part.section, "A mixed section");
      if (!part.section.trim()) throw new Error("A mixed section needs a name");
    }
  } else if (!known.has(normLetter(picked as string))) {
    throw new Error(`The picked option ${JSON.stringify(picked)} is not one of the options`);
  }
  const used = new Set(mix ? mix.map((p) => normLetter(p.letter)) : [normLetter(picked as string)]);

  const top = path.resolve(root);
  const before = readIntent(top, name);
  const draft = draftDir(top, name);

  // Letters: an option keeps its own unless the draft has that take (in intent.md or on disk).
  const taken = new Set<string>(before?.takes.map((t) => t.letter) ?? []);
  if (existsSync(draft)) for (const e of readdirSync(draft)) if (TAKE_LETTER.test(e)) taken.add(e);
  const letterOf = new Map<string, string>();
  for (const l of given) {
    const letter = !taken.has(l) ? l : [...LETTERS].find((c) => !taken.has(c));
    if (!letter) throw new Error(`Draft ${JSON.stringify(name)} has no free take letter left`);
    taken.add(letter);
    letterOf.set(l, letter);
  }

  // Read every rejected option's files first.
  const reads: Array<{ option: FlowOption; letter: string; files: Array<{ rel: string; data: Buffer }> }> = [];
  for (const option of options) {
    const l = normLetter(option.letter);
    if (used.has(l)) continue;
    reads.push({ option, letter: letterOf.get(l)!, files: await changedFiles(top, option) });
  }

  // Write the takes.
  ensureDesignWorkspace(top);
  const takes: KeptTake[] = [];
  const written = new Map<string, string[]>();
  for (const { option, letter, files } of reads) {
    const takeRel = `${DRAFTS_PATH}/${name}/${letter}`;
    const set = new Set(files.map((f) => f.rel));
    const out: string[] = [];
    for (const { rel, data } of files) {
      const to = `${takeRel}/${rel}`;
      const body = SOURCE_EXT.test(rel) ? Buffer.from(repointImports(data.toString("utf8"), rel, to, (spec) => sameTake(rel, spec, set)), "utf8") : data;
      const abs = path.join(top, ...to.split("/"));
      mkdirSync(path.dirname(abs), { recursive: true });
      writeFileSync(abs, body);
      out.push(to);
    }
    written.set(normLetter(option.letter), out);
  }

  // The intent record.
  let record: IntentRecord = before ?? { draft: name, references: [], takes: [], offSystem: [] };
  record = { ...record, asked: prompt.trim() };
  const mixNote = mix ? mix.map((p) => `${p.section.trim()} from ${letterOf.get(normLetter(p.letter))}`).join(", ") : undefined;
  for (const option of options) {
    const l = normLetter(option.letter);
    const letter = letterOf.get(l)!;
    const summary = summaryOf(option, letter);
    const lost = option.why?.trim();
    const note = used.has(l) ? (mix ? `picked: ${mixNote}${why?.trim() ? `, ${why.trim()}` : ""}` : undefined) : lost ? `rejected: ${lost}` : "rejected";
    record = withTake(record, note ? { letter, summary, note } : { letter, summary });
    takes.push({ option: option.letter, letter, verdict: used.has(l) ? "picked" : "rejected", files: written.get(l) ?? [] });
  }
  if (mix) {
    // An earlier run's pick is no longer the pick: its note goes, as withPick does for one letter.
    const now = new Set([...used].map((l) => letterOf.get(l)!));
    record = withStatus({ ...record, takes: record.takes.map((t) => (!now.has(t.letter) && isPickNote(t) ? bare(t) : t)) }, PICKED_MIX);
  } else {
    record = withPick(record, letterOf.get(normLetter(picked as string))!, why);
  }
  const intent = writeIntent(top, name, record);
  return { dir: `${DRAFTS_PATH}/${name}`, takes, intent };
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
function sameTake(fromRel: string, spec: string, files: Set<string>): boolean {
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
  if (!TAKE_LETTER.test(up)) throw new Error(`Not an option letter: ${JSON.stringify(l)} (use one letter, a to z)`);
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
