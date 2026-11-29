/**
 * A draft's takes (#138): the master doc's `inspa/drafts/welcome/A.tsx B.tsx C.tsx`. This module is
 * the one take model every drafts caller uses: + New screen and "more takes" (×3 on a screen draft)
 * here, flow-level options' rejected takes (`draft-options.ts`, #232) and the canvas.
 *
 * A take has a letter, A to Z. Draft `name` has take `L` when any of these is true:
 *
 * - `inspa/drafts/<name>/L.tsx` is a file: a screen take (+ New screen writes `A.tsx`, more takes
 *   write `B.tsx`, `C.tsx` beside it);
 * - `inspa/drafts/<name>/L/` is a folder: a flow take, the files a ×3 option changed (#232);
 * - the draft's `intent.md` has a `## Takes` line for `L`, so a take whose files were deleted by
 *   hand keeps its letter while the record names it.
 *
 * A new take gets the first letter no take of the draft has ({@link nextTakeLetter}): a letter is
 * reused only once nothing (no file, no folder, no `intent.md` line) names it any more.
 *
 * Picking one ({@link pickTake}) is recorded in `intent.md` by `draft-record.ts`'s
 * `recordDraftPick` (`status: picked B`, the others marked `rejected`), and every take stays in the
 * folder: drafts are kept, not deleted. A component proposal's file (`StatCardDense.tsx`) is never
 * a take: proposal names are longer than one letter (#28).
 */
import { readdirSync, type Dirent } from "node:fs";
import { DRAFTS_PATH, draftDir, isDraftName } from "./design-workspace.js";
import { pickedTake, readIntent, type IntentRecord } from "./draft-intent.js";
import { recordDraftPick, recordDraftTakes, type DraftPickReasons } from "./draft-record.js";

/** The letters a take can have, in order. */
export const TAKE_LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
/** Most takes one draft holds (A to Z). */
export const MAX_TAKES = TAKE_LETTERS.length;

const TAKE = /^[A-Z]$/;
const TAKE_FILE = /^([A-Z])\.tsx$/;

/** Why a take could not be made or picked. `full`: no free letter is left. `no-take`: no such take to pick. */
export class DraftTakeError extends Error {
  constructor(
    readonly code: "full" | "no-take",
    message: string,
  ) {
    super(message);
    this.name = "DraftTakeError";
  }
}

/** True when `v` is a take letter: one capital letter, A to Z. */
export function isTakeLetter(v: unknown): v is string {
  return typeof v === "string" && TAKE.test(v);
}

/**
 * The file of screen take `letter` of draft `name`, root-relative with `/`: `inspa/drafts/<name>/<letter>.tsx`.
 * Throws on a bad draft name or letter, so the path can never leave the draft's folder.
 */
export function takeFile(name: string, letter: string): string {
  if (!isDraftName(name)) throw new Error(`Not a draft name: ${JSON.stringify(name)} (use lower-case letters, digits and hyphens)`);
  if (!isTakeLetter(letter)) throw new Error(`Not a take letter: ${JSON.stringify(letter)} (use one capital letter, A to Z)`);
  return `${DRAFTS_PATH}/${name}/${letter}.tsx`;
}

/**
 * The letters of draft `name`'s takes, in order (`["A", "B", "C"]`): every `<L>.tsx` file and `<L>/`
 * folder in its folder, and every letter its `intent.md` lists (none when it can't be read). Empty
 * for a draft with none of these. Throws on a bad name.
 */
export function draftTakes(root: string, name: string): string[] {
  const letters = new Set(takesOnDisk(root, name));
  let listed: IntentRecord["takes"] = [];
  try {
    listed = readIntent(root, name)?.takes ?? [];
  } catch {
    // An unreadable intent.md (a folder, no permission) names no takes; the files on disk still count, so shots never fail on it (#305).
  }
  for (const t of listed) if (isTakeLetter(t.letter)) letters.add(t.letter);
  return [...letters].sort();
}

/**
 * The first `count` letters none of `taken` is, in order: the letters new takes get. Throws a
 * {@link DraftTakeError} (`full`) when fewer are free, so a caller can refuse before it writes.
 */
