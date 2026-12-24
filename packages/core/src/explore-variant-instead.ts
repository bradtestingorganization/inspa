/**
 * DX-9 (#1597): "Pick it instead" on an option that lost a composer ×3 pick ("Continue with this option") and was
 * brought back. Unlike an explore pick, that pick's winner is not an explore draft: its code is in the working files,
 * as the session's `variant` step. So picking B instead of A is a code swap: A's change (the variant step) comes out
 * of the files and B's files go in, as ONE new History step, and the explore ref follows that step (A is kept as a
 * Rejected explore draft so you can change your mind again, B's draft goes, the other losers now lost to B, and the
 * pick's intent record says B was picked instead). One ⌘Z puts A's code and the explore ref back.
 *
 * Plumbing only, on a temporary index: the working tree is changed by `applyStep`, never here.
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { formatIntent, parseIntent, withPick, withPickedAt, withPickedStep } from "./draft-intent.js";
import { AS_IF_IN, optionDraftFiles, sameTake } from "./draft-options.js";
import {
  EXPLORE_PICKS_DIR,
  EXPLORE_RECORD_FILE,
  EXPLORE_STEPS_DIR,
  ExploreDraftError,
  exploreRef,
  listExploreDrafts,
  readExploreDraft,
  readPickIntent,
  type ExploreStepNote,
} from "./explore-drafts.js";
import { repointImports } from "./proposals.js";
import { liveSteps, type Session } from "./session/session.js";
import type { ExploreDraftRecord } from "@inspa/protocol";

const SOURCE_EXT = /\.(?:[cm]?[jt]sx?)$/;

/** What a variant pick-instead would change, worked out before its History step is made. */
export interface VariantInsteadPlan {
  /** The pick it changes (`plans`). */
  name: string;
  /** The take picked now (`B`). */
  option: string;
  /** The take that was picked until now (`A`). */
  instead: string;
  /** The `variant` step that landed `instead`'s code. */
  variantStep: number;
  /** The working-tree change: a `git diff --binary` from the current step to the swapped files, for `applyStep`. */
  patch: Buffer;
  /** Each file of the explore ref to write (text) or remove (null), by its path on the ref. */
  files: Record<string, string | null>;
}

interface Ran {
  code: number;
  out: Buffer;
  err: string;
}

function run(cwd: string, args: string[], opts: { env?: NodeJS.ProcessEnv; input?: Buffer | string } = {}): Promise<Ran> {
  return new Promise((resolve, reject) => {
    const p = spawn("git", args, { cwd, env: opts.env ?? process.env, windowsHide: true });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    p.stdout.on("data", (b: Buffer) => out.push(b));
    p.stderr.on("data", (b: Buffer) => err.push(b));
    p.on("error", reject);
    p.on("close", (code) => resolve({ code: code ?? 1, out: Buffer.concat(out), err: Buffer.concat(err).toString("utf8") }));
    // A command that never reads its input may close it first: that's not an error.
    p.stdin.on("error", () => {});
    p.stdin.end(opts.input ?? "");
  });
}

async function git(cwd: string, args: string[], opts: { env?: NodeJS.ProcessEnv; input?: Buffer | string } = {}): Promise<Buffer> {
  const r = await run(cwd, args, opts);
  if (r.code !== 0) throw new Error(`git ${args[0]} failed: ${r.err.trim()}`);
  return r.out;
}

const text = async (cwd: string, args: string[], opts?: { env?: NodeJS.ProcessEnv; input?: Buffer | string }) =>
  (await git(cwd, args, opts)).toString("utf8").trim();

