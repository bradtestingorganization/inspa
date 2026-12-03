/**
 * `hmr.applied` on the event socket (#12, docs/architecture.md › Processes and wires: "events on one WebSocket"): the
 * app frames got a hot update. Read from what the dev server tells the page on its hot-reload socket, through the app's
 * proxy (./proxy/app-signals.ts, the same tap ./build-status.ts reads for the build's status). The proxy reads the dev
 * server's side of the pipe, so the event means "the dev server sent the page a hot update" (the bytes are on their
 * way to the page, unchanged), not that the page's code ran it.
 *
 * - **Vite** (`vite-hmr`): `{ type: "update", updates: [{ path, acceptedPath }] }` is one, with the project files of
 *   its updates (`/src/App.tsx` → `src/App.tsx`); `{ type: "full-reload", path? }` (not the `ifFallback` one) is one
 *   too, with its file when `path` is one of the project's.
 * - **Next** (`/_next/webpack-hmr`): `{ action: "built" }` with no `errors`, and `{ action: "serverComponentChanges" }`.
 *   No files: Next does not say which. Next also sends `built` after compiling a route on demand, so a frame opening a
 *   route for the first time can be one `hmr.applied` too (harmless: frame snapshots shoot again). Turbopack's
 *   messages are not read yet. `sync` is the greeting of a new socket, not an update.
 * - **webpack-dev-server** (`/ws`): `{ type: "ok" }` or `{ type: "warnings" }` after an `{ type: "invalid" }` (a
 *   rebuild started). The `ok` a new socket is greeted with comes with no `invalid` before it, so it is not one;
 *   `still-ok` (nothing changed) is not one either.
 *
 * **Once per update.** Every open frame has its own hot-reload socket and hears the same update; it is said once. Vite's
 * update carries its own `timestamp`, so the same one heard much later on another frame's socket (a busy machine can
 * hold one back) is still that update; Next's `built` (the build's `hash`) is the same within `dedupeMs`. For
 * webpack-dev-server the first `ok` after an `invalid` takes it, and the other sockets' `ok`s find none waiting. No
 * timers: nothing to close.
 *
 * **`ms`**: from Inspa's write to the update, when the update names files and Inspa wrote one of them within
 * {@link HMR_WRITE_WINDOW_MS} (`@inspa/core`'s write marks; the newest write counts). An update that names no files
 * (Next, webpack-dev-server) or only files Inspa didn't write has no `ms`: the time from some other write would not be
 * this update's.
 *
 * Not sent yet: `route` (a WebSocket handshake does not say which page opened it).
 */
import path from "node:path";
import { inspaWroteAt } from "@inspa/core";
import type { DaemonEvent } from "@inspa/protocol";
import { projectFile } from "./build-status.js";
import type { EventBus } from "./event-bus.js";
import type { AppSignal, HmrKind } from "./proxy/app-signals.js";

/** How long the same hot-reload message, heard on another frame's socket, counts as the same update (ms). */
export const HMR_DEDUPE_MS = 1000;
/**
 * How long a Vite update's message is kept: it carries the update's own `timestamp`, so a copy heard much later on
 * another frame's socket is still that update (a busy machine can hold one back past {@link HMR_DEDUPE_MS}).
 */
export const HMR_UPDATE_DEDUPE_MS = 60_000;
/** A write this long before an update can be the one it applies (ms); older ones give no `ms`. */
export const HMR_WRITE_WINDOW_MS = 10_000;
/** `hmr.applied.files` is at most this long (the schema's cap). */
const MAX_FILES = 1000;

/** What one hot-reload message says: an update with these files (none when the dev server didn't say), or null. */
export type HmrUpdate = { files: string[] } | null;

const record = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);

function addFile(files: string[], file: unknown, root: string): void {
  if (typeof file !== "string" || files.length >= MAX_FILES) return;
  const f = projectFile(file, root);
  if (f && !files.includes(f)) files.push(f);
}

function viteUpdate(msg: Record<string, unknown>, root: string): HmrUpdate {
  if (msg.type === "full-reload") {
    if (msg.ifFallback) return null;
    const files: string[] = [];
    if (msg.path !== "*") addFile(files, msg.path, root);
    return { files };
  }
  if (msg.type !== "update") return null;
  const files: string[] = [];
  for (const u of Array.isArray(msg.updates) ? msg.updates : []) {
    const update = record(u);
    if (!update) continue;
    addFile(files, update.acceptedPath, root);
    addFile(files, update.path, root);
  }
  return { files };
}