export function freeTakeLetters(taken: Iterable<string>, count: number): string[] {
  if (!Number.isInteger(count) || count < 0) throw new Error(`Not a take count: ${JSON.stringify(count)}`);
  const used = new Set(taken);
  const free = [...TAKE_LETTERS].filter((l) => !used.has(l));
  if (free.length < count) {
    throw new DraftTakeError("full", `No room for ${count} more take${count === 1 ? "" : "s"}: ${free.length} of ${MAX_TAKES} take letters (A to Z) are free`);
  }
  return free.slice(0, count);
}

/**
 * The letter draft `name`'s next take gets: the first one no take of the draft has (see
 * {@link draftTakes}). `A` for a new draft. Throws a {@link DraftTakeError} (`full`) when A to Z
 * are all taken.
 */
export function nextTakeLetter(root: string, name: string): string {
  return nextTakeLetters(root, name, 1)[0]!;
}

/**
 * The letters the next `count` takes of draft `name` get, in order: ×3 on a one-take draft asks for
 * two more, `["B", "C"]`. Throws a {@link DraftTakeError} (`full`) when fewer letters are free, so
 * a caller can refuse before it writes anything.
 */
export function nextTakeLetters(root: string, name: string, count: number): string[] {
  if (!Number.isInteger(count) || count < 0) throw new Error(`Not a take count: ${JSON.stringify(count)}`);
  try {
    return freeTakeLetters(draftTakes(root, name), count);
  } catch (e) {
    if (e instanceof DraftTakeError) throw new DraftTakeError("full", `Draft ${name}: ${e.message}`);
    throw e;
  }
}

/** The letter of draft `name`'s picked take (`intent.md` `status: picked B`), or undefined when none is picked. */
export function draftPick(root: string, name: string): string | undefined {
  const record = readIntent(root, name);
  return record ? pickedTake(record) : undefined;
}

/**
 * Pick take `letter` of draft `name`. The take must be on disk (`<letter>.tsx` or `<letter>/`);
 * the pick is written by `recordDraftPick`: `status: picked <letter>`, its note `picked` (or
 * `picked, <why>`), and every other take marked `rejected` (with its reason from
 * `reasons.rejected`). Every take on disk gets a `## Takes` line first if it has none, so the
 * record lists them all. No take's files are touched: a pick never deletes the other takes.
 *
 * Throws a {@link DraftTakeError} (`no-take`) when the draft has no such take on disk, and writes
 * nothing. Returns the record as written.
 */
export function pickTake(root: string, name: string, letter: string, reasons: DraftPickReasons = {}): IntentRecord {
  if (!isTakeLetter(letter)) throw new Error(`Not a take letter: ${JSON.stringify(letter)} (use one capital letter, A to Z)`);
  const onDisk = takesOnDisk(root, name);
  if (!onDisk.includes(letter)) {
    throw new DraftTakeError("no-take", `Draft ${name} has no take ${letter} (no ${takeFile(name, letter)} or ${DRAFTS_PATH}/${name}/${letter}/)`);
  }
  const listed = new Set(readIntent(root, name)?.takes.map((t) => t.letter) ?? []);
  const unlisted = onDisk.filter((l) => !listed.has(l));
  if (unlisted.length > 0)
    recordDraftTakes(
      root,
      name,
      unlisted.map((l) => ({ letter: l, summary: "" })),
    );
  return recordDraftPick(root, name, letter, reasons);
}

/** The letters of draft `name`'s takes on disk: `<L>.tsx` files and `<L>/` folders, in order. Throws on a bad name. */
function takesOnDisk(root: string, name: string): string[] {
  let entries: Dirent[];
  try {
    entries = readdirSync(draftDir(root, name), { withFileTypes: true });
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return [];
    throw e;
  }
  const letters = new Set<string>();
  for (const d of entries) {
    const letter = d.isFile() ? TAKE_FILE.exec(d.name)?.[1] : d.isDirectory() && TAKE.test(d.name) ? d.name : undefined;
    if (letter) letters.add(letter);
  }
  return [...letters].sort();
}
