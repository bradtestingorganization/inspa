/**
 * Inspa's own writes, marked where they happen (#12, `file.changed.by`). Every source write the daemon makes goes
 * through a temp file renamed over the target (./atomic-write.ts, source-resolve.ts's commit, draft-intent.ts); each
 * marks the target's absolute path just before the rename, so the project watcher (cli `file-watcher.ts`) can tell
 * the daemon's writes (`by: "inspa"`) from anyone else's, and `hmr.applied.ms` can say how long a hot update took
 * from the write.
 *
 * Marks are kept for {@link WRITE_MARK_TTL_MS} and at most {@link MAX_WRITE_MARKS} files; nothing consumes them (the
 * watcher and the hot-update timer both read the same mark). The store lives on `globalThis` so a second copy of this
 * module in the process (sources and `dist/` in one test run) shares it. Writes made by another process (an agent's
 * own tools) are not marked here.
 */
import path from "node:path";

/** How long a mark is kept (ms). */
export const WRITE_MARK_TTL_MS = 30_000;
/** At most this many files are remembered; the oldest go first. */
export const MAX_WRITE_MARKS = 5000;

interface WriteMarks {
  /** Absolute path → when Inspa last wrote it (ms since the epoch). Insertion order is age order. */
  at: Map<string, number>;
}

const KEY = Symbol.for("inspa.writeMarks");

function store(): WriteMarks {
  const g = globalThis as { [KEY]?: WriteMarks };
  g[KEY] ??= { at: new Map() };
  return g[KEY];
}

function prune(marks: WriteMarks, now: number): void {
  for (const [file, at] of marks.at) {
    if (now - at <= WRITE_MARK_TTL_MS && marks.at.size <= MAX_WRITE_MARKS) break;
    marks.at.delete(file);
  }
}

/** Say that Inspa is about to write (or has just written) `file`. Call it before the rename that lands the file. */
export function markInspaWrite(file: string, now: number = Date.now()): void {
  const marks = store();
  const abs = path.resolve(file);
  marks.at.delete(abs);
  marks.at.set(abs, now);
  prune(marks, now);
}

/** When Inspa last wrote `file` (ms since the epoch), or undefined when it hasn't lately. */
export function inspaWroteAt(file: string, now: number = Date.now()): number | undefined {
  const marks = store();
  prune(marks, now);
  return marks.at.get(path.resolve(file));
}

/** Forget every mark (tests). */
export function clearInspaWrites(): void {
  store().at.clear();
}
