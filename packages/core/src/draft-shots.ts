/**
 * Draft shots (#305): every draft folder carries `shots/`, one screenshot per take, so reviewers,
 * Cloud and later agents can see a draft without running it (master doc › MODE-Drafts › "The drafts
 * folder, committed with the project": `shots/  # a screenshot per take, for reviewers and agents`).
 *
 * Naming (recorded in docs/drafts.md › `shots/`): take `A` (`inspa/drafts/<name>/A.tsx`) is shot to
 * `inspa/drafts/<name>/shots/A.png` at desktop width ({@link DRAFT_SHOT_VIEWPORT}); a phone frame,
 * when a draft has one, to `shots/A@phone.png`.
 *
 * A shot is stale when it is missing or older than its take's file ({@link staleShots}). Shots are
 * taken through the shared {@link Screenshotter} (the screenshot browser), one take at a time, after
 * a take is written or picked, and never block the run: no screenshot browser, or any failure,
 * leaves them stale and is reported back as `skipped`, never thrown ({@link writeDraftShots}).
 */
import { existsSync, mkdirSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { DRAFT_SHOTS_DIR, DRAFTS_PATH, draftDir, isDraftName } from "./design-workspace.js";
import { formatIntent, readIntent, withTakeShot, writeIntent } from "./draft-intent.js";
// One take-letter rule for every drafts module (draft-takes.ts, #138), public from there.
import { isTakeLetter } from "./draft-takes.js";
import type { Screenshotter } from "./handoff.js";
import { shortError } from "./screenshot-browser.js";

/** The desktop frame every take is shot at. */
export const DRAFT_SHOT_VIEWPORT = { width: 1280, height: 800 } as const;

/** Which frame a shot shows: desktop (no suffix) or phone (`@phone`). */
export type DraftShotSize = "desktop" | "phone";

/** A take's code file in the draft folder: `A.tsx`, `B.tsx`, … */
const TAKE_FILE = /^([A-Z])\.tsx$/;

/** A shot's file name in `shots/`: `A.png`, or `A@phone.png` for the phone frame. Throws on a bad letter. */
export function shotFileName(letter: string, size: DraftShotSize = "desktop"): string {
  if (!isTakeLetter(letter)) throw new Error(`Not a take letter: ${JSON.stringify(letter)} (use A to Z)`);
  return size === "phone" ? `${letter}@phone.png` : `${letter}.png`;
}

/**
 * Where take `letter` of draft `name` is shot, root-relative with `/` separators:
 * `inspa/drafts/<name>/shots/<letter>.png` (`<letter>@phone.png` for the phone frame).
 * Throws on a name that isn't a draft name or a letter that isn't a take's.
 */
export function draftShotPath(name: string, letter: string, size: DraftShotSize = "desktop"): string {
  if (!isDraftName(name)) throw new Error(`Not a draft name: ${JSON.stringify(name)} (use lower-case letters, digits and hyphens)`);
  return `${DRAFTS_PATH}/${name}/${DRAFT_SHOTS_DIR}/${shotFileName(letter, size)}`;
}

/** The take letters of draft `name` in the working tree (its `<Letter>.tsx` files), sorted. Empty when there's no folder. */
export function draftTakeLetters(root: string, name: string): string[] {
  let names: string[];
  try {
    names = readdirSync(draftDir(root, name));
  } catch {
    return [];
  }
  return names
    .map((n) => TAKE_FILE.exec(n)?.[1])
    .filter((l): l is string => !!l)
    .sort();
}

function mtime(file: string): number | undefined {
  try {
    return statSync(file).mtimeMs;
  } catch {
    return undefined;
  }
}

/**
 * The takes of draft `name` whose desktop shot is missing or older than the take's file, sorted.
 * `letters` limits the check to those takes (ones without a file are left out).
 */
export function staleShots(root: string, name: string, letters?: readonly string[]): string[] {
  const dir = draftDir(root, name);
  const takes = draftTakeLetters(root, name).filter((l) => !letters || letters.includes(l));
  return takes.filter((letter) => {
    const take = mtime(path.join(dir, `${letter}.tsx`));
    const shot = mtime(path.join(path.resolve(root), draftShotPath(name, letter)));
    return take !== undefined && (shot === undefined || shot < take);
  });
}

export interface WriteDraftShotsOptions {
  /** Project root (where `inspa/` is). */
  root: string;
  /** The draft's name (its folder). */
  name: string;
  /** Only these takes (default: every take). Fresh shots are never retaken. */
  letters?: readonly string[];
  /** The hidden harness URL a take is served at, e.g. `http://localhost:5173/__inspa/proto/<name>` for `A`. Undefined = take not served: skipped. */
  takeUrl: (letter: string) => string | undefined;
  /** Takes the screenshots (the handoff's Playwright screenshotter in production, a fake in tests). */
  screenshot: Screenshotter;
}

export interface DraftShotsResult {
  /** Root-relative shot paths written, e.g. `inspa/drafts/<name>/shots/A.png`. */
  written: string[];
  /** Why some or all stale shots were not taken (no screenshot browser, a failure); they stay stale. */
  skipped?: string;
}

/**
 * Shoots the stale takes of draft `name` at desktop width, one at a time, into `shots/`. Never
 * throws: when the screenshot browser is unavailable or a shot fails, the shots stay stale and the
 * reason comes back as `skipped` (for logs only; the designer never sees it as an error).
 */
export async function writeDraftShots(opts: WriteDraftShotsOptions): Promise<DraftShotsResult> {
  const root = path.resolve(opts.root);
  const written: string[] = [];
  let letters: string[];
  try {
    letters = staleShots(root, opts.name, opts.letters);
  } catch (e) {
    return { written, skipped: shortError(e) };
  }
  for (const letter of letters) {
    try {
      // Inside the try (#305 QA): a takeUrl that throws leaves the shots stale, like any failure.
      const url = opts.takeUrl(letter);
      if (!url) continue;
      const rel = draftShotPath(opts.name, letter);
      const file = path.join(root, rel);
      mkdirSync(path.dirname(file), { recursive: true });
      const out = await opts.screenshot([{ url, pageFile: file, viewport: { ...DRAFT_SHOT_VIEWPORT } }]);
      if (out.some((f) => path.resolve(f) === file)) written.push(rel);
    } catch (e) {
      // The shots written before the failure are linked now, not on the next run.
      linkShotsQuietly(root, opts.name);
      return { written, skipped: shortError(e) };
    }
  }
  linkShotsQuietly(root, opts.name);
  return { written };
}

/**
 * Runs draft-shot jobs one at a time, in the background: {@link DraftShotQueue.enqueue} returns at
 * once, so writing or picking a take never waits for a screenshot. A job for a draft already
 * waiting is merged into it (its takes are re-checked for staleness when it runs).
 */
export class DraftShotQueue {
  private tail: Promise<void> = Promise.resolve();
  private readonly waiting = new Map<string, WriteDraftShotsOptions>();

  constructor(private readonly onResult?: (name: string, result: DraftShotsResult) => void) {}

  /** Queue shooting the stale takes of `opts.name`. Returns at once. */
  enqueue(opts: WriteDraftShotsOptions): void {
    const key = `${path.resolve(opts.root)}\0${opts.name}`;
    const queued = this.waiting.get(key);
    if (queued) {
      const letters = queued.letters && opts.letters ? [...new Set([...queued.letters, ...opts.letters])] : undefined;
      const { letters: _drop, ...rest } = opts;
      this.waiting.set(key, letters ? { ...rest, letters } : rest);
      return;
    }
    this.waiting.set(key, opts);
    this.tail = this.tail
      .then(async () => {
        const job = this.waiting.get(key) ?? opts;
        this.waiting.delete(key);
        const result = await writeDraftShots(job);
        try {
          this.onResult?.(job.name, result);
        } catch {
          // a logging callback must never stop the queue
        }
      })
      .catch(() => {
        // a job that fails anyway must never stop the jobs after it (#305 QA)
      });
  }

  /** Resolves once every queued job has run (tests, shutdown). */
  idle(): Promise<void> {
    return this.tail;
  }
}

/**
 * Links each take's shot from its `## Takes` line in the draft's `intent.md` (`[shot](shots/A.png)`,
 * through `draft-intent.ts`): a take whose desktop shot exists gets the link, and a take whose
 * shot is gone loses a link to it (a link someone pointed elsewhere by hand stays). A draft with no
 * `intent.md` gets none, and the file is only written when a link changed. Returns the letters
 * whose line changed. Throws on a bad draft name or an `intent.md` that can't be written.
 */
export function linkDraftShots(root: string, name: string): string[] {
  const had = readIntent(root, name);
  if (!had) return [];
  const abs = path.resolve(root);
  let next = had;
  const changed: string[] = [];
  for (const take of had.takes) {
    if (!isTakeLetter(take.letter)) continue;
    const link = `${DRAFT_SHOTS_DIR}/${shotFileName(take.letter)}`;
    const exists = existsSync(path.join(abs, draftShotPath(name, take.letter)));
    const want = exists ? link : take.shot === link ? undefined : take.shot;
    if (want === take.shot) continue;
    next = withTakeShot(next, take.letter, want);
    changed.push(take.letter);
  }
  if (changed.length && formatIntent(next) !== had.source) writeIntent(root, name, next);
  return changed;
}

/** {@link linkDraftShots} on the side of writing shots: a failure leaves the links as they were. */
function linkShotsQuietly(root: string, name: string): void {
  try {
    linkDraftShots(root, name);
  } catch {
    // intent.md is a record on the side; a shot that was written stays written
  }
}
