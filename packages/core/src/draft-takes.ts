/**
 * A draft's takes (#138): the master doc's `inspa/drafts/welcome/A.tsx B.tsx C.tsx`. A screen
 * draft starts with take A (+ New screen writes `A.tsx`); asking for more takes (×3) writes `B.tsx`,
 * `C.tsx`, ... beside it in the same folder. Picking one is recorded in the draft's `intent.md`
 * (`status: picked B`, through `draft-intent.ts`), and the other takes stay in the folder: drafts are
 * kept, not deleted.
 *
 * Take letters run from A to Z, one capital letter each, and a take's file is `<letter>.tsx`. A
 * component proposal's file (`StatCardDense.tsx`) is never a take: proposal names are longer than one
 * letter (#28).
 */
import { readdirSync, type Dirent } from "node:fs";
import { DRAFTS_PATH, draftDir, isDraftName } from "./design-workspace.js";
import { parseIntent, pickedTake, readIntent, withPick, withTake, writeIntent, type IntentRecord } from "./draft-intent.js";

/** The letters a take can have, in order. */
export const TAKE_LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
/** Most takes one draft holds (A to Z). */
export const MAX_TAKES = TAKE_LETTERS.length;

const TAKE = /^[A-Z]$/;
const TAKE_FILE = /^([A-Z])\.tsx$/;

/** Why a take could not be made or picked. `full`: the draft has take Z already. `no-take`: no such take to pick. */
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
 * The file of take `letter` of draft `name`, root-relative with `/`: `inspa/drafts/<name>/<letter>.tsx`.
 * Throws on a bad draft name or letter, so the path can never leave the draft's folder.
 */
export function takeFile(name: string, letter: string): string {
  if (!isDraftName(name)) throw new Error(`Not a draft name: ${JSON.stringify(name)} (use lower-case letters, digits and hyphens)`);
  if (!isTakeLetter(letter)) throw new Error(`Not a take letter: ${JSON.stringify(letter)} (use one capital letter, A to Z)`);
  return `${DRAFTS_PATH}/${name}/${letter}.tsx`;
}

/**
 * The letters of draft `name`'s takes, in order (`["A", "B", "C"]`): every `<letter>.tsx` in its
 * folder. Empty when the folder does not exist. Throws on a bad name.
 */
export function draftTakes(root: string, name: string): string[] {
  let entries: Dirent[];
  try {
    entries = readdirSync(draftDir(root, name), { withFileTypes: true });
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return [];
    throw e;
  }
  return entries
    .filter((d) => d.isFile())
    .map((d) => TAKE_FILE.exec(d.name)?.[1])
    .filter((l): l is string => l !== undefined)
    .sort();
}

/**
 * The letter the next take of draft `name` gets: the one after its last take, so a gap left by a
 * take deleted by hand is not filled (a letter names one take for good, as `intent.md` records it).
 * `A` for a draft with no takes. Throws a {@link DraftTakeError} (`full`) when the last take is Z.
 */
export function nextTakeLetter(root: string, name: string): string {
  const takes = draftTakes(root, name);
  if (takes.length === 0) return TAKE_LETTERS[0]!;
  const next = TAKE_LETTERS.indexOf(takes[takes.length - 1]!) + 1;
  if (next >= MAX_TAKES) throw new DraftTakeError("full", `Draft ${name} already has take Z, its last: a draft holds at most ${MAX_TAKES} takes`);
  return TAKE_LETTERS[next]!;
}

/**
 * The letters the next `count` takes of draft `name` get, in order: ×3 on a one-take draft asks for
 * two more, `["B", "C"]`. Throws a {@link DraftTakeError} (`full`) when they would go past Z, so a
 * caller can refuse before it writes anything.
 */
export function nextTakeLetters(root: string, name: string, count: number): string[] {
  if (!Number.isInteger(count) || count < 0) throw new Error(`Not a take count: ${JSON.stringify(count)}`);
  if (count === 0) return [];
  const first = TAKE_LETTERS.indexOf(nextTakeLetter(root, name));
  if (first + count > MAX_TAKES) {
    throw new DraftTakeError("full", `Draft ${name} has room for ${MAX_TAKES - first} more takes (up to Z), not ${count}`);
  }
  return [...TAKE_LETTERS.slice(first, first + count)];
}

/** The letter of draft `name`'s picked take (`intent.md` `status: picked B`), or undefined when none is picked. */
export function draftPick(root: string, name: string): string | undefined {
  const record = readIntent(root, name);
  return record ? pickedTake(record) : undefined;
}

/**
 * Pick take `letter` of draft `name`: its `intent.md` gets `status: picked <letter>` and the take's
 * line under `## Takes` the note `picked` (or `picked, <why>`), and an earlier pick's note goes. The
 * file is created when the draft has none, and a take with no line yet gets one. The takes' files
 * are left as they are: a pick never deletes the other takes.
 *
 * Throws a {@link DraftTakeError} (`no-take`) when the draft has no `<letter>.tsx`. Returns the
 * record as written.
 */
export function pickTake(root: string, name: string, letter: string, why?: string): IntentRecord {
  if (!isTakeLetter(letter)) throw new Error(`Not a take letter: ${JSON.stringify(letter)} (use one capital letter, A to Z)`);
  if (!draftTakes(root, name).includes(letter)) {
    throw new DraftTakeError("no-take", `Draft ${name} has no take ${letter} (no ${takeFile(name, letter)})`);
  }
  let record = readIntent(root, name) ?? { ...parseIntent(""), draft: name };
  if (!record.takes.some((t) => t.letter === letter)) record = withTake(record, { letter, summary: "" });
  return writeIntent(root, name, withPick(record, letter, why));
}
