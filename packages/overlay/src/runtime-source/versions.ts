/**
 * Which version of each source file the page's stamps are true for (#1422).
 *
 * A runtime source location is read from what React holds, and React holds on to things across a
 * hot update: a `memo` component that skips its render, an element kept in state or in a ref, a
 * subtree under a stable context. Such an element still says where it was written in the file as
 * it was. So a location is only stamped while it is known to be about the file as it is now, and
 * every hot update puts that in question again:
 *
 *   - the local proxy answers `GET /__inspa/rev?f=<file>&f=...` with the hash of each file on
 *     disk (`window.__INSPA__.sourceRev` is that URL; without it this whole check is off, which
 *     is the case for pages the proxy did not serve);
 *   - `current(file)` is that hash, or `undefined` while it is being asked for. Readers treat
 *     `undefined` as "not now": nothing is stamped from a file whose version is unknown;
 *   - `invalidate()` forgets every answer and asks again. The capture (./react19/capture.ts) calls
 *     it at each hot update, before React renders it, so stale stamps are gone before the new
 *     render commits;
 *   - `validSince(file)` is the hot-update count at which the file's text was last seen to change
 *     (or first asked about). An element made before that was made by the old text.
 *
 * ## A file that changes with no hot update (#1530, QA on PR #1629)
 * A hot update is not the only way the page's code and the files part ways. After a save that
 * does not compile, Next (webpack) applies no hot update until the page is reloaded, even once the
 * file is fixed; a dev server can also drop an update, or be stopped. No refresh comes, so the
 * answers above would never be asked again and every stamp would keep the old text's numbers.
 * So the page also watches the files it has stamps from, without waiting for React:
 *   - every `WATCH_MS` while the page is visible, and at once when the window gets focus or becomes
 *     visible (the designer coming back from the editor), the proxy is asked again for every known
 *     file (one request; the answers it had stay in use meanwhile);
 *   - a file whose hash is not the one known: its answer is taken away at once ("asking": every
 *     stamp from it comes off, nothing wrong is shown), and the dev server gets `GRACE_MS` to send
 *     the hot update that redraws it. If one comes, the refresh path above takes over;
 *   - if none comes, the new hash becomes the answer, `validSince` moves past the current count, and
 *     each element from the file is out of date: the stamper marks it `data-inspa-stale`, and
 *     pointing at it says why, with the Reload preview button (../features/runtime-source.ts).
 * The page is never reloaded on its own: the designer may have state in it worth keeping, and a dev
 * server that is still failing would only show its error page. Polling, not a file watcher in the
 * proxy, because it needs nothing new from the proxy and works the same on every bundler; one small
 * request a second per page, only for the files the page has stamps from.
 *
 * The hash a stamp was checked against travels with the selection (`rev` in `inspa:select`) and
 * the server refuses an edit when the file no longer has it (packages/cli/src/source-rev.ts).
 */
import type { Capture } from "./react19/capture.js";

/** The answer for a file: its hash, null when the proxy cannot read it, undefined while asking. */
export type FileVersion = string | null | undefined;

export interface SourceVersions {
  /** False when the page has no version service (not served by the proxy): locations are then not checked. */
  readonly available: boolean;
  current(file: string): FileVersion;
  /** The hot-update count (`clock()`) from which elements of this file are of its current text. */
  validSince(file: string): number;
  /** How many hot updates the page has had: the capture's count, 0 without a capture. */
  clock(): number;
  /** How many times the dev server said that it renders the page's Server Components again. */
  renders?(): number;
  /** Something may have changed: forget every answer and ask again. Listeners are told at once. */
  invalidate(): void;
  /** Called when answers were forgotten, and when new ones are in. Returns the unsubscribe function. */
  onUpdate(listener: () => void): () => void;
}

type FetchJson = (url: string) => Promise<{ ok: boolean; json(): Promise<unknown> }>;

interface Entry {
  hash: string | null | undefined;
  /** A different hash the proxy gave with no hot update: no answer until it comes, or until `GRACE_MS` is over. */
  held?: { hash: string | null; timer: number | undefined };
  /** The generation `hash` is the answer for; older than the current one means "asking". */
  generation: number;
  validSince: number;
}

const CAPTURE = "__INSPA_R19__";
/** The window event the proxy's early script fires for that (packages/cli/src/proxy/hot-update-tap.ts). */
export const SERVER_UPDATE_EVENT = "inspa:server-update";
/** Files asked about per request: keeps the URL well under any server's limit. */
const BATCH = 40;
/** How often the files the page has stamps from are asked about again with no hot update. */
export const WATCH_MS = 1000;
/** How long a file whose text changed waits for the hot update that redraws it before its elements are out of date. */
export const GRACE_MS = 2000;
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;

