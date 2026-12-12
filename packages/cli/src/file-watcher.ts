/**
 * The project file watcher (#12): publishes `file.changed` on the daemon's {@link EventBus} when files under the
 * project root change, so the editor (and frame-snapshots.ts) hear about edits made outside Inspa too.
 *
 * - **What is watched.** The root's own files, and each top-level folder recursively, except the folders in
 *   {@link IGNORED_DIRS} (dependencies, build output, VCS and Inspa's own state). A top-level folder made later is
 *   picked up when the root reports it. Watching folder by folder keeps `node_modules` out: Node's recursive watch has
 *   no ignore list, and on Linux it would put an inotify watch on every folder in it.
 * - **Batching.** Changes are gathered for `debounceMs` and sent as one event (at most `MAX_EVENT_FILES` files, sorted,
 *   POSIX paths relative to the root). A change to a path that no longer exists is still reported: a deletion is a
 *   change.
 * - **`by`.** Decided per file. A file is `inspa` when:
 *   - the daemon marked it where it wrote it (`@inspa/core`'s write marks: every temp-and-rename write marks its
 *     target just before the rename), and the change came within `attributeMs` of the mark. This is the proof, and
 *     it does not depend on when the edit's History step is recorded;
 *   - or a `step.moved` named it within `attributeMs` (undo, redo, go-to);
 *   - or a `step.added`/`run.*` event arrived within `attributeMs` before the batch is sent. This look-back window is
 *     what still covers writes made by another process (an agent's own file tools), which can't be marked here.
 *   Anything else is `outside`; a file changed both ways in one batch is `outside`. Files of one batch with both kinds
 *   are split into two events.
 */
import { type Dirent, type FSWatcher, lstatSync, readdirSync, realpathSync, watch } from "node:fs";
import path from "node:path";
import { inspaWroteAt } from "@inspa/core";
import type { DaemonEvent } from "@inspa/protocol";
import type { EventBus } from "./event-bus.js";

/** Top-level folders that are never watched. */
export const IGNORED_DIRS: ReadonlySet<string> = new Set([
  "node_modules",
  ".git",
  ".hg",
  ".svn",
  ".inspa",
  ".next",
  ".nuxt",
  ".svelte-kit",
  ".turbo",
  ".cache",
  ".parcel-cache",
  ".vite",
  "dist",
  "build",
  "out",
  "coverage",
]);

