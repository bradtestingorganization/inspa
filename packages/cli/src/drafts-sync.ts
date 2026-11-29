/**
 * Where drafts live (#393), wired into the running app (#431).
 *
 * - On project open (the server starts with a project root), {@link openDraftsLocation} runs
 *   `applyDraftsLocation`: `.git/info/exclude` matches the saved choice and, under `side-branch`,
 *   drafts that are on `inspa/workspace` but missing on disk are written back.
 * - While the server runs under `side-branch`, a recursive watch on `inspa/drafts/` commits every
 *   draft write (new screen, proposal, takes, blank draft, shots, intent.md, whoever wrote it: a route,
 *   an agent in the background, the designer's editor) to `inspa/workspace`, debounced, one sync at
 *   a time. Files seen deleted while it runs are dropped from the branch in the same commit, so a
 *   deleted draft does not come back on the next open. HEAD, the session branch and the real index
 *   are never touched (core's `syncDraftsToSideBranch`).
 * - `GET`/`PUT /api/settings/drafts-location` (routes/drafts-location.ts) reads and saves the choice
 *   and calls {@link DraftsSync.refresh}, so the watch starts or stops with it.
 *
 * Nothing here ever blocks the server or fails a request: git trouble is logged once per kind and
 * the next write tries again.
 */
import { existsSync, watch, type FSWatcher } from "node:fs";
import path from "node:path";
import { applyDraftsLocation, DESIGN_DIR, DESIGN_DRAFTS_DIR, DRAFTS_SIDE_BRANCH, draftsLocation, syncDraftsToSideBranch } from "@inspa/core";

export interface DraftsSyncOptions {
  /** Quiet time after the last draft write before a sync (ms). Default 400. */
  debounceMs?: number;
  /** Where sync failures are reported. Default `console.warn`. */
  warn?: (message: string) => void;
}

export interface DraftsSync {
  /** Done once the open-time `applyDraftsLocation` finished (it never rejects). */
  opened: Promise<void>;
  /** Re-read the saved choice and start or stop the watch to match (after a Settings change). */
  refresh: () => void;
  /** Sync now if a write is pending, and wait for any running sync. */
  flush: () => Promise<void>;
  /** Stop watching; waits for a running sync and the open-time apply. */
  close: () => Promise<void>;
}

const live = new Map<string, DraftsSync>();

/** The drafts sync the server started for `root`, if any (for the Settings route). */
export function draftsSyncFor(root: string): DraftsSync | undefined {
  return live.get(path.resolve(root));
}

/** Start the drafts location for an opened project: apply the saved choice, then watch drafts under `side-branch`. */
export function openDraftsLocation(root: string, opts: DraftsSyncOptions = {}): DraftsSync {
  const abs = path.resolve(root);
  const debounceMs = opts.debounceMs ?? 400;
  const warned = new Set<string>();
  const warn = (m: string) => {
    if (warned.has(m)) return;
    warned.add(m);
    (opts.warn ?? ((s: string) => console.warn(s)))(m);
  };
  let watcher: FSWatcher | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running: Promise<void> = Promise.resolve();
  let dirty = false;
  let closed = false;
  const removed = new Set<string>();

  const runSync = (): Promise<void> => {
    if (timer) clearTimeout(timer);
    timer = undefined;
    if (!dirty) return running;
    dirty = false;
    const gone = [...removed];
    removed.clear();
    running = running.then(async () => {
      if (draftsLocation(abs) !== "side-branch") return;
      try {
        await syncDraftsToSideBranch(abs, gone.length ? "inspa: update drafts (some removed)" : "inspa: update drafts", { removed: gone });
      } catch (e) {
        // Put the deletions back so the next write carries them.
        for (const f of gone) removed.add(f);
        warn(`inspa: could not save drafts to the ${DRAFTS_SIDE_BRANCH} branch: ${(e as Error).message}`);
      }
    });
    return running;
  };

  const schedule = () => {
    if (closed) return;
    dirty = true;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => void runSync(), debounceMs);
  };

  const designDir = path.join(abs, DESIGN_DIR);
  const prefix = `${DESIGN_DRAFTS_DIR}${path.sep}`;
  const startWatch = () => {
    if (watcher || closed || !existsSync(designDir)) return;
    try {
      // inspa/ (not inspa/drafts/): under side-branch inspa/settings.json makes it exist, and a first
      // draft creating inspa/drafts/ is seen too.
      watcher = watch(designDir, { recursive: true, persistent: false }, (_event, name) => {
        if (!name) return schedule();
        const rel = String(name);
        if (rel !== DESIGN_DRAFTS_DIR && !rel.startsWith(prefix)) return;
        const file = path.join(designDir, rel);
        if (!existsSync(file)) removed.add(path.relative(abs, file).split(path.sep).join("/"));
        schedule();
      });
      watcher.on("error", (e) => {
        warn(`inspa: stopped watching drafts: ${e.message}`);
        stopWatch();
      });
    } catch (e) {
      warn(`inspa: could not watch drafts: ${(e as Error).message}`);
    }
  };
  const stopWatch = () => {
    watcher?.close();
    watcher = undefined;
  };

  const refresh = () => {
    if (closed) return;
    if (draftsLocation(abs) === "side-branch") startWatch();
    else {
      stopWatch();
      removed.clear();
    }
  };

  const opened = applyDraftsLocation(abs).then(
    () => refresh(),
    (e: unknown) => {
      warn(`inspa: could not apply where drafts live: ${(e as Error).message}`);
      refresh();
    },
  );

  const sync: DraftsSync = {
    opened,
    refresh,
    flush: async () => {
      await opened;
      await runSync();
    },
    close: async () => {
      if (live.get(abs) === sync) live.delete(abs);
      await opened;
      await runSync();
      closed = true;
      stopWatch();
    },
  };
  live.set(abs, sync);
  return sync;
}
