/**
 * Explore drafts (#446, master doc › Product features › Explore without Figma; E15 › FR-19): loose work beside a
 * screen that commits no code, so a team can explore here instead of in Figma.
 *
 * - Kept on `refs/inspa/explore/<session>` ({@link exploreRef}), one commit per change, written through plumbing on
 *   a temporary index: never in the working tree, the session branch, the real index or a hand-off. `git status`
 *   stays clean however many there are.
 * - The ref's tree holds one folder per draft: `<id>/explore.json` (the record, `@inspa/protocol`'s
 *   `ExploreDraftRecord`: id, parent screen, intent, fidelity) and the draft's own files (`<id>/A.tsx`, ...). The
 *   files are written as if they lived in `inspa/drafts/<id>/`, so their relative imports still resolve once the
 *   draft is made real.
 * - Unlimited and cheap: {@link deleteExploreDraft} is one call, and {@link restoreExploreDraft} undoes it from the
 *   ref's history.
 * - {@link makeExploreDraftReal} ("Make it real") moves one draft into `inspa/drafts/<name>/` with its `intent.md`,
 *   or its take onto a route, as one session step; the other explore drafts stay where they are.
 *
 * Every ref update is a compare-and-swap, retried from the new tip, so two writers never lose each other's draft.
 * The format is in `docs/drafts.md` ("Explore drafts").
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  type ExploreDraftRecord,
  ExploreDraftRecordSchema,
  type ExploreParent,
  type ExploreRejected,
  ExploreRejectedSchema,
  type Fidelity,
  FIDELITIES,
} from "@inspa/protocol";
import { writeFileAtomic } from "./atomic-write.js";
import { discoverTokens, loadConfig, parseCssTokens } from "./context.js";
import { readTokenModel } from "./token-model.js";
import { CHECKED_EXTENSIONS, checkDiff, type Finding } from "./guardrails/offSystem.js";
import { type ModelToken, snapDraftToTokens, type SnappedValue } from "./draft-snap.js";
import { DRAFTS_PATH, draftDir, ensureDesignWorkspace, isDraftName } from "./design-workspace.js";
import { formatIntent, parseIntent, withCriteria, withPick, withPickedAt, withPickedStep, withTake, type IntentRecord } from "./draft-intent.js";
import type { OnSystemScore } from "@inspa/protocol";
import { onSystemScore } from "./edit/check-pass.js";
import { draftsLocation, syncDraftsToSideBranch } from "./draft-location.js";
import { recordDraftAsked, recordDraftTakes, takeSummary } from "./draft-record.js";
import {
  fileRoutedPage,
  HTML_TAKE_FILE,
  htmlTakeCss,
  htmlTakeTarget,
  promotePrototypeSource,
  promotionTarget,
  PrototypePromotionError,
  stateBranchOf,
  validPromotionFile,
  validPromotionRoute,
  withStateBranch,
} from "./prototypes.js";
import { ensureScratchDir, SCRATCH_DIR } from "./scratch.js";
import { checkpoint, liveSteps, type Checkpoint, type Session } from "./session/session.js";
import { clipText, safeText } from "./pr-body.js";

/** The ref folder explore drafts are kept under: `refs/inspa/explore/<session>`. */
export const EXPLORE_REF_PREFIX = "refs/inspa/explore/";
/** Each draft's record, beside its files in the ref's tree. */
export const EXPLORE_RECORD_FILE = "explore.json";
/**
 * The folder of the explore ref that keeps each pick's intent record (`_picks/<name>/intent.md`, flow-level options,
 * #594). `_` can't start a draft id, so it never meets an explore draft's folder, and listing skips it.
 */
export const EXPLORE_PICKS_DIR = "_picks";
/**
 * The folder of the explore ref that notes each Make it real (`_made/<id>.json`: the draft, the step that holds it),
 * so undoing that step puts the explore draft back on the ref ({@link reconcileMadeReal}). Skipped by listing.
 */
export const EXPLORE_MADE_DIR = "_made";
/** The session's canvas document on the ref (#1150, E16 › DR-7): what was drawn beside the live screens. */
export const EXPLORE_CANVAS_FILE = "_canvas/canvas.json";
/** The folder a starter draft (#499) keeps the inspa starter kit in: `kit/Button.tsx`, `kit/tokens.css` ... */
export const EXPLORE_KIT_FOLDER = "kit";
/** The fidelity a new explore draft starts at (PF-Explore: it "lands as a lo-fi explore draft"). */
export const EXPLORE_DEFAULT_FIDELITY: Fidelity = "lo-fi";

const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const TAKE_FILE = /^([A-Z])\.tsx$/;
const CAS_TRIES = 16;

export type ExploreDraftErrorCode = "no-history" | "bad-input" | "not-found" | "taken" | "busy";

/** An explore draft call that can't be done. The message is written for the designer. */
export class ExploreDraftError extends Error {
  constructor(
    readonly code: ExploreDraftErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "ExploreDraftError";
  }
}

/** `refs/inspa/explore/<session>`. Throws on a session id that can't name a ref. */
export function exploreRef(sessionId: string): string {
  if (typeof sessionId !== "string" || !SESSION_ID.test(sessionId)) throw new ExploreDraftError("bad-input", `Not a session: ${JSON.stringify(sessionId)}`);
  return `${EXPLORE_REF_PREFIX}${sessionId}`;
}