function nextUpdate(msg: Record<string, unknown>): HmrUpdate {
  if (msg.action === "serverComponentChanges") return { files: [] };
  if (msg.action !== "built") return null;
  return Array.isArray(msg.errors) && msg.errors.length ? null : { files: [] };
}

/** Vite's own time for an update (`updates[].timestamp`), or null when the message carries none (a full reload). */
function viteUpdateAt(message: unknown): number | null {
  const msg = record(message);
  if (!msg || msg.type !== "update") return null;
  for (const u of Array.isArray(msg.updates) ? msg.updates : []) {
    const t = record(u)?.timestamp;
    if (typeof t === "number" && Number.isFinite(t)) return t;
  }
  return null;
}

/**
 * Whether one hot-reload message is an update, and its project files. webpack-dev-server's `ok` and `warnings` say an
 * update only after an `invalid` ({@link createHmrEvents} keeps that); this reads them as one.
 */
export function hmrUpdateOf(via: HmrKind, message: unknown, root: string): HmrUpdate {
  const msg = record(message);
  if (!msg) return null;
  if (via === "vite") return viteUpdate(msg, root);
  if (via === "next") return nextUpdate(msg);
  return msg.type === "ok" || msg.type === "warnings" ? { files: [] } : null;
}

export interface HmrEventsOptions {
  /** Where `hmr.applied` goes. */
  events: Pick<EventBus, "publish">;
  /** The project folder (the files an update names are made relative to it; others are left out). */
  root: string;
  /**
   * The same message within this long is the same update (default {@link HMR_DEDUPE_MS}); a Vite update, which carries
   * its own `timestamp`, is the same update for {@link HMR_UPDATE_DEDUPE_MS}.
   */
  dedupeMs?: number;
  /** The clock in ms (tests). */
  now?: () => number;
  /** When Inspa last wrote an absolute path (default: `@inspa/core`'s write marks). */
  wroteAt?: (abs: string) => number | undefined;
  /** A publish that failed (a bug: the bus refuses events the schema refuses). */
  onError?: (e: unknown) => void;
}

export interface HmrEvents {
  /** Hear one thing the proxy saw (`ProxyOptions.onAppSignal`). Never throws. */
  signal(signal: AppSignal): void;
}

export function createHmrEvents(opts: HmrEventsOptions): HmrEvents {
  const dedupeMs = opts.dedupeMs ?? HMR_DEDUPE_MS;
  const now = opts.now ?? Date.now;
  const wroteAt = opts.wroteAt ?? ((abs: string) => inspaWroteAt(abs));
  /** The messages said lately, by `via` and text, with when and how long a repeat counts as the same update. */
  const recent = new Map<string, { at: number; window: number }>();
  /** webpack-dev-server started a rebuild that no socket has said `ok` for yet. */
  let webpackRebuilding = false;

  const publish = (update: { files: string[] }) => {
    const t = now();
    let written = Number.NEGATIVE_INFINITY;
    for (const f of update.files) {
      const at = wroteAt(path.join(opts.root, f));
      if (at !== undefined && at <= t && t - at <= HMR_WRITE_WINDOW_MS && at > written) written = at;
    }
    const ms = Number.isFinite(written) ? { ms: t - written } : {};
    const event: DaemonEvent = update.files.length ? { type: "hmr.applied", files: update.files, ...ms } : { type: "hmr.applied" };
    try {
      opts.events.publish(event);
    } catch (e) {
      opts.onError?.(e);
    }
  };

  const seenLately = (key: string, window: number): boolean => {
    const t = now();
    for (const [k, v] of recent) if (t - v.at > v.window) recent.delete(k);
    if (recent.has(key)) return true;
    recent.set(key, { at: t, window });
    return false;
  };

  return {
    signal(signal) {
      if (signal.kind !== "hmr") return;
      try {
        const msg = record(signal.message);
        if (signal.via === "webpack") {
          if (msg?.type === "invalid") webpackRebuilding = true;
          const update = hmrUpdateOf("webpack", signal.message, opts.root);
          if (!update || !webpackRebuilding) return;
          webpackRebuilding = false;
          publish(update);
          return;
        }
        const update = hmrUpdateOf(signal.via, signal.message, opts.root);
        if (!update) return;
        // Vite's update says when it was made: the same one heard on another frame's socket is the same update however
        // late it arrives. A message with no such identity (a full reload, Next's build hash) counts once per window.
        const window = signal.via === "vite" && viteUpdateAt(signal.message) !== null ? HMR_UPDATE_DEDUPE_MS : dedupeMs;
        if (seenLately(`${signal.via}\n${JSON.stringify(signal.message)}`, window)) return;
        publish(update);
      } catch (e) {
        opts.onError?.(e);
      }
    },
  };
}
