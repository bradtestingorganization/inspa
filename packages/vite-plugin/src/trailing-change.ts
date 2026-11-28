/**
 * The change the dev server's watcher drops (#109). Vite's watcher (chokidar) throttles `change` per file: one that
 * comes within 50 ms of the one before is dropped, and the dropped one is the newer content. Two writes that land
 * close together (two Inspa edits in a row, an agent writing a file twice) then hot-reload only the first: the page
 * keeps the older module until the file changes again, and Inspa refuses edits made from it ("The preview is behind
 * your files").
 *
 * So after each change the file is looked at again once the throttle is over, and when it has changed since the
 * change was seen, the dropped change is emitted on the watcher, the way chokidar would have emitted it.
 */
import { statSync } from "node:fs";

/** Past chokidar's 50 ms change throttle. */
export const TRAILING_CHECK_MS = 75;

/** What of the watcher this needs (Vite's `server.watcher`, a chokidar FSWatcher). */
export interface ChangeWatcher {
  on(event: "change", listener: (file: string) => void): unknown;
  off(event: "change", listener: (file: string) => void): unknown;
  emit(event: "change", file: string): unknown;
}

/** The file's identity and content stamp: an atomic write (rename over it) changes the inode, any write the mtime. */
function stampOf(file: string): string | null {
  try {
    const s = statSync(file);
    return `${s.ino}:${s.size}:${s.mtimeMs}:${s.ctimeMs}`;
  } catch {
    return null;
  }
}

/**
 * Re-emit `change` for a file that changed again within the watcher's throttle. The stamp is taken synchronously when
 * the change is seen, before Vite reads the file for the hot update, so a write after it is never taken for one the
 * update already has. Returns the function that stops it.
 */
export function watchTrailingChanges(watcher: ChangeWatcher, delay = TRAILING_CHECK_MS): () => void {
  const pending = new Map<string, { timer: ReturnType<typeof setTimeout>; seen: string | null }>();
  let stopped = false;
  const onChange = (file: string) => {
    if (stopped) return;
    const before = pending.get(file);
    if (before) clearTimeout(before.timer);
    const seen = stampOf(file);
    const timer = setTimeout(() => {
      if (pending.get(file)?.timer !== timer) return;
      pending.delete(file);
      if (stopped) return;
      const now = stampOf(file);
      if (now !== null && now !== seen) watcher.emit("change", file);
    }, delay);
    (timer as { unref?: () => void }).unref?.();
    pending.set(file, { timer, seen });
  };
  watcher.on("change", onChange);
  return () => {
    stopped = true;
    watcher.off("change", onChange);
    for (const p of pending.values()) clearTimeout(p.timer);
    pending.clear();
  };
}