/** An explore draft id from free text (a name, a prompt): a draft name of at most 40 characters, `explore` when nothing is left. */
export function exploreDraftId(text: string): string {
  const slug = String(text ?? "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .split("-")
    .slice(0, 6)
    .join("-")
    .slice(0, 40)
    .replace(/-+$/, "");
  return isDraftName(slug) ? slug : "explore";
}

/** `base`, else `base-2`, `base-3`, ... whichever `taken` does not hold. */
function freeName(base: string, taken: (name: string) => boolean): string {
  if (!taken(base)) return base;
  for (let n = 2; ; n++) {
    const suffix = `-${n}`;
    const name = `${base.slice(0, 64 - suffix.length).replace(/-+$/, "")}${suffix}`;
    if (!taken(name)) return name;
  }
}

/** A draft-relative file path an explore draft may hold: `/` separated, inside the draft, not its record. */
function validDraftFile(file: string): boolean {
  if (typeof file !== "string" || !file || file.includes("\\") || file.includes("\0") || file.startsWith("/") || /^[a-zA-Z]:/.test(file)) return false;
  if (path.posix.normalize(file) !== file || file === EXPLORE_RECORD_FILE) return false;
  return file.split("/").every((seg) => seg && seg !== "." && seg !== ".." && seg !== ".git");
}

// ---- git ----------------------------------------------------------------

function run(
  cwd: string,
  args: string[],
  opts: { env?: NodeJS.ProcessEnv; input?: Uint8Array | string } = {},
): Promise<{ code: number; out: Buffer; err: string }> {
  return new Promise((done, fail) => {
    const piped = opts.input !== undefined;
    const child = spawn("git", args, { cwd, env: opts.env ?? process.env, windowsHide: true, stdio: [piped ? "pipe" : "ignore", "pipe", "pipe"] });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout!.on("data", (b: Buffer) => out.push(b));
    child.stderr!.on("data", (b: Buffer) => err.push(b));
    child.on("error", fail);
    child.on("close", (code) => done({ code: code ?? 1, out: Buffer.concat(out), err: Buffer.concat(err).toString("utf8") }));
    if (piped) {
      // A git that exits before reading all of stdin reports its own error through its exit code.
      child.stdin!.on("error", () => {});
      child.stdin!.end(opts.input);
    }
  });
}

async function git(cwd: string, args: string[], opts: { env?: NodeJS.ProcessEnv; input?: Uint8Array | string } = {}): Promise<string> {
  const r = await run(cwd, args, opts);
  if (r.code !== 0) throw new Error(`git ${args.join(" ")} failed: ${r.err.trim()}`);
  return r.out.toString("utf8");
}

async function gitOk(cwd: string, args: string[]): Promise<string | undefined> {
  const r = await run(cwd, args);
  return r.code === 0 ? r.out.toString("utf8").trim() : undefined;
}

/** The repository's top folder, where every plumbing call runs so tree paths are the ref's own. */
async function topOf(root: string): Promise<string> {
  const top = await gitOk(path.resolve(root), ["rev-parse", "--show-toplevel"]);
  if (!top) throw new ExploreDraftError("no-history", "Explore drafts need the project's history, and this folder has none yet");
  return top;
}

async function tipOf(top: string, ref: string): Promise<string | undefined> {
  return (await gitOk(top, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`])) || undefined;
}

/** Author/committer for plumbing commits when git has no identity (a fresh machine, CI). */
async function identityEnv(top: string): Promise<NodeJS.ProcessEnv> {
  const env: NodeJS.ProcessEnv = {};
  if (!(await gitOk(top, ["config", "user.name"]))) env.GIT_AUTHOR_NAME = env.GIT_COMMITTER_NAME = "inspa";
  if (!(await gitOk(top, ["config", "user.email"]))) env.GIT_AUTHOR_EMAIL = env.GIT_COMMITTER_EMAIL = "inspa@localhost";
  return env;
}

interface Entry {
  mode: string;
  sha: string;
  /** Path in the ref's tree: `<id>/<file>`. */
  path: string;
}

async function listTree(top: string, tip: string, under?: string): Promise<Entry[]> {
  const out = await git(top, ["ls-tree", "-r", "-z", tip, ...(under ? ["--", `${under}/`] : [])]);
  const entries: Entry[] = [];
  for (const line of out.split("\0")) {
    const m = /^(\d+) blob ([0-9a-f]+)\t(.+)$/.exec(line);
    if (m) entries.push({ mode: m[1]!, sha: m[2]!, path: m[3]! });
  }
  return entries;
}

async function blob(top: string, sha: string): Promise<Buffer> {
  const r = await run(top, ["cat-file", "blob", sha]);
  if (r.code !== 0) throw new Error(`git cat-file blob ${sha} failed: ${r.err.trim()}`);
  return r.out;
}

/**
 * Change the ref's tree on a temporary index and commit it on top of the tip, compare-and-swap. `change` gets the
 * index's env and the tip it starts from (undefined: no ref yet) and returns false to write nothing. A writer that
 * moved the ref meanwhile makes the swap fail, and the change is redone from the new tip.
 */
async function commitChange(
  top: string,
  ref: string,
  message: string,
  change: (env: NodeJS.ProcessEnv, tip: string | undefined) => Promise<boolean>,
): Promise<string | undefined> {
  const tmp = await mkdtemp(path.join(os.tmpdir(), "inspa-explore-index-"));
  try {
    const identity = await identityEnv(top);
    for (let attempt = 1; ; attempt++) {
      const tip = await tipOf(top, ref);
      const env: NodeJS.ProcessEnv = { ...process.env, ...identity, GIT_INDEX_FILE: path.join(tmp, `index-${attempt}`) };
      if (tip) await git(top, ["read-tree", tip], { env });
      else await git(top, ["read-tree", "--empty"], { env });
      if (!(await change(env, tip))) return undefined;
      const tree = (await git(top, ["write-tree"], { env })).trim();
      if (tip && (await gitOk(top, ["rev-parse", `${tip}^{tree}`])) === tree) return tip;
      const commit = (await git(top, ["commit-tree", tree, ...(tip ? ["-p", tip] : []), "-m", message], { env })).trim();
      const swap = await run(top, ["update-ref", "-m", message, ref, commit, tip ?? ""]);
      if (swap.code === 0) return commit;
      if (attempt >= CAS_TRIES) throw new ExploreDraftError("busy", "Explore drafts are being changed elsewhere; try again");
    }
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}

async function addBlob(top: string, env: NodeJS.ProcessEnv, treePath: string, data: Uint8Array | string): Promise<void> {
  const sha = (await git(top, ["hash-object", "-w", "--stdin"], { input: data })).trim();
  await git(top, ["update-index", "--add", "--cacheinfo", `100644,${sha},${treePath}`], { env });
}

async function ids(top: string, tip: string | undefined): Promise<Set<string>> {
  if (!tip) return new Set();
  const out = await git(top, ["ls-tree", "-z", "--name-only", tip]);
  return new Set(out.split("\0").filter(Boolean));
}

function parseRecord(text: string): ExploreDraftRecord | undefined {
  try {
    const r = ExploreDraftRecordSchema.safeParse(JSON.parse(text));
    return r.success ? r.data : undefined;
  } catch {
    return undefined;
  }
}

// ---- making, listing, reading -------------------------------------------

export interface ExploreDraftInput {
  /** What to call it; the id is made from it (or from the ask), with `-2`, `-3` ... when the session has one already. */
  name?: string;
  /** The screen it sits beside; none for an explore project with no route yet. */
  parent?: ExploreParent | null;
  intent: { asked: string; by?: string; references?: readonly string[] };
  fidelity?: Fidelity;
  /** Its files, relative to the draft (`A.tsx`), written as if the draft lived in `inspa/drafts/<id>/`. */
  files: Readonly<Record<string, string | Uint8Array>>;
  /** Set for an option that lost a pick (#594): the pick, the vote's reasons and the metrics the caller measured. */
  rejected?: ExploreRejected;
}

/**
 * Keep a new explore draft on the session's explore ref. Nothing on disk changes. Returns its record. Throws
 * {@link ExploreDraftError} on bad input (no files, a file outside the draft, an empty ask) or a project with no git.
 */
export async function createExploreDraft(root: string, sessionId: string, input: ExploreDraftInput): Promise<ExploreDraftRecord> {
  const ref = exploreRef(sessionId);
  const files = Object.entries(input.files ?? {});
  if (files.length === 0) throw new ExploreDraftError("bad-input", "An explore draft needs at least one file");
  for (const [file] of files) if (!validDraftFile(file)) throw new ExploreDraftError("bad-input", `An explore draft can't hold ${JSON.stringify(file)}`);
  const fidelity = input.fidelity ?? EXPLORE_DEFAULT_FIDELITY;
  if (!(FIDELITIES as readonly string[]).includes(fidelity)) throw new ExploreDraftError("bad-input", `Not a fidelity: ${JSON.stringify(fidelity)}`);
  const asked = String(input.intent?.asked ?? "").trim();
  if (!asked) throw new ExploreDraftError("bad-input", "An explore draft needs what was asked");
  let rejected: ExploreRejected | undefined;
  if (input.rejected !== undefined) {
    const r = ExploreRejectedSchema.safeParse(input.rejected);
    if (!r.success) throw new ExploreDraftError("bad-input", `Not a rejected option: ${r.error.issues[0]?.message ?? "bad block"}`);
    rejected = r.data;
  }
  const top = await topOf(root);
  let record: ExploreDraftRecord | undefined;
  await commitChange(top, ref, "inspa explore: add", async (env, tip) => {
    const taken = await ids(top, tip);
    const id = freeName(exploreDraftId(input.name || asked), (n) => taken.has(n));
    const candidate = {
      id,
      parent: input.parent ?? null,
      intent: { asked, ...(input.intent.by?.trim() ? { by: input.intent.by.trim() } : {}), references: [...(input.intent.references ?? [])] },
      fidelity,
      createdAt: new Date().toISOString(),
      files: files.map(([f]) => f).sort(),
      ...(rejected ? { rejected } : {}),
    };
    const parsed = ExploreDraftRecordSchema.safeParse(candidate);
    if (!parsed.success) throw new ExploreDraftError("bad-input", `Not an explore draft: ${parsed.error.issues[0]?.message ?? "bad record"}`);
    record = parsed.data;
    for (const [file, data] of files) await addBlob(top, env, `${id}/${file}`, data);
    await addBlob(top, env, `${id}/${EXPLORE_RECORD_FILE}`, `${JSON.stringify(record, null, 2)}\n`);
    return true;
  });
  return record!;
}

/**
 * Add or replace files in an existing explore draft (a new take `B.tsx`, a changed stylesheet) as one change to the
 * explore ref; its record's file list follows. Nothing on disk changes. Undefined when the session has no draft by
 * that id.
 */
export async function writeExploreDraftFiles(
  root: string,
  sessionId: string,
  id: string,
  files: Readonly<Record<string, string | Uint8Array>>,
): Promise<ExploreDraftRecord | undefined> {
  const ref = exploreRef(sessionId);
  if (!isDraftName(id)) return undefined;
  const entries = Object.entries(files ?? {});
  if (entries.length === 0) throw new ExploreDraftError("bad-input", "Say which files to add to the explore draft");
  for (const [file] of entries) if (!validDraftFile(file)) throw new ExploreDraftError("bad-input", `An explore draft can't hold ${JSON.stringify(file)}`);
  const top = await topOf(root);
  let record: ExploreDraftRecord | undefined;
  await commitChange(top, ref, `inspa explore: change ${id}`, async (env, tip) => {
    record = undefined;
    if (!tip) return false;
    const at = (await listTree(top, tip, id)).find((e) => e.path === `${id}/${EXPLORE_RECORD_FILE}`);
    const current = at && parseRecord((await blob(top, at.sha)).toString("utf8"));
    if (!current || current.id !== id) return false;
    record = { ...current, files: [...new Set([...current.files, ...entries.map(([f]) => f)])].sort() };
    for (const [file, data] of entries) await addBlob(top, env, `${id}/${file}`, data);
    await addBlob(top, env, `${id}/${EXPLORE_RECORD_FILE}`, `${JSON.stringify(record, null, 2)}\n`);
    return true;
  });
  return record;
}

/** The session's explore drafts, oldest first. None when it has no explore ref (or the project has no git). */
export async function listExploreDrafts(root: string, sessionId: string): Promise<ExploreDraftRecord[]> {
  const ref = exploreRef(sessionId);
  const top = await gitOk(path.resolve(root), ["rev-parse", "--show-toplevel"]);
  if (!top) return [];
  const tip = await tipOf(top, ref);
  if (!tip) return [];
  const records: ExploreDraftRecord[] = [];
  for (const e of await listTree(top, tip)) {
    const [id, file, ...rest] = e.path.split("/");
    if (file !== EXPLORE_RECORD_FILE || rest.length) continue;
    const r = parseRecord((await blob(top, e.sha)).toString("utf8"));
    if (r && r.id === id) records.push(r);
  }
  return records.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
}

/** One session that keeps explore drafts (DX-12): its id and when its explore ref last changed. */
export interface ExploreSession {
  session: string;
  /** When its explore ref last changed (ISO 8601). */
  at: string;
}

/**
 * Every session with an explore ref (DX-12, PF-Explore › "It remembers"), the most recently changed first. None when
 * the project has no git. A ref whose name can't be a session is skipped.
 */
export async function listExploreSessions(root: string): Promise<ExploreSession[]> {
  const top = await gitOk(path.resolve(root), ["rev-parse", "--show-toplevel"]);
  if (!top) return [];
  const out = await gitOk(top, ["for-each-ref", "--format=%(refname)%00%(committerdate:iso-strict)", EXPLORE_REF_PREFIX]);
  const sessions: ExploreSession[] = [];
  for (const line of (out ?? "").split("\n")) {
    const [ref, at] = line.split("\0");
    if (!ref?.startsWith(EXPLORE_REF_PREFIX)) continue;
    const session = ref.slice(EXPLORE_REF_PREFIX.length);
    if (SESSION_ID.test(session)) sessions.push({ session, at: at ? new Date(at).toISOString() : "" });
  }
  return sessions.sort((a, b) => b.at.localeCompare(a.at) || b.session.localeCompare(a.session));
}

/** An explore draft as listed across sessions (DX-12): its record and the session whose ref keeps it. */
export type SessionExploreDraft = ExploreDraftRecord & { session: string };

/**
 * The explore drafts of every session (DX-12): sessions the most recently changed first, each session's drafts oldest
 * first, each tagged with its session. Thrown-away drafts and sessions with none are left out. Nothing on disk changes.
 */
export async function listAllExploreDrafts(root: string): Promise<SessionExploreDraft[]> {
  const out: SessionExploreDraft[] = [];
  for (const { session } of await listExploreSessions(root)) for (const r of await listExploreDrafts(root, session)) out.push({ ...r, session });
  return out;
}

/**
 * The options that lost pick `pick` (the options run's name, `onboarding`), oldest first: the explore drafts whose
 * `rejected.pick` is it. The canvas shows them with a Rejected chip; PN-10 searches their reasons.
 */
export async function rejectedOf(root: string, sessionId: string, pick: string): Promise<ExploreDraftRecord[]> {
  return (await listExploreDrafts(root, sessionId)).filter((r) => r.rejected?.pick === pick);
}

// ---- a pick's intent record ---------------------------------------------

/**
 * Keep pick `name`'s intent record on the explore ref, at `_picks/<name>/intent.md`: the run's every take, the
 * winner and why each loser lost. Like the losers, it is never in the working tree or a hand-off. Returns the record
 * as written.
 */
export async function writePickIntent(root: string, sessionId: string, name: string, record: IntentRecord): Promise<IntentRecord> {
  const ref = exploreRef(sessionId);
  if (!isDraftName(name)) throw new ExploreDraftError("bad-input", `Not a draft name: ${JSON.stringify(name)}`);
  const top = await topOf(root);
  const text = formatIntent({ ...record, draft: name });
  await commitChange(top, ref, `inspa explore: pick ${name}`, async (env) => {
    await addBlob(top, env, `${EXPLORE_PICKS_DIR}/${name}/intent.md`, text);
    return true;
  });
  return parseIntent(text);
}

/** Pick `name`'s intent record from the explore ref, or undefined when the session has none. */
export async function readPickIntent(root: string, sessionId: string, name: string): Promise<IntentRecord | undefined> {
  const ref = exploreRef(sessionId);
  if (!isDraftName(name)) return undefined;
  const top = await gitOk(path.resolve(root), ["rev-parse", "--show-toplevel"]);
  if (!top) return undefined;
  const tip = await tipOf(top, ref);
  if (!tip) return undefined;
  const r = await run(top, ["cat-file", "blob", `${tip}:${EXPLORE_PICKS_DIR}/${name}/intent.md`]);
  return r.code === 0 ? parseIntent(r.out.toString("utf8")) : undefined;
}

// ---- open option sets (#1309) --------------------------------------------

/**
 * The folder of the explore ref that keeps each open ×3 option set (OP-3, #1309): `_options/<name>.json`, written by
 * `open-option-drafts.ts`. `_` can't start a draft id, so listing skips it like `_picks`.
 */
export const EXPLORE_OPTIONS_DIR = "_options";

/** Write option set `name`'s record (`_options/<name>.json`) on the explore ref as one change. Never touches the working tree. */
export async function writeExploreOptionSet(root: string, sessionId: string, name: string, text: string): Promise<void> {
  const ref = exploreRef(sessionId);
  if (!isDraftName(name)) throw new ExploreDraftError("bad-input", `Not a draft name: ${JSON.stringify(name)}`);
  const top = await topOf(root);
  await commitChange(top, ref, `inspa explore: options ${name}`, async (env) => {
    await addBlob(top, env, `${EXPLORE_OPTIONS_DIR}/${name}.json`, text);
    return true;
  });
}

/** Option set `name`'s record from the explore ref, as text; undefined when the session has none. */
export async function readExploreOptionSet(root: string, sessionId: string, name: string): Promise<string | undefined> {
  const ref = exploreRef(sessionId);
  if (!isDraftName(name)) return undefined;
  const top = await gitOk(path.resolve(root), ["rev-parse", "--show-toplevel"]);
  if (!top) return undefined;
  const tip = await tipOf(top, ref);
  if (!tip) return undefined;
  const r = await run(top, ["cat-file", "blob", `${tip}:${EXPLORE_OPTIONS_DIR}/${name}.json`]);
  return r.code === 0 ? r.out.toString("utf8") : undefined;
}

/**
 * Mark explore draft `id` as an option that lost a pick (#1309): its record gets `rejected`, its files stay. One
 * change to the ref. Undefined when the session has no draft by that id.
 */
export async function markExploreDraftRejected(
  root: string,
  sessionId: string,
  id: string,
  rejected: ExploreRejected,
): Promise<ExploreDraftRecord | undefined> {
  const ref = exploreRef(sessionId);
  if (!isDraftName(id)) return undefined;
  const r = ExploreRejectedSchema.safeParse(rejected);
  if (!r.success) throw new ExploreDraftError("bad-input", `Not a rejected option: ${r.error.issues[0]?.message ?? "bad block"}`);
  const top = await topOf(root);
  let record: ExploreDraftRecord | undefined;
  await commitChange(top, ref, `inspa explore: reject ${id}`, async (env, tip) => {
    record = undefined;
    if (!tip) return false;
    const at = (await listTree(top, tip, id)).find((e) => e.path === `${id}/${EXPLORE_RECORD_FILE}`);
    const current = at && parseRecord((await blob(top, at.sha)).toString("utf8"));
    if (!current || current.id !== id) return false;
    record = { ...current, rejected: r.data };
    await addBlob(top, env, `${id}/${EXPLORE_RECORD_FILE}`, `${JSON.stringify(record, null, 2)}\n`);
    return true;
  });
  return record;
}

// ---- the canvas document (#1150) ----------------------------------------

/**
 * Write the session's canvas document (`_canvas/canvas.json`) on the explore ref as one change: drawn frames in a repo
 * design are kept here, never in the working tree, so `git status` stays clean (FR-19).
 */
export async function writeExploreCanvas(root: string, sessionId: string, text: string): Promise<void> {
  const ref = exploreRef(sessionId);
  const top = await topOf(root);
  await commitChange(top, ref, "inspa explore: canvas", async (env) => {
    await addBlob(top, env, EXPLORE_CANVAS_FILE, text);
    return true;
  });
}

/** The session's canvas document from the explore ref, as text; undefined when it has none (or there is no git). */
export async function readExploreCanvas(root: string, sessionId: string): Promise<string | undefined> {
  const ref = exploreRef(sessionId);
  const top = await gitOk(path.resolve(root), ["rev-parse", "--show-toplevel"]);
  if (!top) return undefined;
  const tip = await tipOf(top, ref);
  if (!tip) return undefined;
  const r = await run(top, ["cat-file", "blob", `${tip}:${EXPLORE_CANVAS_FILE}`]);
  return r.code === 0 ? r.out.toString("utf8") : undefined;
}

export interface ExploreDraft {
  record: ExploreDraftRecord;
  /** Its files by draft-relative path, the record left out. */
  files: Map<string, Buffer>;
}

/** One explore draft with its files, or undefined when the session has none by that id. */
export async function readExploreDraft(root: string, sessionId: string, id: string): Promise<ExploreDraft | undefined> {
  const ref = exploreRef(sessionId);
  if (!isDraftName(id)) return undefined;
  const top = await gitOk(path.resolve(root), ["rev-parse", "--show-toplevel"]);
  if (!top) return undefined;
  const tip = await tipOf(top, ref);
  if (!tip) return undefined;
  let record: ExploreDraftRecord | undefined;
  const files = new Map<string, Buffer>();
  for (const e of await listTree(top, tip, id)) {
    const file = e.path.slice(id.length + 1);
    const data = await blob(top, e.sha);
    if (file === EXPLORE_RECORD_FILE) record = parseRecord(data.toString("utf8"));
    else files.set(file, data);
  }
  return record && record.id === id ? { record, files } : undefined;
}

// ---- rendering from the ref (FR-19) ---------------------------------------

/**
 * Where rendered explore drafts are copied, root-relative: `.inspa/explore/`, git-ignored with the rest of `.inspa/`
 * (scratch.ts). Each copy is one folder, `.inspa/explore/<session>--<id>--<version>/`: three folders deep like
 * `inspa/drafts/<id>/`, so a take's relative imports (`../../../src/Button`) resolve to the same files from the copy
 * as they will once the draft is made real. `<version>` is the start of the draft's tree on the ref, so a changed
 * draft is a new folder: the dev server (which doesn't watch `.inspa/`) never serves an old copy's module.
 */
export const EXPLORE_COPIES_DIR = `${SCRATCH_DIR}/explore`;
/** Hex digits of the draft's tree in its copy's folder name. */
const COPY_VERSION = 12;
/** The folder a starter-kit draft carries its kit in (`kit/Button.tsx`, `kit/tokens.css`). */
const KIT_DIR = "kit";

/**
 * Root-relative folder of an explore draft's rendered copy at `tree` (its tree on the ref),
 * `.inspa/explore/<session>--<id>--<version>`. Throws on a bad session, id or tree.
 */
export function exploreCopyDir(sessionId: string, id: string, tree: string): string {
  exploreRef(sessionId);
  if (!isDraftName(id)) throw new ExploreDraftError("bad-input", `Not an explore draft: ${JSON.stringify(id)}`);
  if (!/^[0-9a-f]{12,64}$/.test(tree)) throw new ExploreDraftError("bad-input", "Not a version of an explore draft");
  return `${EXPLORE_COPIES_DIR}/${sessionId}--${id}--${tree.slice(0, COPY_VERSION)}`;
}

/** Every copy folder of one draft now on disk (absolute), any version. */
function copiesOf(root: string, sessionId: string, id: string): string[] {
  exploreRef(sessionId);
  const dir = path.join(path.resolve(root), EXPLORE_COPIES_DIR);
  if (!isDraftName(id) || !existsSync(dir)) return [];
  const prefix = `${sessionId}--${id}--`;
  const own = new RegExp(`^[0-9a-f]{${COPY_VERSION}}(?:\\.next-.*)?$`);
  return readdirSync(dir)
    .filter((n) => n.startsWith(prefix) && own.test(n.slice(prefix.length)))
    .map((n) => path.join(dir, n));
}

export interface ExploreCopy {
  record: ExploreDraftRecord;
  /** Root-relative folder of the copy (`.inspa/explore/<session>--<id>--<version>`). */
  dir: string;
  /** Its files, draft-relative, sorted (the record left out). */
  files: string[];
  /** Its takes' letters, sorted (`A.tsx` → `A`). */
  takes: string[];
  /** The ref's tree of the draft the copy was made from: a new one means the draft changed. */
  tree: string;
  /** True when this call wrote the copy (the first render, or the draft changed on the ref since the last). */
  refreshed: boolean;
}

/**
 * Copy one explore draft out of the explore ref into `.inspa/explore/<session>--<id>--<version>/` so the drafts
 * harness can render it. Nothing outside `.inspa/` changes, so `git status` stays clean. A copy is written (into a
 * side folder, then renamed) only when the draft's tree on the ref moved, and the older copies are removed then, so
 * a file dropped on the ref doesn't linger. Undefined, with any stale copy removed, when the session has no explore
 * draft by that id.
 */
export async function materializeExploreDraft(root: string, sessionId: string, id: string): Promise<ExploreCopy | undefined> {
  const found = await readExploreDraft(root, sessionId, id);
  if (!found) {
    await removeExploreCopy(root, sessionId, id);
    return undefined;
  }
  const top = await topOf(root);
  const tip = await tipOf(top, exploreRef(sessionId));
  const tree = tip ? ((await gitOk(top, ["rev-parse", "--verify", "--quiet", `${tip}:${id}`])) ?? "") : "";
  const rel = exploreCopyDir(sessionId, id, tree);
  const abs = path.join(path.resolve(root), rel);
  const files = [...found.files.keys()].sort();
  const takes = files.map((f) => TAKE_FILE.exec(f)?.[1]).filter((t): t is string => !!t);
  const stale = () =>
    Promise.all(
      copiesOf(root, sessionId, id)
        .filter((d) => d !== abs)
        .map((d) => rm(d, { recursive: true, force: true })),
    );
  if (existsSync(abs)) {
    await stale();
    return { record: found.record, dir: rel, files, takes, tree, refreshed: false };
  }
  await ensureScratchDir(root);
  await mkdir(path.dirname(abs), { recursive: true });
  const side = `${abs}.next-${process.pid}-${Date.now().toString(36)}`;
  try {
    for (const [file, data] of found.files) {
      const to = path.join(side, ...file.split("/"));
      await mkdir(path.dirname(to), { recursive: true });
      await writeFile(to, data);
    }
    // Two renders at once write the same files: whichever renames second finds the copy there and drops its own.
    await rename(side, abs).catch((e: NodeJS.ErrnoException) => {
      if (!existsSync(abs)) throw e;
    });
  } finally {
    await rm(side, { recursive: true, force: true });
  }
  await stale();
  return { record: found.record, dir: rel, files, takes, tree, refreshed: true };
}

/** The check pass on an explore draft (RN-11): what it found. In a draft these are proposals, never errors. */
export interface ExploreCheck {
  /** Off-token values (hard-coded colours, px spacing, off-scale sizes), each in a draft-relative `file`. */
  proposals: Finding[];
  /** How many off-token values: 0 is a draft built only from the system. */
  offToken: number;
  /** The on-system score of the take (RN-12): token and component uses against raw values, every line counted as new. */
  score: OnSystemScore;
}

/**
 * Run the check pass on an explore draft's take as it is on the ref, every line counted as new, against the
 * project's tokens plus any the draft carries in its own `kit/` stylesheets (a starter-kit draft brings its kit,
 * which is its system: the kit's own files are not checked).
 * Undefined when the session has no explore draft by that id.
 */
export async function checkExploreDraft(root: string, sessionId: string, id: string): Promise<ExploreCheck | undefined> {
  const found = await readExploreDraft(root, sessionId, id);
  if (!found) return undefined;
  const after: Record<string, string> = {};
  const tokens = [...discoverTokens(root, loadConfig(root)).tokens];
  for (const [file, data] of found.files) {
    // A take's thumbnail (DX-15) is a picture for the hand-off, not code to check.
    if (file.startsWith("shots/")) continue;
    const text = data.toString("utf8");
    // The kit is the draft's design system, not its take: its tokens count, its own source isn't checked.
    if (file.startsWith(`${KIT_DIR}/`)) {
      if (file.endsWith(".css")) tokens.push(...parseCssTokens(text).map((t) => ({ ...t, file })));
    } else if (HTML_TAKE_FILE.test(file)) after[`${file}.css`] = htmlTakeCss(text);
    else after[file] = text;
  }
  // An HTML take (DX-14) is checked as the CSS it writes: its <style> blocks and inline styles.
  const proposals = checkDiff({ before: {}, after, tokens });
  return { proposals, offToken: proposals.length, score: onSystemScore({ before: {}, after, findings: proposals, tokens }) };
}

/** Remove an explore draft's rendered copies, every version. False when there was none. */
export async function removeExploreCopy(root: string, sessionId: string, id: string): Promise<boolean> {
  const copies = copiesOf(root, sessionId, id);
  await Promise.all(copies.map((d) => rm(d, { recursive: true, force: true })));
  return copies.length > 0;
}

// ---- throwing away, and undoing it ----------------------------------------

async function dropFolder(top: string, env: NodeJS.ProcessEnv, tip: string | undefined, id: string): Promise<boolean> {
  if (!tip) return false;
  const paths = (await listTree(top, tip, id)).map((e) => e.path);
  if (paths.length === 0) return false;
  await git(top, ["update-index", "--force-remove", "-z", "--stdin"], { env, input: `${paths.join("\0")}\0` });
  return true;
}

/**
 * Where a thrown-away loser's record is kept (DX-6): `_picks/<pick>/thrown/<id>.json`, beside its pick's intent record,
 * so the pick's decision (criteria, reasons, metrics) stays whole in Decisions after its options are thrown away.
 */
export const EXPLORE_THROWN_DIR = "thrown";

/** Where loser `id` of pick `pick` is kept once thrown away. */
export function thrownRecordPath(pick: string, id: string): string {
  return `${EXPLORE_PICKS_DIR}/${pick}/${EXPLORE_THROWN_DIR}/${id}.json`;
}

/**
 * The explore drafts that make up set `set` (DX-6): the takes of one prompt or one Make this ×3 (`<set>-a`, `<set>-b`
 * ...; one take alone is `<set>`), and the options that lost pick `set`. Oldest first, as listed.
 */
export function exploreSetIds(records: readonly ExploreDraftRecord[], set: string): string[] {
  if (!isDraftName(set)) return [];
  return records
    .filter((r) => r.id === set || (r.id.length === set.length + 2 && r.id.startsWith(`${set}-`) && /-[a-z]$/.test(r.id)) || r.rejected?.pick === set)
    .map((r) => r.id);
}

/**
 * Throw explore drafts away, in ONE change to the explore ref (DX-6: one draft or a whole set). An option that lost a
 * pick leaves a copy of its record at {@link thrownRecordPath}, so the pick's reasons and metrics stay findable. The
 * working tree, the index and every branch are untouched. Returns the ids it threw away (none: nothing changed).
 */
export async function deleteExploreDrafts(root: string, sessionId: string, which: readonly string[]): Promise<string[]> {
  const ref = exploreRef(sessionId);
  const wanted = [...new Set(which.filter(isDraftName))];
  if (!wanted.length) return [];
  const top = await topOf(root);
  let dropped: string[] = [];
  await commitChange(top, ref, `inspa explore: throw away ${wanted.join(", ")}`, async (env, tip) => {
    dropped = [];
    for (const id of wanted) {
      if (!tip) break;
      const rec = await gitOk(top, ["cat-file", "blob", `${tip}:${id}/${EXPLORE_RECORD_FILE}`]);
      const record = rec ? parseRecord(rec) : undefined;
      if (!(await dropFolder(top, env, tip, id))) continue;
      if (record?.rejected && isDraftName(record.rejected.pick))
        await addBlob(top, env, thrownRecordPath(record.rejected.pick, id), `${JSON.stringify(record, null, 2)}\n`);
      dropped.push(id);
    }
    return dropped.length > 0;
  });
  await Promise.all(dropped.map((id) => removeExploreCopy(root, sessionId, id)));
  return dropped;
}

/** Throw an explore draft away (one step; {@link restoreExploreDraft} undoes it). False when there was none by that id. */
export async function deleteExploreDraft(root: string, sessionId: string, id: string): Promise<boolean> {
  return (await deleteExploreDrafts(root, sessionId, [id])).length > 0;
}

/** How far back {@link restoreExploreDraft} looks for a thrown-away draft, in changes to the explore ref. */
export const EXPLORE_UNDO_DEPTH = 1000;

/**
 * Undo throwing explore drafts away, in ONE change: each comes back exactly as the newest change that still had it
 * left it (same id, same files, same record), and its kept loser copy is cleared. Returns the records it brought back,
 * in the order asked; one the session has now, or never had, is skipped.
 */
export async function restoreExploreDrafts(root: string, sessionId: string, which: readonly string[]): Promise<ExploreDraftRecord[]> {
  const ref = exploreRef(sessionId);
  const wanted = [...new Set(which.filter(isDraftName))];
  if (!wanted.length) return [];
  const top = await topOf(root);
  let restored: ExploreDraftRecord[] = [];
  await commitChange(top, ref, `inspa explore: bring back ${wanted.join(", ")}`, async (env, tip) => {
    restored = [];
    if (!tip) return false;
    const have = await ids(top, tip);
    const history = (await git(top, ["rev-list", `--max-count=${EXPLORE_UNDO_DEPTH}`, tip])).split("\n").filter(Boolean);
    for (const id of wanted) {
      if (have.has(id)) continue;
      for (const commit of history) {
        const tree = await gitOk(top, ["rev-parse", "--verify", "--quiet", `${commit}:${id}`]);
        if (!tree) continue;
        const rec = await gitOk(top, ["cat-file", "blob", `${commit}:${id}/${EXPLORE_RECORD_FILE}`]);
        const record = rec ? parseRecord(rec) : undefined;
        if (!record) break;
        await git(top, ["read-tree", "--prefix", `${id}/`, tree.trim()], { env });
        if (record.rejected && isDraftName(record.rejected.pick))
          await git(top, ["update-index", "--force-remove", "--", thrownRecordPath(record.rejected.pick, id)], { env });
        restored.push(record);
        break;
      }
    }
    return restored.length > 0;
  });
  return restored;
}

/**
 * Undo throwing an explore draft away: bring back its folder as the newest change that still had it left it.
 * Returns its record, or undefined when the session never had it (or has it now: there is nothing to undo).
 */
export async function restoreExploreDraft(root: string, sessionId: string, id: string): Promise<ExploreDraftRecord | undefined> {
  return (await restoreExploreDrafts(root, sessionId, [id]))[0];
}

// ---- Make it real -------------------------------------------------------

/** Where Make it real puts an explore draft: a committed draft (the default), or its take as a page on a route. */
/**
 * Words in an explore draft's intent references that name the real screen a take started from (FR-19, #775): the
 * prompt beside a screen writes it, and Make it real onto that screen reads it back to see the screen hasn't changed.
 */
const SEED_PREFIX = "started from screen ";

/** The intent reference naming the screen a take started from, its file and its version (a sha256 of the text it started from). */
export function parentSeedReference(route: string, file: string, version: string): string {
  return `${SEED_PREFIX}${route} (${file}, version ${version})`;
}

/** The screen a take started from, read back from its intent references; undefined when it started elsewhere. */
export function parentSeedOf(references: readonly string[]): { route: string; file: string; version: string } | undefined {
  for (const r of references) {
    const m = /^started from screen (\/\S*) \((.+), version ([0-9a-f]{7,64})\)$/.exec(r);
    if (m) return { route: m[1]!, file: m[2]!, version: m[3]! };
  }
  return undefined;
}

/** The default export a take seeded from a screen with only named exports gets, so its page renders it. */
export function seedDefaultExportLine(component: string): string {
  return `export { ${component} as default }; // inspa: this screen's page in its explore draft`;
}
const SEED_DEFAULT_EXPORT = /\n?export \{ [A-Za-z0-9_]+ as default \}; \/\/ inspa: this screen's page in its explore draft\n?/;

export type MakeItRealTarget =
  | { to: "draft" /** The draft folder's name; the draft's id (or the next free name after it) when left out. */; name?: string }
  | {
      to: "route";
      /** Which take becomes the page (`A` when left out). */
      take?: string;
      /** The page file, root-relative; where the app keeps its pages when left out (`promotionTarget`). */
      file?: string;
      /** Its route; `/<id>` when left out. */
      route?: string;
    };

export interface MadeReal {
  id: string;
  to: "draft" | "route";
  /** Root-relative files the step wrote. */
  files: string[];
  /** `inspa/drafts/<name>`'s name, for a draft. */
  name?: string;
  /** The page file and its route, for a route. */
  page?: { file: string; route: string };
  /** The session step that holds it. */
  step: Checkpoint;
  /** False when the step landed but the explore draft could not be cleared (it is still listed). */
  cleared: boolean;
  /**
   * Its off-token values (DX-10, #1538): those snapped onto a token (a colour within ΔE 2, a length within 2 px) and
   * those left as they are, each listed with its file and line, so the plan says what still needs a token.
   * Files are relative to the draft (`A.tsx`).
   */
  offToken: { snapped: SnappedValue[]; left: Finding[] };
}

function folderHasFiles(dir: string): boolean {
  try {
    return readdirSync(dir).length > 0;
  } catch {
    return false;
  }
}

/**
 * Snap an explore draft's take files onto the project's tokens before Make it real writes them (DX-10, #1538): the
 * same tokens as its check pass (the project's plus its own `kit/` stylesheets'), the kit's own files untouched.
 */
function snapExploreFiles(root: string, files: Map<string, Buffer>): { files: Map<string, Buffer>; offToken: MadeReal["offToken"] } {
  // TK-1's one model (#1751): each token's value per mode and its alias chain, with its usages so an alias the repo
  // uses is the one a near value snaps to.
  const tokens: Array<ModelToken | { name: string; value: string }> = [...readTokenModel(root, { usages: true })];
  const take: Record<string, string> = {};
  for (const [file, data] of files) {
    if (file.startsWith(`${KIT_DIR}/`)) {
      if (file.endsWith(".css")) tokens.push(...parseCssTokens(data.toString("utf8")).map((t) => ({ name: t.name, value: t.value })));
    } else if (CHECKED_EXTENSIONS.some((ext) => file.endsWith(ext))) take[file] = data.toString("utf8");
  }
  const snap = snapDraftToTokens(take, tokens);
  const out = new Map(files);
  for (const [file, text] of Object.entries(snap.files)) if (text !== take[file]) out.set(file, Buffer.from(text, "utf8"));
  return { files: out, offToken: { snapped: snap.snapped, left: snap.left } };
}

/**
 * Make it real: move explore draft `id` out of the explore ref and into the project, as one session step that
 * carries its intent. `{ to: "draft" }` writes its files and an `intent.md` (what was asked, by whom, the
 * references, its takes) into `inspa/drafts/<name>/`; `{ to: "route" }` writes one take as a page file, its
 * relative imports re-pointed. Then the step is recorded and the draft is cleared from the explore ref. The
 * session's other explore drafts stay. Nothing is written when the target is taken; files written for a step that
 * then fails are removed again.
 */
export async function makeExploreDraftReal(
  s: Session,
  id: string,
  target: MakeItRealTarget = { to: "draft" },
  opts: { from?: string } = {},
): Promise<MadeReal> {
  const root = s.root;
  // DX-12: an earlier session's explore draft is read from, and cleared on, its own ref; the step is this session's.
  const from = opts.from ?? s.id;
  const found = await readExploreDraft(root, from, id);
  if (!found) throw new ExploreDraftError("not-found", `There is no explore draft "${id}" to make real`);
  const { record } = found;
  const { files, offToken } = snapExploreFiles(root, found.files);
  const writes: Array<{ file: string; data: Uint8Array | string }> = [];
  let made: Pick<MadeReal, "to" | "name" | "page">;
  let summary: string;

  const htmlTake = target.to === "route" ? `${target.take ?? "A"}.html` : "";
  if (target.to === "route" && HTML_TAKE_FILE.test(htmlTake) && files.has(htmlTake)) {
    // DX-14 (#1601): an HTML take goes over the page or shared section it was made from, as written: no imports to
    // re-point, no route to wire. Only while that file is still what the take started from.
    const seed = parentSeedOf(record.intent.references);
    const dest = htmlTakeTarget(root, target.file ?? seed?.file ?? "");
    if (!dest) throw new ExploreDraftError("bad-input", `Explore draft "${id}" has no page or section to go onto`);
    if (seed?.file === dest.file) {
      const now = readFileSync(path.join(root, dest.file));
      if (createHash("sha256").update(now).digest("hex") !== seed.version)
        throw new ExploreDraftError("taken", `${dest.kind === "section" ? `<${dest.name}>` : dest.file} has changed since this explore draft started from it`);
    }
    writes.push({ file: dest.file, data: files.get(htmlTake)! });
    made = { to: "route", page: { file: dest.file, route: record.parent?.route ?? `/${dest.pages[0] ?? dest.file}` } };
    summary =
      dest.kind === "section"
        ? `Make it real: <${dest.name}> on ${dest.pages.length} page${dest.pages.length === 1 ? "" : "s"}`
        : `Make it real: ${id} at ${dest.file}`;
  } else if (target.to === "route") {
    const take = target.take ?? "A";
    const takeFile = `${take}.tsx`;
    if (!TAKE_FILE.test(takeFile) || !files.has(takeFile)) throw new ExploreDraftError("not-found", `Explore draft "${id}" has no take ${take}`);
    const ownStyle = (f: string) => f === `${take}.module.css` || f === `${take}.css`;
    const kitFile = (f: string) => f.startsWith(`${EXPLORE_KIT_FOLDER}/`);
    const otherTake = (f: string) => /^[A-Z]\.(?:tsx|module\.css|css)$/.test(f);
    // A take's thumbnail (`shots/A.png`, DX-15) is for the hand-off, never part of the page.
    const shotFile = (f: string) => /^shots\/[A-Z](?:@phone)?\.png$/.test(f);
    const others = [...files.keys()].filter((f) => !TAKE_FILE.test(f) && !ownStyle(f) && !kitFile(f) && !otherTake(f) && !shotFile(f));
    if (others.length)
      throw new ExploreDraftError("bad-input", `Explore draft "${id}" has more than its takes (${others.join(", ")}); make it real as a draft instead`);
    // A draft that started from a real screen goes back onto it (FR-19, #775): it replaces that screen's file, but
    // only while the file is still what the draft started from.
    const seed = parentSeedOf(record.intent.references);
    const ontoParent =
      !!seed && target.file === undefined && target.route === undefined && record.parent?.route === seed.route && record.parent?.file === seed.file;
    const auto = ontoParent ? { file: seed!.file, route: seed!.route } : promotionTarget(root, id);
    const page = { file: target.file ?? auto.file, route: target.route ?? auto.route };
    if (!validPromotionFile(page.file)) throw new ExploreDraftError("bad-input", `A page can't go at ${JSON.stringify(page.file)}`);
    if (!validPromotionRoute(page.route)) throw new ExploreDraftError("bad-input", `Not a route: ${JSON.stringify(page.route)}`);
    if (ontoParent) {
      const now = existsSync(path.join(root, page.file)) ? readFileSync(path.join(root, page.file)) : undefined;
      if (!now || createHash("sha256").update(now).digest("hex") !== seed!.version)
        throw new ExploreDraftError(
          "taken",
          `The ${page.route} screen has changed since this explore draft started from it, so it can't go onto it. Make it real as a draft instead.`,
        );
    } else if (existsSync(path.join(root, page.file))) throw new ExploreDraftError("taken", `${page.file} already exists`);
    // The take's stylesheet goes beside the page under the page's name. A starter draft's kit goes into the app's
    // source once (P0-12, #656: `src/components/kit/`); a kit file the app already has is kept as it is.
    const moved = new Map<string, string>();
    for (const f of files.keys()) {
      if (ownStyle(f)) {
        const ext = f.endsWith(".module.css") ? ".module.css" : ".css";
        const to = `${page.file.replace(/\.(?:tsx|jsx)$/, "")}${ext}`;
        if (existsSync(path.join(root, to))) throw new ExploreDraftError("taken", `${to} already exists`);
        moved.set(f, to);
        writes.push({ file: to, data: files.get(f)! });
      } else if (kitFile(f)) {
        const to = `${starterKitHome(root)}/${f.slice(EXPLORE_KIT_FOLDER.length + 1)}`;
        moved.set(f, to);
        if (!existsSync(path.join(root, to))) writes.push({ file: to, data: files.get(f)! });
      }
    }
    const from = `${DRAFTS_PATH}/${id}/${takeFile}`;
    const takeCode = files.get(takeFile)!.toString("utf8");
    const own = repointOwnImports(ontoParent ? takeCode.replace(SEED_DEFAULT_EXPORT, "\n") : takeCode, path.posix.dirname(from), moved);
    let code = promotePrototypeSource(own, from, page.file, new Map()).code;
    // DX-11 (#1539): a take explored from the screen pinned to a state writes only that state's branch of the page.
    const state = ontoParent ? record.parent?.state : undefined;
    if (state) {
      const now = readFileSync(path.join(root, page.file), "utf8");
      if (!stateBranchOf(now, state))
        throw new ExploreDraftError(
          "bad-input",
          `Nothing on the ${page.route} screen draws its ${state} state: it comes from the data only, so there is no part of the screen to change. Make it real as a draft instead.`,
        );
      const merged = withStateBranch(now, code, state);
      if (merged === undefined)
        throw new ExploreDraftError(
          "bad-input",
          `This take no longer has a ${state} state of its own, so it can't replace just that part of the ${page.route} screen. Make it real as a draft instead.`,
        );
      code = merged;
    }
    // SR-10: on TanStack file routes the page needs its createFileRoute export, and a hand-kept route tree its entry.
    // (Both are kept as they are when the page has them already, so a state take still changes only its branch.)
    let routed: ReturnType<typeof fileRoutedPage>;
    try {
      routed = fileRoutedPage(root, page.file, page.route, code);
    } catch (e) {
      if (e instanceof PrototypePromotionError) throw new ExploreDraftError("bad-input", e.message);
      throw e;
    }
    writes.push({ file: page.file, data: routed.code }, ...routed.also);
    made = { to: "route", page };
    summary = `Make it real: ${id} at ${page.route}`;
  } else {
    let name: string;
    if (target.name !== undefined) {
      if (!isDraftName(target.name))
        throw new ExploreDraftError("bad-input", `Not a draft name: ${JSON.stringify(target.name)} (use lower-case letters, digits and hyphens)`);
      if (folderHasFiles(draftDir(root, target.name))) throw new ExploreDraftError("taken", `There is already a draft called "${target.name}"`);
      name = target.name;
    } else {
      name = freeName(id, (n) => folderHasFiles(draftDir(root, n)));
    }
    // A take's thumbnail on the ref (DX-15) is named by its letter in the pick, not in this draft: the draft's own
    // shots are taken again once it is in the drafts folder (#305).
    for (const [file, data] of files) if (!file.startsWith("shots/")) writes.push({ file: `${DRAFTS_PATH}/${name}/${file}`, data });
    made = { to: "draft", name };
    summary = `Make it real: ${name}`;
  }

  const written: string[] = [];
  // Files this step changes that were there before (a route tree): put back as they were if the step fails.
  const before = new Map(writes.filter((w) => existsSync(path.join(root, w.file))).map((w) => [w.file, readFileSync(path.join(root, w.file))]));
  const newDir = made.name ? draftDir(root, made.name) : undefined;
  const dirExisted = newDir ? existsSync(newDir) : false;
  try {
    if (made.name) ensureDesignWorkspace(root);
    for (const w of writes) {
      const abs = path.join(root, w.file);
      mkdirSync(path.dirname(abs), { recursive: true });
      await writeFileAtomic(abs, w.data);
      written.push(w.file);
    }
    if (made.name) {
      const takes = [...files.keys()].flatMap((f) => (TAKE_FILE.exec(f)?.[1] ? [{ letter: TAKE_FILE.exec(f)![1]! }] : []));
      recordDraftAsked(root, made.name, { prompt: record.intent.asked, by: record.intent.by, references: record.intent.references, takes });
      // An option that lost a pick comes back as a plain draft: no Rejected status, a note of the pick it lost to.
      if (record.rejected)
        recordDraftTakes(root, made.name, [{ letter: record.rejected.option ?? "A", summary: record.intent.asked, note: lostToNote(record.rejected) }]);
      written.push(`${DRAFTS_PATH}/${made.name}/intent.md`);
      if (draftsLocation(root) === "side-branch") await syncDraftsToSideBranch(root, `inspa: make ${made.name} real`);
    }
    const step = await checkpoint(s, {
      kind: "manual",
      direct: true,
      prompt: record.intent.asked,
      summary,
      ...(record.parent?.route ? { route: record.parent.route } : {}),
    });
    let cleared = true;
    try {
      await deleteExploreDraft(root, from, id);
    } catch {
      cleared = false;
    }
    // Without its note, Undo leaves the draft cleared: a note that can't be written never fails the step. The note
    // sits on the draft's own ref; one from an earlier session's ref names the session whose step holds it.
    if (cleared)
      await noteMadeReal(root, from, { id, step: step.at, createdAt: record.createdAt, ...(from !== s.id ? { session: s.id } : {}) }).catch(() => undefined);
    return { id, ...made, files: [...new Set(written)].sort(), step, cleared, offToken };
  } catch (e) {
    // Leave the project as it was: a new draft folder goes, a page file written here goes.
    if (newDir && !dirExisted) rmSync(newDir, { recursive: true, force: true });
    else
      for (const f of written) {
        const was = before.get(f);
        if (was) writeFileSync(path.join(root, f), was);
        else rmSync(path.join(root, f), { force: true });
      }
    throw e;
  }
}

/**
 * Where Make it real `{ to: "route" }` puts a starter draft's kit (P0-12): `src/components/kit` when the app keeps
 * its code in `src/`, else `components/kit`.
 */
export function starterKitHome(root: string): string {
  return existsSync(path.join(root, "src")) ? `src/components/${EXPLORE_KIT_FOLDER}` : `components/${EXPLORE_KIT_FOLDER}`;
}

/**
 * Re-point the imports of a draft's own files that move somewhere else (`moved`: draft-relative file -> root-relative
 * file), written relative to the draft folder `fromDir` again so `promotePrototypeSource` carries them on to the page.
 * An import without its extension (`./kit/Button`) follows the folder it is in.
 */
function repointOwnImports(code: string, fromDir: string, moved: ReadonlyMap<string, string>): string {
  const folders = new Map<string, string>();
  for (const [f, to] of moved) {
    const dir = path.posix.dirname(f);
    if (dir !== ".") folders.set(dir, path.posix.dirname(to));
  }
  const repoint = (spec: string): string => {
    if (!spec.startsWith("./")) return spec;
    const own = path.posix.normalize(spec.slice(2));
    let to = moved.get(own);
    if (!to) {
      const dir = [...folders.keys()].find((d) => own.startsWith(`${d}/`));
      if (dir) to = `${folders.get(dir)}/${own.slice(dir.length + 1)}`;
    }
    if (!to) return spec;
    const rel = path.posix.relative(fromDir, to);
    return rel.startsWith(".") ? rel : `./${rel}`;
  };
  return code
    .replace(/(\b(?:from|import)\s*)(["'])([^"'\n]+)\2/g, (_m, pre: string, q: string, spec: string) => `${pre}${q}${repoint(spec)}${q}`)
    .replace(/(\bimport\(\s*)(["'])([^"'\n]+)\2/g, (_m, pre: string, q: string, spec: string) => `${pre}${q}${repoint(spec)}${q}`);
}

// ---- undoing Make it real -------------------------------------------------

/** One Make it real, noted on the explore ref at `_made/<id>.json`. */
interface MadeNote {
  id: string;
  /** The session step that holds it: its `at`, which stays the same when other steps are dropped. */
  step: string;
  /** The explore draft's `createdAt`, so a later explore draft that took the same id is never touched. */
  createdAt: string;
  /** The session whose step it is, when that isn't the ref's own session (DX-12: made real from an earlier session). */
  session?: string;
}

async function noteMadeReal(root: string, sessionId: string, note: MadeNote): Promise<void> {
  const top = await topOf(root);
  await commitChange(top, exploreRef(sessionId), `inspa explore: made ${note.id} real`, async (env) => {
    await addBlob(top, env, `${EXPLORE_MADE_DIR}/${note.id}.json`, `${JSON.stringify(note, null, 2)}\n`);
    return true;
  });
}

export interface MadeRealReconciled {
  /** Explore drafts put back on the ref because their Make it real step was undone (or dropped). */
  restored: string[];
  /** Explore drafts cleared again because that step was redone. */
  cleared: string[];
}

/**
 * Keep the explore ref in step with History (#656, FR-19): an explore draft whose Make it real step is no longer in
 * the session's past (undone, or dropped) is put back on the ref with {@link restoreExploreDraft}, and cleared again
 * when the step is redone. A step that is gone for good (dropped, or replaced by a new step after an undo) leaves the
 * draft back on the ref, and its note goes. The explore routes call it before they answer, so the canvas never shows
 * a draft both on the ref and in `inspa/drafts/`.
 */
export async function reconcileMadeReal(s: Session): Promise<MadeRealReconciled> {
  const done: MadeRealReconciled = { restored: [], cleared: [] };
  const top = await gitOk(path.resolve(s.root), ["rev-parse", "--show-toplevel"]);
  if (!top) return done;
  await reconcileRef(s, top, s.id, (n) => !n.session || n.session === s.id, done);
  // DX-12: an earlier session's explore draft made real here is noted on that session's ref, naming this session.
  for (const { session } of await listExploreSessions(s.root)) if (session !== s.id) await reconcileRef(s, top, session, (n) => n.session === s.id, done);
  return done;
}

/** {@link reconcileMadeReal} for the notes on one session's explore ref that `mine` says are about session `s`. */
async function reconcileRef(s: Session, top: string, refSession: string, mine: (n: MadeNote) => boolean, done: MadeRealReconciled): Promise<void> {
  const ref = exploreRef(refSession);
  const tip = await tipOf(top, ref);
  if (!tip) return;
  const notes: MadeNote[] = [];
  for (const e of await listTree(top, tip, EXPLORE_MADE_DIR)) {
    try {
      const n = JSON.parse((await blob(top, e.sha)).toString("utf8")) as MadeNote;
      if (typeof n.id === "string" && isDraftName(n.id) && typeof n.step === "string" && mine(n)) notes.push(n);
    } catch {
      /* a note that doesn't parse is skipped */
    }
  }
  if (notes.length === 0) return;
  const present = new Map((await listExploreDrafts(s.root, refSession)).map((r) => [r.id, r]));
  const gone: string[] = [];
  for (const note of notes) {
    const at = s.checkpoints.map((c) => c.at).lastIndexOf(note.step);
    const live = liveSteps(s).includes(at);
    const now = present.get(note.id);
    if (!live && !now) {
      if (await restoreExploreDraft(s.root, refSession, note.id)) done.restored.push(note.id);
    } else if (live && now && now.createdAt === note.createdAt) {
      if (await deleteExploreDraft(s.root, refSession, note.id)) done.cleared.push(note.id);
    }
    if (at < 0) gone.push(note.id);
  }
  if (gone.length)
    await commitChange(top, ref, "inspa explore: forget made", async (env, t) => {
      if (!t) return false;
      const paths = (await listTree(top, t, EXPLORE_MADE_DIR)).map((e) => e.path).filter((p) => gone.some((id) => p === `${EXPLORE_MADE_DIR}/${id}.json`));
      if (!paths.length) return false;
      await git(top, ["update-index", "--force-remove", "-z", "--stdin"], { env, input: `${paths.join("\0")}\0` });
      return true;
    });
}

/** `lost to onboarding (B won): too busy; made real`: what a rejected option's take says once it is made real. */
function lostToNote(r: ExploreRejected): string {
  const won = r.won ? ` (${r.won} won)` : "";
  const why = r.reasons.length ? `: ${r.reasons.join("; ")}` : "";
  return `lost to ${r.pick}${won}${why}; made real`.replace(/\s+/g, " ").replace(/(^|\s)#(?=\s|$)/g, "$1no.");
}

// ---- picking one, with a reason -----------------------------------------

export interface ExplorePickInput {
  /** The pick's name (a draft name, `plans`): its intent record and the losers' `rejected.pick`. */
  name: string;
  /** The explore draft that won. */
  winner: string;
  /** The explore drafts that lost; each keeps its files and gets a Rejected block. */
  losers: readonly string[];
  /** Why the winner won. */
  why?: string;
  /** Why each loser lost, by its id (`plans-a: ["too busy"]`). */
  reasons?: Readonly<Record<string, readonly string[]>>;
  /** Who picked (`Maya`). */
  by?: string;
  /** What the pick was judged on (DX-2, as variant picks and proposals take it): `calm`, `works on phone`. */
  criteria?: readonly string[];
  /** The History step the pick makes (PF-Explore › "It remembers"): kept in the pick's intent so Decisions links to it. */
  step?: { n: number; session?: string };
}

/** The check pass metrics of one option at pick time (DX-2): its on-system share and its off-token count. */
export interface ExplorePickMetric {
  /** The explore draft. */
  id: string;
  /** Its take letter (`B`). */
  option: string;
  /** On-system share, 0 to 1 (RN-12, as `OptionMetrics.onSystem`); absent when the take added no values to score. */
  onSystem?: number;
  /** Off-token values the check pass found. */
  offToken: number;
}

/** `92% on-system · 1 off-token`: one option's metrics as its take note says them. */
export function pickMetricNote(m: Pick<ExplorePickMetric, "onSystem" | "offToken">): string {
  const share = m.onSystem === undefined ? "nothing to score" : `${Math.round(m.onSystem * 100)}% on-system`;
  return `${share} · ${m.offToken} off-token${m.offToken === 1 ? "" : "s"}`;
}

export interface ExplorePicked {
  winner: ExploreDraftRecord;
  rejected: ExploreDraftRecord[];
  /** Each option's check pass metrics at pick time, winner first. */
  metrics: ExplorePickMetric[];
  /** The pick's trail, kept at `_picks/<name>/pick.json` for History's Why view. */
  trail: ExplorePickTrail;
  /** The pick's intent record, kept on the explore ref at `_picks/<name>/intent.md`. */
  intent: IntentRecord;
}

/**
 * The take letter an explore draft stands for: the one its ask names (`make this: ... (take B)`, how "make this" keeps
 * each x3 take as its own one-take draft), else the one take file it holds (`B` for `B.tsx`), else `A`.
 */
function takeLetterOf(record: ExploreDraftRecord): string {
  const named = /\(take ([A-Z])\)$/.exec(record.intent.asked)?.[1];
  if (named) return named;
  const letters = record.files.flatMap((f) => {
    const m = TAKE_FILE.exec(f);
    return m?.[1] ? [m[1]] : [];
  });
  return letters.length === 1 ? letters[0]! : "A";
}

/** The ask without the take it was for: `make this: 3 boxes (take B)` → `make this: 3 boxes`. */
function askedOf(record: ExploreDraftRecord): string {
  return record.intent.asked.replace(/\s*\(take [A-Z]\)$/, "");
}

const oneLineText = (s: string) =>
  s
    .replace(/[\r\n]+/g, " ")
    .replace(/(^|\s)#(?=\s|$)/g, "$1no.")
    .trim();

/**
 * Pick one explore draft over the others, with a reason (#656; master doc › Decisions › "Losing options"): each
 * loser stays on the explore ref, Rejected, with the pick it lost, what won and its reasons (#594's model), and the
 * pick's intent record (every take, the winner and why each lost) is kept beside them at `_picks/<name>/intent.md`.
 * The winner is left as it is, ready for Make it real. Nothing in the working tree or the session changes.
 */
export async function pickExploreDraft(root: string, sessionId: string, input: ExplorePickInput): Promise<ExplorePicked> {
  const ref = exploreRef(sessionId);
  if (!isDraftName(input.name)) throw new ExploreDraftError("bad-input", `Not a draft name: ${JSON.stringify(input.name)}`);
  const losers = [...new Set(input.losers)].filter((id) => id !== input.winner);
  const byId = new Map((await listExploreDrafts(root, sessionId)).map((r) => [r.id, r]));
  const winner = byId.get(input.winner);
  if (!winner) throw new ExploreDraftError("not-found", `There is no explore draft "${input.winner}" to pick`);
  for (const id of losers) if (!byId.has(id)) throw new ExploreDraftError("not-found", `There is no explore draft "${id}" to set aside`);
  const won = takeLetterOf(winner);
  const criteria = (input.criteria ?? []).map(oneLineText).filter(Boolean);
  // DX-2: each option's check pass at pick time (on-system share, off-token count), so the Why view can say what
  // the system thought of every option, the losers' kept on their Rejected block as variant picks keep theirs.
  const metrics: ExplorePickMetric[] = [];
  const scores = new Map<string, OnSystemScore>();
  for (const id of [winner.id, ...losers]) {
    const check = await checkExploreDraft(root, sessionId, id).catch(() => undefined);
    const share = check?.score.share;
    if (check) scores.set(id, check.score);
    metrics.push({
      id,
      option: takeLetterOf(byId.get(id)!),
      ...(share === undefined ? {} : { onSystem: share }),
      offToken: check?.offToken ?? 0,
    });
  }
  const top = await topOf(root);
  const rejected: ExploreDraftRecord[] = [];
  await commitChange(top, ref, `inspa explore: pick ${input.name}`, async (env, tip) => {
    rejected.length = 0;
    const present = await ids(top, tip);
    for (const id of losers) {
      if (!present.has(id)) throw new ExploreDraftError("not-found", `There is no explore draft "${id}" to set aside`);
      const before = byId.get(id)!;
      const reasons = (input.reasons?.[id] ?? []).map(oneLineText).filter(Boolean);
      const score = scores.get(id);
      const next = ExploreDraftRecordSchema.parse({
        ...before,
        rejected: {
          pick: input.name,
          option: takeLetterOf(before),
          won,
          reasons,
          ...(criteria.length ? { criteria } : {}),
          ...(score ? { metrics: { ...(score.share === undefined ? {} : { onSystem: score.share }), score } } : {}),
        },
      });
      await addBlob(top, env, `${id}/${EXPLORE_RECORD_FILE}`, `${JSON.stringify(next, null, 2)}\n`);
      rejected.push(next);
    }
    return true;
  });
  const by = input.by?.trim() ? oneLineText(input.by) : winner.intent.by;
  let record: IntentRecord = {
    draft: input.name,
    references: [...winner.intent.references],
    asked: askedOf(winner),
    takes: [],
    offSystem: [],
    ...(by ? { by } : {}),
  };
  const summary = (r: ExploreDraftRecord) => takeSummary(`${r.id}: ${askedOf(r)}`);
  const takes = [{ letter: won, summary: summary(winner) } as { letter: string; summary: string; note?: string }];
  for (const r of rejected) {
    const letter = r.rejected!.option!;
    if (takes.some((t) => t.letter === letter)) continue;
    const why = r.rejected!.reasons;
    takes.push({ letter, summary: summary(r), note: `rejected${why.length ? `: ${why.join("; ")}` : ""}` });
  }
  for (const t of takes.sort((a, b) => a.letter.localeCompare(b.letter))) record = withTake(record, t);
  const why = input.why ? oneLineText(input.why) : "";
  record = withPick(record, won, why || undefined);
  if (criteria.length) record = withCriteria(record, criteria);
  record = withPickedAt(record, new Date().toISOString());
  if (input.step) record = withPickedStep(record, input.step.n, input.step.session);
  const intent = await writePickIntent(root, sessionId, input.name, record);
  const trail: ExplorePickTrail = {
    name: input.name,
    winner: winner.id,
    option: won,
    ...(why ? { why } : {}),
    criteria,
    losers: rejected.map((r) => ({ id: r.id, option: r.rejected!.option!, reasons: [...r.rejected!.reasons] })),
    metrics,
    ...(intent.by ? { by: intent.by } : {}),
    ...(intent.pickedAt ? { at: intent.pickedAt } : {}),
    ...(input.step ? { step: input.step.n } : {}),
  };
  await commitChange(top, ref, `inspa explore: pick ${input.name} trail`, async (env) => {
    await addBlob(top, env, `${EXPLORE_PICKS_DIR}/${input.name}/${EXPLORE_PICK_TRAIL_FILE}`, `${JSON.stringify(trail, null, 2)}\n`);
    return true;
  });
  return { winner, rejected, metrics, intent, trail };
}

/** The pick's trail beside its intent record: what History's Why view reads (PF-Explore › "It remembers", DX-2). */
export const EXPLORE_PICK_TRAIL_FILE = "pick.json";

/** A pick's trail (DX-2): the criteria, the winner and why, each loser with its reasons, and every option's metrics. */
export interface ExplorePickTrail {
  name: string;
  winner: string;
  option: string;
  why?: string;
  criteria: string[];
  losers: Array<{ id: string; option: string; reasons: string[] }>;
  metrics: ExplorePickMetric[];
  by?: string;
  /** ISO time of the pick. */
  at?: string;
  /** The History step the pick made. */
  step?: number;
}

/** Pick `name`'s trail from the explore ref (the Why view), or undefined when there is none. */
export async function readExplorePickTrail(root: string, sessionId: string, name: string): Promise<ExplorePickTrail | undefined> {
  if (!isDraftName(name)) return undefined;
  const top = await gitOk(path.resolve(root), ["rev-parse", "--show-toplevel"]);
  if (!top) return undefined;
  const tip = await tipOf(top, exploreRef(sessionId));
  if (!tip) return undefined;
  const r = await run(top, ["cat-file", "blob", `${tip}:${EXPLORE_PICKS_DIR}/${name}/${EXPLORE_PICK_TRAIL_FILE}`]);
  if (r.code !== 0) return undefined;
  try {
    return JSON.parse(r.out.toString("utf8")) as ExplorePickTrail;
  } catch {
    return undefined;
  }
}

// ---- changing your mind: bring back, pick instead (DX-9) ----------------

/**
 * The folder of the explore ref that notes each History step that changed explore drafts in place (DX-9: Brought back
 * B, Picked B instead of A): `_steps/<n>.json`, every file the step changed with its text before and after, so undoing
 * the step puts the files back ({@link reconcileExploreSteps}) and a redo puts the change back. Skipped by listing.
 */
export const EXPLORE_STEPS_DIR = "_steps";

/** One step's note: the session step that holds it (its `at`), when it was made, and each file before and after. */
export interface ExploreStepNote {
  step: string;
  made: string;
  files: Record<string, { before: string | null; after: string | null }>;
}

/** What a bring-back or pick-instead would change, worked out before its History step is made. */
export interface ExploreStepPlan {
  /** The pick it changes (`plans`). */
  name: string;
  /** The take it is about (`B`). */
  option: string;
  /** The take that was picked until now (`A`); a pick-instead only. */
  instead?: string;
  /** Each file of the explore ref to write, by its path on the ref, with its new text. */
  files: Record<string, string>;
}

async function blobAt(top: string, tip: string | undefined, file: string): Promise<string | null> {
  if (!tip) return null;
  const r = await run(top, ["cat-file", "blob", `${tip}:${file}`]);
  return r.code === 0 ? r.out.toString("utf8") : null;
}

const recordPath = (id: string) => `${id}/${EXPLORE_RECORD_FILE}`;
const trailPath = (name: string) => `${EXPLORE_PICKS_DIR}/${name}/${EXPLORE_PICK_TRAIL_FILE}`;
const intentPath = (name: string) => `${EXPLORE_PICKS_DIR}/${name}/intent.md`;
const jsonText = (v: unknown) => `${JSON.stringify(v, null, 2)}\n`;

/** A pick's trail as DX-9 keeps it: a loser brought back says so, and a pick made instead names the take it replaced. */
type StepTrail = Omit<ExplorePickTrail, "losers"> & { losers: Array<ExplorePickTrail["losers"][number] & { broughtBack?: boolean }>; instead?: string };

async function trailsOf(top: string, tip: string): Promise<Array<{ name: string; trail: StepTrail }>> {
  const out: Array<{ name: string; trail: StepTrail }> = [];
  for (const e of await listTree(top, tip, EXPLORE_PICKS_DIR)) {
    const [, name, file, ...rest] = e.path.split("/");
    if (!name || file !== EXPLORE_PICK_TRAIL_FILE || rest.length || !isDraftName(name)) continue;
    try {
      out.push({ name, trail: JSON.parse((await blob(top, e.sha)).toString("utf8")) as StepTrail });
    } catch {
      /* a trail that doesn't parse is skipped */
    }
  }
  return out;
}

/** Add `extra` to take `letter`'s note in an intent record's text (`rejected: too busy; brought back`). */
function intentWithNote(text: string | null, letter: string, note: (was: string | undefined) => string | undefined): string | null {
  if (text === null) return null;
  const record = parseIntent(text);
  const takes = record.takes.map((t) => {
    if (t.letter !== letter) return t;
    const next = note(t.note);
    const { note: _drop, ...rest } = t;
    return next ? { ...rest, note: next } : rest;
  });
  return formatIntent({ ...record, takes });
}

/**
 * Plan bringing back explore draft `id`, an option that lost a pick (DX-9; Decisions › Losing options: "kept so you can
 * change your mind"): it becomes a candidate again, its Rejected block goes, and the pick's trail and intent record keep
 * its reasons, marked brought back. Writes nothing: {@link applyExploreStep} does, once the History step is made.
 */
export async function planBringBack(root: string, sessionId: string, id: string): Promise<ExploreStepPlan> {
  const top = await topOf(root);
  const tip = await tipOf(top, exploreRef(sessionId));
  const text = isDraftName(id) ? await blobAt(top, tip, recordPath(id)) : null;
  const record = text === null ? undefined : parseRecord(text);
  if (!record) throw new ExploreDraftError("not-found", `There is no explore draft "${id}" to bring back`);
  if (!record.rejected) throw new ExploreDraftError("bad-input", "That option wasn't set aside, so there is nothing to bring back");
  const name = record.rejected.pick;
  const option = record.rejected.option ?? takeLetterOf(record);
  const { rejected: _gone, ...rest } = record;
  const files: Record<string, string> = { [recordPath(id)]: jsonText(rest) };
  if (isDraftName(name)) {
    const trailText = await blobAt(top, tip, trailPath(name));
    if (trailText !== null) {
      try {
        const trail = JSON.parse(trailText) as StepTrail;
        files[trailPath(name)] = jsonText({ ...trail, losers: trail.losers.map((l) => (l.id === id ? { ...l, broughtBack: true } : l)) });
      } catch {
        /* a trail that doesn't parse is left as it is */
      }
    }
    const intent = intentWithNote(await blobAt(top, tip, intentPath(name)), option, (was) =>
      was && !/brought back$/.test(was) ? `${was}; brought back` : (was ?? "brought back"),
    );
    if (intent !== null) files[intentPath(name)] = intent;
  }
  return { name, option, files };
}

/**
 * Plan picking explore draft `id` instead (DX-9): it must be an option of an explore pick that was brought back. The
 * pick is re-run as one change: `id` wins, the take picked until now becomes a Rejected take with `reasons`, the other
 * losers now lost to `id`, and the pick's trail and intent record say so. Writes nothing (see {@link applyExploreStep}).
 */
export async function planPickInstead(
  root: string,
  sessionId: string,
  id: string,
  input: { why?: string; reasons?: readonly string[]; step?: { n: number; session?: string } } = {},
): Promise<ExploreStepPlan> {
  const top = await topOf(root);
  const tip = await tipOf(top, exploreRef(sessionId));
  const text = isDraftName(id) && tip ? await blobAt(top, tip, recordPath(id)) : null;
  const record = text === null ? undefined : parseRecord(text);
  if (!record || !tip) throw new ExploreDraftError("not-found", `There is no explore draft "${id}" to pick`);
  if (record.rejected) throw new ExploreDraftError("bad-input", "Bring that option back before you pick it");
  const found = (await trailsOf(top, tip)).find(({ trail }) => trail.losers.some((l) => l.id === id));
  if (!found) throw new ExploreDraftError("not-found", "That option isn't part of a pick you made, so there is nothing to pick it instead of");
  const { name, trail } = found;
  const oldText = await blobAt(top, tip, recordPath(trail.winner));
  const old = oldText === null ? undefined : parseRecord(oldText);
  if (!old) throw new ExploreDraftError("not-found", "The option picked before is gone, so pick this one with Pick");
  const won = takeLetterOf(record);
  const was = trail.option;
  const reasons = (input.reasons ?? []).map(oneLineText).filter(Boolean);
  const why = input.why ? oneLineText(input.why) : "";
  const files: Record<string, string> = {};
  files[recordPath(old.id)] = jsonText({
    ...old,
    rejected: { pick: name, option: was, won, reasons, ...(trail.criteria.length ? { criteria: trail.criteria } : {}) },
  });
  // The other losers of the pick now lost to the take picked instead.
  for (const l of trail.losers) {
    if (l.id === id) continue;
    const t = await blobAt(top, tip, recordPath(l.id));
    const r = t === null ? undefined : parseRecord(t);
    if (r?.rejected?.pick === name && r.rejected.won !== won) files[recordPath(l.id)] = jsonText({ ...r, rejected: { ...r.rejected, won } });
  }
  const next: StepTrail = {
    ...trail,
    winner: id,
    option: won,
    instead: was,
    losers: [{ id: old.id, option: was, reasons }, ...trail.losers.filter((l) => l.id !== id).map(({ broughtBack: _b, ...l }) => l)],
    at: new Date().toISOString(),
  };
  if (why) next.why = why;
  else delete next.why;
  files[trailPath(name)] = jsonText(next);
  const intentText = await blobAt(top, tip, intentPath(name));
  if (intentText !== null) {
    let intent = parseIntent(intentText);
    if (intent.takes.some((t) => t.letter === won)) {
      intent = withPick(intent, won, why || undefined);
      intent = {
        ...intent,
        takes: intent.takes.map((t) =>
          t.letter === was ? { ...t, note: `rejected${reasons.length ? `: ${reasons.join("; ")}` : ""}; picked ${won} instead` } : t,
        ),
      };
      intent = withPickedAt(intent, next.at!);
      // History's Why view hangs on the step that made the pick: now the "Picked B instead of A" step (undo puts A's back).
      if (input.step) intent = withPickedStep(intent, input.step.n, input.step.session);
      files[intentPath(name)] = formatIntent(intent);
    }
  }
  return { name, option: won, instead: was, files };
}

/**
 * Write a plan's files to the explore ref and note them against History step `step` (its `at`), in ONE change, so
 * {@link reconcileExploreSteps} can take them back when the step is undone. The working tree is never touched.
 */
export async function applyExploreStep(root: string, sessionId: string, step: string, files: Readonly<Record<string, string>>): Promise<void> {
  const top = await topOf(root);
  const made = new Date().toISOString();
  await commitChange(top, exploreRef(sessionId), `inspa explore: step ${step}`, async (env, tip) => {
    const note: ExploreStepNote = { step, made, files: {} };
    for (const [file, after] of Object.entries(files)) {
      const before = await blobAt(top, tip, file);
      if (before === after) continue;
      note.files[file] = { before, after };
      await addBlob(top, env, file, after);
    }
    if (!Object.keys(note.files).length) return false;
    await addBlob(top, env, `${EXPLORE_STEPS_DIR}/${createHash("sha256").update(`${step}\0${made}`).digest("hex").slice(0, 16)}.json`, jsonText(note));
    return true;
  });
}

/**
 * Keep the explore ref in step with History for DX-9's steps, as {@link reconcileMadeReal} does for Make it real: a
 * step that is undone (or dropped by a new step after an undo) has its files put back as they were before it, and a
 * redone one has them as it left them. A file changed since by something else (thrown away, picked again) is left
 * alone. Returns true when it changed the ref.
 */
export async function reconcileExploreSteps(s: Session): Promise<boolean> {
  const top = await gitOk(path.resolve(s.root), ["rev-parse", "--show-toplevel"]);
  if (!top) return false;
  const ref = exploreRef(s.id);
  const tip = await tipOf(top, ref);
  if (!tip) return false;
  const notes: Array<ExploreStepNote & { path: string; state: "live" | "undone" | "gone" }> = [];
  for (const e of await listTree(top, tip, EXPLORE_STEPS_DIR)) {
    try {
      const n = JSON.parse((await blob(top, e.sha)).toString("utf8")) as ExploreStepNote;
      if (typeof n.step !== "string" || !n.files || typeof n.files !== "object") continue;
      const at = s.checkpoints.map((c) => c.at).lastIndexOf(n.step);
      notes.push({ ...n, path: e.path, state: at < 0 ? "gone" : at === 0 || liveSteps(s).includes(at) ? "live" : "undone" });
    } catch {
      /* a note that doesn't parse is skipped */
    }
  }
  if (!notes.length) return false;
  notes.sort((a, b) => a.made.localeCompare(b.made));
  // Each file as History says it should be: the last live step's after, unless an undone (or dropped) step came later.
  const want = new Map<string, { text: string | null; known: Set<string | null>; absent?: boolean }>();
  const undoneSeen = new Set<string>();
  for (const n of notes) {
    for (const [file, { before, after }] of Object.entries(n.files)) {
      const w = want.get(file) ?? { text: null, known: new Set<string | null>() };
      w.known.add(before).add(after);
      // A step that added or removed the file (#1597: Pick it instead on a ×3 pick keeps the old winner as a draft and
      // removes the one it picked) may add or remove it again on undo and redo; any other missing file is left alone.
      if (before === null || after === null) w.absent = true;
      if (n.state === "live") w.text = after;
      else if (n.state === "gone") w.text = before;
      else if (!undoneSeen.has(file)) {
        w.text = before;
        undoneSeen.add(file);
      }
      want.set(file, w);
    }
  }
  const gone = notes.filter((n) => n.state === "gone").map((n) => n.path);
  const changed = await commitChange(top, ref, "inspa explore: follow History", async (env, t) => {
    let any = false;
    for (const [file, w] of want) {
      const now = await blobAt(top, t, file);
      if (now === w.text || !w.known.has(now) || (now === null && !w.absent)) continue;
      if (w.text === null) await git(top, ["update-index", "--force-remove", "--", file], { env });
      else await addBlob(top, env, file, w.text);
      any = true;
    }
    if (gone.length) {
      await git(top, ["update-index", "--force-remove", "-z", "--stdin"], { env, input: `${gone.join("\0")}\0` });
      any = true;
    }
    return any;
  });
  return changed !== undefined && changed !== tip;
}

// ---- the pick in a hand-off (DX-15) ---------------------------------------

/** One take's thumbnail a hand-off pushes with its screenshots: its file name there and the file on disk. */
export interface PickHandoffShot {
  /** The pick it belongs to. */
  pick: string;
  /** The take letter (`B`). */
  option: string;
  /** File name among the hand-off's screenshots: `explored-<pick>-<letter>.png`. */
  name: string;
  /** Absolute path of the PNG, written under the caller's `shotsDir`. */
  file: string;
}

/** What a hand-off says about the explore picks it makes real (DX-15, PF-Explore › Decide, Make it real). */
export interface PickHandoffSummary {
  /** The picks whose winner the hand-off's steps made real, oldest pick first. */
  trails: ExplorePickTrail[];
  /** Each take's thumbnail that could be found (only when `shotsDir` was given). */
  shots: PickHandoffShot[];
  /**
   * The "## Explored" section, markdown lines, designer text made safe. `image(name, alt)` turns a pushed thumbnail
   * into an image; a take whose thumbnail it can't show (undefined, or no thumbnail at all) gets none, and a section
   * with no image at all says so in one plain sentence. Never links into inspa.
   */
  section(image?: (name: string, alt: string) => string | undefined): string[];
}

/** File name a take's thumbnail gets among a hand-off's screenshots. */
export function pickShotName(pick: string, option: string): string {
  return `explored-${pick}-${option}.png`;
}

/** Where a take keeps its thumbnail inside its explore draft, by the drafts folder's convention (`shots/A.png`, #305). */
const takeShotPath = (id: string, option: string) => `${id}/shots/${option}.png`;

/**
 * The explore picks a hand-off contains, for its PR body and the Create PR sheet (DX-15): `made` are the `at` of the
 * steps the hand-off holds; a step that made an explore pick's winner real (noted on the explore ref at `_made/`) brings
 * that pick's trail: every take, the one picked, the criteria, the reasons and the metrics. Ordinary edits bring
 * nothing, so with no such step `trails` is empty and `section()` is `[]`. With `shotsDir`, each take's thumbnail kept
 * on the explore ref (the winner's from before Make it real cleared it) is written there to be pushed with the hand-off's
 * screenshots. Reads only; never throws for a project without explore drafts.
 */
export async function pickSummaryForHandoff(
  root: string,
  sessionId: string,
  made: readonly string[],
  opts: { shotsDir?: string } = {},
): Promise<PickHandoffSummary> {
  const none: PickHandoffSummary = { trails: [], shots: [], section: () => [] };
  if (!made.length || !SESSION_ID.test(sessionId)) return none;
  const top = await gitOk(path.resolve(root), ["rev-parse", "--show-toplevel"]);
  if (!top) return none;
  const tip = await tipOf(top, exploreRef(sessionId));
  if (!tip) return none;
  const list = async (dir: string) =>
    ((await gitOk(top, ["ls-tree", "--name-only", `${tip}:${dir}`])) ?? "").split("\n").filter((n) => n && !n.startsWith("."));
  const blob = async (rev: string, file: string) => {
    const r = await run(top, ["cat-file", "blob", `${rev}:${file}`]);
    return r.code === 0 ? r.out : undefined;
  };
  const steps = new Set(made);
  const madeIds = new Set<string>();
  for (const f of await list(EXPLORE_MADE_DIR)) {
    try {
      const note = JSON.parse((await blob(tip, `${EXPLORE_MADE_DIR}/${f}`))?.toString("utf8") ?? "") as Partial<MadeNote>;
      if (typeof note.id === "string" && typeof note.step === "string" && steps.has(note.step)) madeIds.add(note.id);
    } catch {
      // A note that can't be read names no pick.
    }
  }
  if (!madeIds.size) return none;
  const trails: ExplorePickTrail[] = [];
  for (const name of await list(EXPLORE_PICKS_DIR)) {
    const trail = await readExplorePickTrail(root, sessionId, name);
    if (trail && madeIds.has(trail.winner)) trails.push(trail);
  }
  if (!trails.length) return none;
  trails.sort((a, b) => (a.at ?? "").localeCompare(b.at ?? "") || a.name.localeCompare(b.name));

  const shots: PickHandoffShot[] = [];
  if (opts.shotsDir) {
    for (const t of trails) {
      for (const o of [{ id: t.winner, option: t.option }, ...t.losers]) {
        if (!isDraftName(o.id) || !/^[A-Z]$/.test(o.option)) continue;
        const at = takeShotPath(o.id, o.option);
        // The winner left the ref's tip at Make it real: its thumbnail is in the commit before the one that cleared it.
        let data = await blob(tip, at);
        if (!data) {
          const cleared = await gitOk(top, ["rev-list", "-n", "1", tip, "--", `${o.id}/`]);
          if (cleared) data = await blob(`${cleared}^`, at);
        }
        if (!data?.length) continue;
        const name = pickShotName(t.name, o.option);
        const file = path.join(opts.shotsDir, name);
        await mkdir(opts.shotsDir, { recursive: true });
        await writeFile(file, data);
        shots.push({ pick: t.name, option: o.option, name, file });
      }
    }
  }

  const text = (s: string, max = 300) => safeText(clipText(oneLineText(s), max));
  const section = (image?: (name: string, alt: string) => string | undefined): string[] => {
    const lines = ["## Explored", ""];
    let shown = 0;
    for (const t of trails) {
      const options = [{ id: t.winner, option: t.option, reasons: [] as string[] }, ...t.losers].sort((a, b) => a.option.localeCompare(b.option));
      const metric = new Map(t.metrics.map((m) => [m.id, m]));
      if (trails.length > 1) lines.push(`### ${text(t.name, 80)}`, "");
      lines.push(`${plural(options.length, "take")} explored; **${t.option}** was picked${t.by ? ` by ${text(t.by, 80)}` : ""} and made real.`, "");
      const cells = options.map((o) => {
        const shot = shots.find((s) => s.pick === t.name && s.option === o.option);
        const img = shot && image ? image(shot.name, `take ${o.option}`) : undefined;
        if (img) shown++;
        return img ?? "_no picture_";
      });
      if (cells.some((c) => c !== "_no picture_")) {
        lines.push(`| ${options.map((o) => (o.id === t.winner ? `**${o.option} (picked)**` : o.option)).join(" | ")} |`);
        lines.push(`| ${options.map(() => "---").join(" | ")} |`);
        lines.push(`| ${cells.join(" | ")} |`, "");
      }
      if (t.criteria.length) lines.push(`- **Criteria:** ${t.criteria.map((c) => text(c, 120)).join(", ")}`);
      lines.push(`- **Picked ${t.option}:** ${t.why ? text(t.why) : "_no reason given_"}`);
      for (const l of t.losers)
        lines.push(`- **${l.option} not picked:** ${l.reasons.length ? l.reasons.map((r) => text(r)).join("; ") : "_no reason given_"}`);
      const won = metric.get(t.winner);
      if (won) {
        const others = options.filter((o) => o.id !== t.winner && metric.has(o.id)).map((o) => `${o.option} ${pickMetricNote(metric.get(o.id)!)}`);
        lines.push(`- **Metric:** ${t.option} ${pickMetricNote(won)}${others.length ? ` (${others.join("; ")})` : ""}`);
      }
      lines.push("");
    }
    if (!shown) lines.splice(2, 0, "_Pictures of the takes couldn't be attached to this hand-off._", "");
    return lines;
  };
  return { trails, shots, section };
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

// ---- take thumbnails for the hand-off (DX-15, part 2) --------------------

/** The pick whose winner is explore draft `id`, newest first when there are several; undefined when it wasn't picked. */
export async function pickTrailOfWinner(root: string, sessionId: string, id: string): Promise<ExplorePickTrail | undefined> {
  if (!isDraftName(id) || !SESSION_ID.test(sessionId)) return undefined;
  const top = await gitOk(path.resolve(root), ["rev-parse", "--show-toplevel"]);
  if (!top) return undefined;
  const tip = await tipOf(top, exploreRef(sessionId));
  if (!tip) return undefined;
  const names = ((await gitOk(top, ["ls-tree", "--name-only", `${tip}:${EXPLORE_PICKS_DIR}`])) ?? "").split("\n").filter((n) => n && !n.startsWith("."));
  let found: ExplorePickTrail | undefined;
  for (const name of names) {
    const trail = await readExplorePickTrail(root, sessionId, name);
    if (trail?.winner === id && (!found || (trail.at ?? "") > (found.at ?? ""))) found = trail;
  }
  return found;
}

/**
 * Keep take `option`'s thumbnail inside explore draft `id` on the explore ref, at `<id>/shots/<option>.png` (the drafts
 * folder's convention, #305), for {@link pickSummaryForHandoff} to push with a hand-off's screenshots. The draft's record
 * and file list stay as they are: a thumbnail is never one of its files. False when the session has no such draft.
 */
export async function writeExploreTakeShot(root: string, sessionId: string, id: string, option: string, png: Uint8Array): Promise<boolean> {
  if (!isDraftName(id) || !/^[A-Z]$/.test(option) || !png.length) return false;
  const top = await topOf(root);
  let wrote = false;
  await commitChange(top, exploreRef(sessionId), `inspa explore: thumbnail of ${id} ${option}`, async (env, tip) => {
    wrote = false;
    if (!tip) return false;
    const has = (await listTree(top, tip, id)).some((e) => e.path === `${id}/${EXPLORE_RECORD_FILE}`);
    if (!has) return false;
    await addBlob(top, env, takeShotPath(id, option), png);
    wrote = true;
    return true;
  });
  return wrote;
}