async function withTempIndex<T>(fn: (env: NodeJS.ProcessEnv) => Promise<T>): Promise<T> {
  const tmp = await mkdtemp(path.join(os.tmpdir(), "inspa-variant-instead-"));
  try {
    return await fn({ ...process.env, GIT_INDEX_FILE: path.join(tmp, "index") });
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}

const jsonText = (v: unknown) => `${JSON.stringify(v, null, 2)}\n`;
const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();

/** `plans-b` → `{ name: "plans", letter: "B" }`. */
function takeOf(id: string): { name: string; letter: string } | undefined {
  const m = /^(.+)-([a-z])$/.exec(id);
  return m ? { name: m[1]!, letter: m[2]!.toUpperCase() } : undefined;
}

/**
 * True when explore draft `id` is an option of a composer ×3 pick in this design (its pick's intent record names a
 * `variant` step of session `s`), so its Pick it instead swaps the code ({@link planVariantPickInstead}) rather than
 * re-running an explore pick. Reads only.
 */
export async function isVariantPickOption(s: Session, id: string): Promise<boolean> {
  const take = takeOf(id);
  if (!take) return false;
  const intent = await readPickIntent(path.resolve(s.root), s.id, take.name).catch(() => undefined);
  const k = intent?.pickedStep;
  if (!intent || k === undefined || (intent.pickedSession && intent.pickedSession !== s.id)) return false;
  return s.checkpoints[k]?.kind === "variant";
}

/**
 * Plan picking explore draft `id` instead of the option a ×3 variant pick landed (DX-9). `id` must be a candidate
 * (brought back) loser of pick `name`, whose intent record names the `variant` step that is still in the files.
 * Throws `ExploreDraftError("not-found")` when `id` is not such an option, so callers can try other kinds of pick.
 * Writes nothing: the caller makes the step with `applyStep(s, plan.patch, …)` and then {@link applyVariantInstead}.
 */
export async function planVariantPickInstead(
  s: Session,
  id: string,
  input: { why?: string; reasons?: readonly string[]; step?: number } = {},
): Promise<VariantInsteadPlan> {
  const root = path.resolve(s.root);
  const found = await readExploreDraft(root, s.id, id);
  const take = takeOf(id);
  if (!found || !take) throw new ExploreDraftError("not-found", `There is no explore draft "${id}" to pick`);
  if (found.record.rejected) throw new ExploreDraftError("bad-input", "Bring that option back before you pick it");
  const { name, letter: won } = take;
  const intent = await readPickIntent(root, s.id, name);
  const was = /^picked ([A-Z])$/.exec(intent?.status ?? "")?.[1];
  const k = intent?.pickedStep;
  const variant = k === undefined ? undefined : s.checkpoints[k];
  if (!intent || !was || k === undefined || variant?.kind !== "variant" || (intent.pickedSession && intent.pickedSession !== s.id))
    throw new ExploreDraftError("not-found", "That option isn't part of an options pick in this design, so there is nothing to pick it instead of");
  if (was === won) throw new ExploreDraftError("bad-input", `${won} is already the pick`);
  if (!liveSteps(s).includes(k)) throw new ExploreDraftError("bad-input", `The step that picked ${was} is undone, so pick ${won} with Pick`);

  const top = await text(root, ["rev-parse", "--show-toplevel"]);
  const prefix = await text(root, ["rev-parse", "--show-prefix"]);
  const before = s.checkpoints[k - 1]!.sha;
  const after = variant.sha;
  const cur = s.checkpoints[s.cur]!.sha;

  // The swapped files: the current step's tree with A's change taken out and B's files written over it.
  const bFiles = [...found.files].filter(([f]) => !f.startsWith("shots/"));
  const bSet = new Set(bFiles.map(([f]) => f));
  const swapped = await withTempIndex(async (env) => {
    await git(top, ["read-tree", cur], { env });
    const aPatch = await git(top, ["diff", "--binary", "--no-renames", "--no-color", "--no-ext-diff", before, after]);
    if (aPatch.length) {
      const r = await run(top, ["apply", "--cached", "-R", "--3way", "-"], { env, input: aPatch });
      if (r.code !== 0)
        throw new ExploreDraftError("taken", `${was}'s change can't come out cleanly: its files changed since, in the same places. Nothing was changed.`);
    }
    for (const [rel, data] of bFiles) {
      // The draft's imports were re-pointed as if it lived in inspa/drafts/; back in its own place they point home.
      const body = SOURCE_EXT.test(rel) ? repointImports(data.toString("utf8"), `${AS_IF_IN}/${rel}`, rel, (spec) => sameTake(rel, spec, bSet)) : data;
      const sha = await text(top, ["hash-object", "-w", "--stdin"], { input: body });
      await git(top, ["update-index", "--add", "--cacheinfo", `100644,${sha},${prefix}${rel}`], { env });
    }
    return text(top, ["write-tree"], { env });
  });
  const curTree = await text(top, ["rev-parse", `${cur}^{tree}`]);
  const patch = await git(top, ["diff", "--binary", "--no-renames", "--no-color", "--no-ext-diff", curTree, swapped]);
  if (!patch.length) throw new ExploreDraftError("bad-input", `${won} would change nothing in the files`);

  // The explore ref: A kept as a Rejected draft, B's draft gone (its code is the pick now), the others lost to B.
  const reasons = (input.reasons ?? []).map(oneLine).filter(Boolean);
  const why = input.why ? oneLine(input.why) : "";
  const records = await listExploreDrafts(root, s.id);
  const taken = new Set(records.map((r) => r.id));
  let aId = `${name}-${was.toLowerCase()}`;
  for (let i = 2; taken.has(aId); i++) aId = `${name}-${was.toLowerCase()}-${i}`;
  const files: Record<string, string | null> = {};
  const aFiles = await optionDraftFiles(root, { baseCommit: before, branch: after });
  const aList = Object.keys(aFiles).sort();
  for (const f of aList) files[`${aId}/${f}`] = aFiles[f]!.toString("utf8");
  const criteria = intent.criteria?.length ? { criteria: intent.criteria } : {};
  const aRecord: ExploreDraftRecord = {
    id: aId,
    parent: found.record.parent ?? null,
    intent: { asked: found.record.intent.asked, references: [] },
    fidelity: "real",
    createdAt: new Date().toISOString(),
    files: aList,
    rejected: { pick: name, option: was, won, reasons, ...criteria },
  } as ExploreDraftRecord;
  if (aList.length) files[`${aId}/${EXPLORE_RECORD_FILE}`] = jsonText(aRecord);
  for (const f of found.record.files) files[`${id}/${f}`] = null;
  files[`${id}/${EXPLORE_RECORD_FILE}`] = null;
  for (const r of records) {
    if (r.id === id || r.rejected?.pick !== name || r.rejected.won === won) continue;
    files[`${r.id}/${EXPLORE_RECORD_FILE}`] = jsonText({ ...r, rejected: { ...r.rejected, won } });
  }
  let next = withPick(intent, won, why || undefined);
  next = {
    ...next,
    takes: next.takes.map((t) =>
      t.letter === was
        ? { ...t, note: `rejected${reasons.length ? `: ${reasons.join("; ")}` : ""}; picked ${won} instead${aList.length ? ` · explore/${aId}` : ""}` }
        : t,
    ),
  };
  next = withPickedAt(next, new Date().toISOString());
  if (input.step !== undefined) next = withPickedStep(next, input.step, s.id);
  files[`${EXPLORE_PICKS_DIR}/${name}/intent.md`] = formatIntent(next);
  // A round trip through the parser keeps the record in the shape readers expect.
  parseIntent(files[`${EXPLORE_PICKS_DIR}/${name}/intent.md`]!);
  return { name, option: won, instead: was, variantStep: k, patch, files };
}

/**
 * Write a variant pick-instead's explore-ref files (null removes one) and note them against History step `step` (its
 * `at`) in one change, in the note format `reconcileExploreSteps` follows: undoing the step puts each file back as it
 * was before, removed ones included. The working tree is never touched.
 */
export async function applyVariantInstead(root: string, sessionId: string, step: string, files: Readonly<Record<string, string | null>>): Promise<void> {
  const top = await text(path.resolve(root), ["rev-parse", "--show-toplevel"]);
  const ref = exploreRef(sessionId);
  const made = new Date().toISOString();
  for (let attempt = 1; attempt <= 5; attempt++) {
    const tip = (await run(top, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`])).out.toString("utf8").trim() || undefined;
    const done = await withTempIndex(async (env) => {
      const identity: NodeJS.ProcessEnv = {};
      if ((await run(top, ["config", "user.name"])).code !== 0) identity.GIT_AUTHOR_NAME = identity.GIT_COMMITTER_NAME = "inspa";
      if ((await run(top, ["config", "user.email"])).code !== 0) identity.GIT_AUTHOR_EMAIL = identity.GIT_COMMITTER_EMAIL = "inspa@localhost";
      const e = { ...env, ...identity };
      if (tip) await git(top, ["read-tree", tip], { env: e });
      else await git(top, ["read-tree", "--empty"], { env: e });
      const note: ExploreStepNote = { step, made, files: {} };
      for (const [file, after] of Object.entries(files)) {
        const r = tip ? await run(top, ["cat-file", "blob", `${tip}:${file}`]) : undefined;
        const before = r && r.code === 0 ? r.out.toString("utf8") : null;
        if (before === after) continue;
        note.files[file] = { before, after };
        if (after === null) await git(top, ["update-index", "--force-remove", "--", file], { env: e });
        else {
          const sha = await text(top, ["hash-object", "-w", "--stdin"], { input: after });
          await git(top, ["update-index", "--add", "--cacheinfo", `100644,${sha},${file}`], { env: e });
        }
      }
      if (!Object.keys(note.files).length) return true;
      const notePath = `${EXPLORE_STEPS_DIR}/${createHash("sha256").update(`${step}\0${made}`).digest("hex").slice(0, 16)}.json`;
      const sha = await text(top, ["hash-object", "-w", "--stdin"], { input: jsonText(note) });
      await git(top, ["update-index", "--add", "--cacheinfo", `100644,${sha},${notePath}`], { env: e });
      const tree = await text(top, ["write-tree"], { env: e });
      const message = `inspa explore: step ${step}`;
      const commit = await text(top, ["commit-tree", tree, ...(tip ? ["-p", tip] : []), "-m", message], { env: e });
      return (await run(top, ["update-ref", "-m", message, ref, commit, tip ?? ""])).code === 0;
    });
    if (done) return;
  }
  throw new ExploreDraftError("busy", "Explore drafts are being changed elsewhere; try again");
}
