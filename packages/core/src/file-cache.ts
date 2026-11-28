/**
 * Per-file result cache keyed by path + `mtimeMs` + size (#958).
 *
 * The component catalog parses every source file in the app. Between two Library
 * opens or two edits almost nothing changes, so each file's parse result is kept
 * and reused while the file (and every other file the result was derived from,
 * e.g. a relative `import type` module) still has the same mtime and size.
 * Entries for files that a scan no longer visits (deleted, renamed) are pruned.
 */
import { statSync } from "node:fs";

/** mtime + size of a file, or undefined if it cannot be stat'ed (missing). */
export interface FileStamp {
  mtimeMs: number;
  size: number;
}

export function fileStamp(abs: string): FileStamp | undefined {
  try {
    const s = statSync(abs);
    return { mtimeMs: s.mtimeMs, size: s.size };
  } catch {
    return undefined;
  }
}

const sameStamp = (a: FileStamp | undefined, b: FileStamp | undefined) =>
  a === b || (!!a && !!b && a.mtimeMs === b.mtimeMs && a.size === b.size);

interface Entry<T> {
  stamp: FileStamp;
  /** Other files the value was derived from (absolute path → stamp when read, undefined = was missing). */
  deps: Map<string, FileStamp | undefined>;
  value: T;
}

export class FileCache<T> {
  private entries = new Map<string, Entry<T>>();
  /** Files computed (not served from cache) since creation; for tests and benchmarks. */
  computed = 0;

  /**
   * The cached value for `abs`, or `compute(dep)` when the file or any dependency it
   * registered via `dep(path)` changed. Returns undefined if the file cannot be stat'ed.
   */
  get(abs: string, compute: (dep: (path: string) => void) => T): T | undefined {
    const stamp = fileStamp(abs);
    if (!stamp) {
      this.entries.delete(abs);
      return undefined;
    }
    const hit = this.entries.get(abs);
    if (hit && sameStamp(hit.stamp, stamp) && [...hit.deps].every(([p, s]) => sameStamp(fileStamp(p), s))) return hit.value;
    const deps = new Map<string, FileStamp | undefined>();
    const value = compute((p) => {
      if (!deps.has(p)) deps.set(p, fileStamp(p));
    });
    this.computed++;
    this.entries.set(abs, { stamp, deps, value });
    return value;
  }

  /** Drop entries for files not in `keep` (deleted or renamed since the last scan). */
  prune(keep: Set<string>): void {
    for (const k of this.entries.keys()) if (!keep.has(k)) this.entries.delete(k);
  }

  get size(): number {
    return this.entries.size;
  }
}