/** Files never reported, wherever they are (editor swap files, OS litter, files a dev server writes on start). */
const QUIET_FILE = /(^|\/)(\.DS_Store|[^/]*~|[^/]*\.swp|[^/]*\.swx|\.#[^/]*|4913|[^/]*\.inspa-[^/]*\.tmp|[^/]*\.tsbuildinfo|next-env\.d\.ts)$/;
/** Paths under an ignored folder at any depth (a nested package's node_modules). */
const QUIET_DIR = /(^|\/)(node_modules|\.git)(\/|$)/;

/** `file.changed.files` is at most this long. */
export const MAX_EVENT_FILES = 1000;

export interface ProjectWatcherOptions {
  root: string;
  events: EventBus;
  /** Gather changes this long before sending one event (default 80 ms). */
  debounceMs?: number;
  /** A batch this close to an Inspa History event counts as Inspa's (default 1500 ms). */
  attributeMs?: number;
  /** For tests. */
  now?: () => number;
  /** When Inspa last wrote an absolute path (default: `@inspa/core`'s write marks). */
  wroteAt?: (abs: string) => number | undefined;
  /** Watch each folder with its own plain watch instead of the platform's recursive one (default: on Linux; #1741). */
  perFolder?: boolean;
}

export interface ProjectWatcher {
  /** Whether anything is being watched (false where the platform refused). */
  watching(): boolean;
  /** Send what is gathered now (tests). */
  flush(): void;
  close(): void;
}

export function createProjectWatcher(opts: ProjectWatcherOptions): ProjectWatcher {
  const root = opts.root;
  const debounceMs = opts.debounceMs ?? 80;
  const attributeMs = opts.attributeMs ?? 1500;
  const now = opts.now ?? Date.now;
  const wroteAt = opts.wroteAt ?? ((file: string) => inspaWroteAt(file));
  const perFolder = opts.perFolder ?? process.platform === "linux";
  // The root as given and through its symlinks: a write's mark is under whichever path the writer used.
  let realRoot = root;
  try {
    realRoot = realpathSync(root);
  } catch {
    // keep the root as given
  }
  const watchers = new Map<string, FSWatcher>();
  /** Files changed since the last batch: true while every change to it came right after Inspa marked it. */
  const pending = new Map<string, boolean>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let closed = false;
  // When Inspa last wrote with an unnamed set of files (step.added, run.*), and the files step.moved named, by time.
  let lastInspaWrite = Number.NEGATIVE_INFINITY;
  const movedFiles = new Map<string, number>();

  const unsubscribe = opts.events.subscribe((frame) => {
    const e = frame.event;
    if (e.type === "file.changed") return;
    if (e.type === "step.moved") {
      // The union's loose run.* member keeps `files` from narrowing here; the bus checked it against the schema.
      for (const f of (e as { files: string[] }).files) movedFiles.set(f, now());
    } else if (e.type === "step.added" || e.type.startsWith("run.")) {
      lastInspaWrite = now();
    }
  });

  const recent = (at: number | undefined) => at !== undefined && Math.abs(now() - at) <= attributeMs;

  const flush = () => {
    if (timer) clearTimeout(timer);
    timer = undefined;
    if (pending.size === 0 || closed) return;
    const files = [...pending.keys()].sort().slice(0, MAX_EVENT_FILES);
    const marked = new Set(files.filter((f) => pending.get(f)));
    pending.clear();
    for (const [f, at] of movedFiles) if (!recent(at)) movedFiles.delete(f);
    const byInspa = recent(lastInspaWrite);
    const isOurs = (f: string) => byInspa || marked.has(f) || movedFiles.has(f);
    const ours = files.filter(isOurs);
    const theirs = files.filter((f) => !isOurs(f));
    const send = (list: string[], by: "inspa" | "outside") => {
      if (list.length === 0) return;
      const event: DaemonEvent = { type: "file.changed", files: list, by };
      opts.events.publish(event);
    };
    send(ours, "inspa");
    send(theirs, "outside");
  };

  const note = (rel: string) => {
    const file = rel.split(path.sep).join("/");
    if (!file || QUIET_FILE.test(file) || QUIET_DIR.test(file)) return;
    const t = now();
    const markedAt = Math.max(
      wroteAt(path.join(root, file)) ?? Number.NEGATIVE_INFINITY,
      realRoot === root ? Number.NEGATIVE_INFINITY : (wroteAt(path.join(realRoot, file)) ?? Number.NEGATIVE_INFINITY),
    );
    const ours = markedAt <= t && t - markedAt <= attributeMs;
    pending.set(file, (pending.get(file) ?? true) && ours);
    timer ??= setTimeout(flush, debounceMs);
  };

  /** Watches by folder, relative to the root ("" is the root), with the inode each was armed on. */
  const inodes = new Map<string, number>();
  const abs = (rel: string) => (rel ? path.join(root, rel) : root);
  const quietDir = (rel: string) => (!rel.includes("/") && IGNORED_DIRS.has(rel)) || QUIET_DIR.test(rel);

  /** Stop watching a folder and every folder under it. */
  const unwatch = (rel: string) => {
    for (const [key, w] of watchers) {
      if (rel === "" || key === rel || key.startsWith(`${rel}/`)) {
        w.close();
        watchers.delete(key);
        inodes.delete(key);
      }
    }
  };

  const ino = (rel: string): number | undefined => {
    try {
      const st = lstatSync(abs(rel));
      return st.isDirectory() ? st.ino : undefined;
    } catch {
      return undefined;
    }
  };

  /**
   * A change to `name` in the watched folder `dir`. A folder is watched (and, when it is new, what is in it is
   * reported); a folder that went away is no longer watched; anything else is a changed file.
   */
  const entryChanged = (dir: string, name: string) => {
    const rel = dir ? `${dir}/${name}` : name;
    if (quietDir(rel)) return;
    const node = ino(rel);
    if (node !== undefined) {
      if (inodes.get(rel) !== node) {
        unwatch(rel);
        watchTree(rel, true);
      }
      return;
    }
    if (watchers.has(rel)) {
      unwatch(rel);
      return;
    }
    note(rel);
  };

  /**
   * Linux: one plain watch per folder, never Node's `recursive`. There Node emulates it with a watch on every file's
   * inode, so a file replaced by rename (an atomic save: editors', and Inspa's own) is never heard again (#1741); a
   * folder's own watch hears the rename and every write after it, and costs one inotify watch per folder, not per file.
   * The watch is armed before the folder is read, so nothing made in between is missed. `fresh`: the folder appeared
   * after start, so the files already in it are changes too.
   */
  const watchTree = (rel: string, fresh: boolean) => {
    if (closed || watchers.has(rel) || (rel && quietDir(rel))) return;
    const node = ino(rel);
    if (node === undefined) return;
    try {
      const w = watch(abs(rel), { persistent: false }, (_event, changed) => {
        const name = changed ? String(changed) : "";
        if (!name) return;
        // An event about the folder itself (it was removed or moved) carries its own name: stop watching it.
        if (rel && name === path.posix.basename(rel) && ino(rel) !== inodes.get(rel)) {
          unwatch(rel);
          return;
        }
        entryChanged(rel, name);
      });
      w.on("error", () => unwatch(rel));
      watchers.set(rel, w);
      inodes.set(rel, node);
    } catch {
      return; // gone already: the rest is still watched
    }
    let entries: Dirent[] = [];
    try {
      entries = readdirSync(abs(rel), { withFileTypes: true });
    } catch {
      return;
    }
    for (const d of entries) {
      const child = rel ? `${rel}/${d.name}` : d.name;
      if (d.isDirectory()) watchTree(child, fresh);
      else if (fresh) note(child);
    }
  };

  /** Elsewhere: the root's own files, and each top-level folder with the platform's native recursive watch. */
  const watchDir = (name: string) => {
    if (closed || watchers.has(name) || IGNORED_DIRS.has(name)) return;
    try {
      const w = watch(path.join(root, name), { recursive: true, persistent: false }, (_event, changed) => {
        if (changed) note(path.join(name, String(changed)));
      });
      w.on("error", () => {
        w.close();
        watchers.delete(name);
      });
      watchers.set(name, w);
    } catch {
      // gone already, or no recursive watch here: the rest is still watched
    }
  };

  const scanRoot = () => {
    try {
      for (const d of readdirSync(root, { withFileTypes: true })) if (d.isDirectory()) watchDir(d.name);
    } catch {
      // the root is gone: nothing to watch
    }
  };

  if (perFolder) {
    watchTree("", false);
  } else {
    try {
      const top = watch(root, { persistent: false }, (_event, changed) => {
        const name = changed ? String(changed) : "";
        if (!name || IGNORED_DIRS.has(name)) return;
        // A new top-level folder: watch it. A folder itself is not a changed file; what lands in it is.
        try {
          const entry = readdirSync(root, { withFileTypes: true }).find((d) => d.name === name);
          if (entry?.isDirectory()) {
            watchDir(name);
            return;
          }
        } catch {
          // fall through: report it
        }
        if (!watchers.has(name)) note(name);
      });
      top.on("error", () => undefined);
      watchers.set("", top);
    } catch {
      // no watch on the root: no file.changed events
    }
    scanRoot();
  }

  return {
    watching: () => watchers.size > 0,
    flush,
    close() {
      closed = true;
      if (timer) clearTimeout(timer);
      timer = undefined;
      pending.clear();
      unsubscribe();
      for (const w of watchers.values()) w.close();
      watchers.clear();
      inodes.clear();
    },
  };
}