function captureOf(win: Window): Capture | null {
  const capture = (win as unknown as Record<string, unknown>)[CAPTURE];
  return isObject(capture) && typeof capture.onRefresh === "function" ? (capture as unknown as Capture) : null;
}

export interface SourceVersionsOptions {
  /** Default: the window's `fetch`. */
  fetch?: FetchJson;
  /** Default {@link WATCH_MS}; 0 turns the watch off (the files are then only asked about at hot updates). */
  watchMs?: number;
  /** Default {@link GRACE_MS}. */
  graceMs?: number;
}

export function createSourceVersions(win: Window, options: SourceVersionsOptions = {}): SourceVersions {
  const entries = new Map<string, Entry>();
  const listeners = new Set<() => void>();
  let generation = 0;
  let renders = 0;
  let asking = false;
  let queued = false;
  /** Requests that failed in a row; after a few, asking stops until the next hot update or new file. */
  let failures = 0;

  const endpoint = (): string | null => {
    const meta = (win as unknown as { __INSPA__?: { sourceRev?: unknown } }).__INSPA__;
    return isObject(meta) && typeof meta.sourceRev === "string" && meta.sourceRev ? meta.sourceRev : null;
  };
  const clock = (): number => {
    const count = captureOf(win)?.refreshes;
    return typeof count === "number" ? count : 0;
  };
  const tell = (): void => {
    for (const listener of [...listeners]) {
      try {
        listener();
      } catch {
        // one listener's trouble is not the others'
      }
    }
  };

  /** The proxy's hash of each file; null when it did not answer, undefined when there is no proxy to ask. */
  async function fetchRevs(files: readonly string[]): Promise<Map<string, string | null> | null | undefined> {
    const url = endpoint();
    const doFetch = options.fetch ?? ((win as unknown as { fetch?: FetchJson }).fetch?.bind(win) as FetchJson | undefined);
    if (!url || !doFetch) return undefined;
    const answers = new Map<string, string | null>();
    for (let i = 0; i < files.length; i += BATCH) {
      try {
        const query = files
          .slice(i, i + BATCH)
          .map((file) => `f=${encodeURIComponent(file)}`)
          .join("&"); // prettier-ignore
        const response = await doFetch(`${url}?${query}`);
        const body = response.ok ? await response.json() : null;
        const revs = isObject(body) && isObject(body.revs) ? body.revs : null;
        if (!revs) return null;
        for (const file of files.slice(i, i + BATCH)) answers.set(file, typeof revs[file] === "string" ? (revs[file] as string) : null);
      } catch {
        return null;
      }
    }
    return answers;
  }

  const release = (entry: Entry): void => {
    if (entry.held?.timer !== undefined) win.clearTimeout?.(entry.held.timer);
    delete entry.held;
  };

  /**
   * The watch: ask again about every file whose answer is in use, with no hot update. A changed
   * file loses its answer at once and is out of date after `GRACE_MS` unless a hot update comes.
   */
  let checking = false;
  async function check(): Promise<void> {
    if (checking || asking) return;
    const asked = generation;
    const files = [...entries].filter(([, entry]) => entry.generation === asked && entry.hash !== undefined).map(([file]) => file);
    if (!files.length) return;
    checking = true;
    let answers: Map<string, string | null> | null | undefined;
    try {
      answers = await fetchRevs(files);
    } finally {
      checking = false;
    }
    // A hot update came in meanwhile (its own asking decides), or no answer (the next round asks again).
    if (!answers || asked !== generation) return;
    let changed = false;
    for (const [file, hash] of answers) {
      const entry = entries.get(file);
      if (!entry || entry.generation !== asked) continue;
      if (hash === entry.hash) {
        // Back to the text the page was made from (an undo) before the grace was over.
        if (entry.held) {
          release(entry);
          changed = true;
        }
        continue;
      }
      if (entry.held) {
        entry.held.hash = hash;
        continue;
      }
      const held: NonNullable<Entry["held"]> = { hash, timer: undefined };
      entry.held = held;
      changed = true;
      const expire = (): void => {
        if (entry.held !== held || entry.generation !== asked || asked !== generation) return;
        // No hot update redrew the file: what is on the page was made by its old text.
        delete entry.held;
        entry.hash = held.hash;
        entry.validSince = clock() + 1;
        tell();
      };
      try {
        held.timer = win.setTimeout(expire, options.graceMs ?? GRACE_MS);
      } catch {
        expire();
      }
    }
    if (changed) tell();
  }

  let watching = false;
  const hidden = (): boolean => (win as unknown as { document?: { hidden?: unknown } }).document?.hidden === true;
  function watch(): void {
    const every = options.watchMs ?? WATCH_MS;
    if (watching || !(every > 0) || typeof win.setTimeout !== "function") return;
    watching = true;
    const tick = (): void => {
      if (endpoint() === null) return void (watching = false);
      if (!hidden()) void check();
      win.setTimeout(tick, every);
    };
    win.setTimeout(tick, every);
    const now = (): void => {
      if (!hidden()) void check();
    };
    try {
      win.addEventListener?.("focus", now);
      (win as unknown as { document?: Document }).document?.addEventListener?.("visibilitychange", now);
    } catch {
      // the timer alone
    }
  }

  async function ask(): Promise<void> {
    if (asking) {
      queued = true;
      return;
    }
    asking = true;
    try {
      for (;;) {
        queued = false;
        const asked = generation;
        const stamp = clock();
        const files = [...entries].filter(([, entry]) => entry.generation < asked || entry.hash === undefined).map(([file]) => file);
        if (!files.length) break;
        const answers = await fetchRevs(files);
        if (answers === undefined) break; // no proxy to ask
        if (answers === null) {
          // No answer: every file stays "asking", so nothing is stamped from it. Try again shortly.
          if (++failures <= 5) win.setTimeout(() => void ask(), 400 * failures);
          break;
        }
        failures = 0;
        if (asked === generation) {
          for (const [file, hash] of answers) {
            const entry = entries.get(file);
            if (!entry) continue;
            // A different text than last time: what was made before this hot update was made by the old text.
            if (entry.hash !== undefined && entry.hash !== hash) entry.validSince = stamp;
            release(entry);
            entry.hash = hash;
            entry.generation = asked;
          }
          tell();
        }
        // Else a hot update came in while asking: these answers may already be old. Ask again.
        if (asked === generation && !queued) break;
      }
    } finally {
      asking = false;
    }
  }

  const versions: SourceVersions = {
    get available() {
      return endpoint() !== null;
    },
    current(file) {
      const entry = entries.get(file);
      if (!entry) {
        entries.set(file, { hash: undefined, generation, validSince: clock() });
        void Promise.resolve().then(ask); // one request for every file first read in this turn
        watch();
        return undefined;
      }
      return entry.generation < generation || entry.held ? undefined : entry.hash;
    },
    validSince(file) {
      return entries.get(file)?.validSince ?? clock();
    },
    clock,
    renders: () => renders,
    invalidate() {
      generation++;
      failures = 0;
      tell();
      void ask();
    },
    onUpdate(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };

  // Server Components come back with no hot update.
  win.addEventListener?.(SERVER_UPDATE_EVENT, () => {
    renders++;
    versions.invalidate();
  });
  // Each hot update puts every location in question, before React renders it.
  try {
    captureOf(win)?.onRefresh(() => versions.invalidate());
  } catch {
    // no capture: hot updates are not heard here, and the server still checks every edit
  }
  return versions;
}

const perWindow = new WeakMap<Window, SourceVersions>();

/** The one version service of a window. */
export function sourceVersionsOf(win: Window): SourceVersions {
  let versions = perWindow.get(win);
  if (!versions) perWindow.set(win, (versions = createSourceVersions(win)));
  return versions;
}

/** Tests: put a service of their own in a window (`null` takes it out again). */
export function setSourceVersions(win: Window, versions: SourceVersions | null): void {
  if (versions) perWindow.set(win, versions);
  else perWindow.delete(win);
}

/**
 * `{ file: hash }` for the files whose current version is known: what `inspa:select` carries as `rev`.
 * The runtime lookup's only; a page of the build plugin knows it per element (../element.ts, ./plugin-revs.ts).
 */
export function revsOf(win: Window, files: readonly (string | undefined)[]): Record<string, string> | undefined {
  const versions = perWindow.get(win);
  if (!versions?.available) return undefined;
  const out: Record<string, string> = {};
  for (const file of files) {
    const hash = file ? versions.current(file) : undefined;
    if (file && typeof hash === "string") out[file] = hash;
  }
  return Object.keys(out).length ? out : undefined;
}
