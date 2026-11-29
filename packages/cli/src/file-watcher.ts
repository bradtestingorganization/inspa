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
 * - **`by`.** The daemon's writes come with a History event: `step.moved` names the files it wrote, `step.added` and
 *   `run.*` do not. A batch is `inspa` when a `step.added`/`run.*` event arrived within `attributeMs` before it is
 *   sent, or when every file in it was named by a `step.moved` in that window; otherwise it is `outside`. Files of one
 *   batch with both kinds are split into two events. This is a time window that only looks back, not proof: an edit
 *   whose step is recorded more than `debounceMs` after its files were written (an agent edit checkpoints after its
 *   writes) is reported as `outside`, and an outside save right after an Inspa step as `inspa`. Marking Inspa's
 *   writes where they happen is #12's follow-up.
 */
import { type FSWatcher, readdirSync, watch } from "node:fs";
import path from "node:path";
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
  const watchers = new Map<string, FSWatcher>();
  const pending = new Set<string>();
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
    const files = [...pending].sort().slice(0, MAX_EVENT_FILES);
    pending.clear();
    for (const [f, at] of movedFiles) if (!recent(at)) movedFiles.delete(f);
    const byInspa = recent(lastInspaWrite);
    const ours = byInspa ? files : files.filter((f) => movedFiles.has(f));
    const theirs = byInspa ? [] : files.filter((f) => !movedFiles.has(f));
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
    pending.add(file);
    timer ??= setTimeout(flush, debounceMs);
  };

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
    },
  };
}
