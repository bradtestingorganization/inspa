/**
 * Canvas screenshots (#415, rest of #386): what a screen shows until its live frame has loaded (and where a screen has
 * no live frame), so the canvas is never a wall of white while its frames load.
 *
 *   GET /api/canvas/shot?route=/invoices&w=1280&h=800&theme=dark&scheme=dark&branch=main&v=<key>  → image/png
 * - `scheme` is the viewer's colour scheme (light or dark), so a screen on the System theme looks the same in its
 *   shot as in its live frame
 *
 * - `route` is resolved against the app URL and never leaves its origin (see `shotUrl`).
 * - `branch=main` shoots the base branch's app (the Compare with main server, #303); 409 while
 *   it isn't running.
 * - `option=<variant id>` shoots that option's own dev server (its worktree under `.inspa/worktrees/`, #331), for the
 *   crit deck's options slide and share links; 404 when the current set has no such option. Its shots are keyed by
 *   the option's own source (its worktree's fingerprint), so a Retry that rewrites it never shows the old picture.
 * - `theme` is forced in the headless page the way the canvas forces it in a frame
 *   (`inspa:force-theme` to the overlay, which answers its own window when not framed).
 * - `v` is the UI's cache key (its reload count): a hot reload bumps it, so the next request misses the cache and
 *   shoots again. With a project root the source fingerprint is in the key too, so a new `v` of an unchanged source
 *   (#1631: the editor's count also moves as its frames first load) is answered with the shot already taken of that
 *   source (read afresh first). With no root, `v` alone tells an edit apart, and every new `v` shoots again.
 * - `state=<state id>` (FR-3 thumbnails, #440): shoots the frame in one of its states. A pinned state (`pin-…`, kept in
 *   the canvas workspace's `screens[].pinned`) is shot on its recipe's route over its base state, and the headless
 *   page replays its recipe (`inspa:restore-state` to the overlay, which answers its own window when not framed)
 *   before the shot; a replay that fails answers 409 `{ error, reason, step? }` (the editor shows "Couldn't reach this
 *   state"). Any other state id goes on the URL as `__inspa_state` (`FRAME_STATE_PARAM`), which the proxy serves once
 *   #243 lands. Not with `branch` or `option`.
 * - `warm` (#1631): as the API starts, the screenshot browser opens and shoots the pages the canvas will open on, so a
 *   cold dev server's first-load work is done early and the editor's first tiles are in the cache (or being taken)
 *   when they are asked for.
 *
 * Load perf: shots are kept on disk (`<root>/.inspa/cache/shots/`, when the API has a project root), keyed by the
 * request and a fingerprint of the project's source files (`sourceFingerprint`: every file's path, size and mtime), so
 * a restarted Inspa shows the canvas from its last shots at once, and a changed project never shows an old shot. The
 * key is also the response's ETag (`Cache-Control: no-cache`): the browser keeps the image and asks again with
 * `If-None-Match`, a 304 when nothing changed.
 *
 * Shots run in a single headless browser (the handoff's screenshot browser, kept open while shots keep coming, closed
 * after `idleMs`), at most `concurrency` pages at a time, so 20 zoomed-out screens never mean 20 browsers. Identical
 * requests in flight share one shot; results are kept in a small LRU cache too. Plain GET: the guard's Host check
 * applies; the only thing written is the shot cache under `.inspa/`.
 *
 * Frame status (FR-8, #442): `takenAt(route)` is when the newest shot of a route of this session's app that was served
 * was taken (a kept shot: its file's time), so a frame on a snapshot can say how old its picture is.
 */
import { createHash } from "node:crypto";
import { sampleDirOf, sampleVersion } from "@inspa/data/node";
import { mkdir, readdir, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { loadWorkspace, ScreenshotsUnavailableError, sharedScreenshotBrowser } from "@inspa/core";
import {
  FRAME_STATE_PARAM,
  FRAME_STATE_THUMB_HEIGHT,
  FRAME_STATE_THUMB_WIDTH,
  FrameStateIdSchema,
  RESTORE_FAILURES,
  type RestoreFailure,
  type DataStates,
  type StateRecipe,
} from "@inspa/protocol";
import { shotUrl } from "./edit-api.js";
import { routePath } from "./frame-status.js";
import { SIGN_IN_PAGE } from "./stand-in/sign-in.js";

/** The protocol version the overlay expects on `inspa:*` messages. */
const PROTOCOL_VERSION = 1;

export interface CanvasShotRequest {
  url: string;
  width: number;
  height: number;
  theme: string | null;
  /** The app's source at the time: a page of an older one is never reused. */
  source?: string;
  /** The viewer's colour scheme, so a screen on the System theme looks in its shot as it does live. */
  scheme?: "light" | "dark" | null;
  /** A pinned state's recipe (#440): replayed in the page after it loads, before the shot. */
  recipe?: StateRecipe;
  /**
   * A state thumbnail (#1456): the shot of `width` × `height` scaled down to this size (same aspect) in the browser,
   * so the page is laid out at the frame's own width, never at a phone's.
   */
  scaleTo?: { width: number; height: number };
}

/** How a pinned state's replay went in a shot (the frame-states API reports a failed one as unreachable). */
export type ReplayOutcome = { ok: true } | { ok: false; reason: RestoreFailure; step?: number };

/** A pinned state's replay failed in the headless page: the shot answers 409 with the reason (and the step). */
export class StateReplayError extends Error {
  constructor(
    readonly reason: RestoreFailure,
    readonly step?: number,
  ) {
    super(reason === "unreachable" ? `Couldn't reach this state: step ${(step ?? 0) + 1} is gone` : `Couldn't reach this state (${reason})`);
  }
}

/** What is wrong with a picture: the page was still empty or loading when it was taken, had crashed, or the app has no such page. */
export type ShotNote = "blank" | "busy" | "missing" | "crashed";
/** The answer's header that carries it. */
export const SHOT_NOTE_HEADER = "x-inspa-picture";
/** The answer's header that says which theme the page is in, for a page nobody put in one: the app may show the person another. */
export const SHOT_THEME_HEADER = "x-inspa-theme";
/** Device pixels to a CSS pixel in every picture, so one stays sharp on a dense screen and zoomed in. */
const SHOT_SCALE = 2;

/** What a shooter read from a page it loaded (#1873): its `window.__INSPA__.dataStates`, unparsed, and its {@link ShotNote}. */
export type PageFacts = (url: string, facts: { dataStates: unknown; note?: ShotNote; theme?: string }) => void;

/**
 * Takes one viewport-sized PNG of `url`, and says what the page declared through `onPage` (#1873). A shot that ends
 * without calling it counts as a page that declares nothing.
 */
export type CanvasShooter = (req: CanvasShotRequest, onPage?: PageFacts) => Promise<Buffer>;

export interface CanvasShotApiOptions {
  appUrl: string;
  /** The base branch's app URL when Compare with main is running, else undefined. */
  mainUrl?: () => string | undefined;
  /** An option of the current set by its id (#331): its dev server's URL and its app's folder; undefined when none. */
  option?: (id: string) => ShotOption | undefined;
  /**
   * A pinned state's recipe by its id (#440); default: the pin in the canvas workspace under `root`. Undefined: not a
   * pinned state (the id goes on the URL as a fixture state).
   */
  pinnedState?: (id: string) => Promise<StateRecipe | undefined>;
  /** A pinned state's replay in a shot worked (`ok`) or failed (the frame-states API reports it unreachable). */
  onReplay?: (id: string, outcome: ReplayOutcome) => void;
  /** Injected in tests; default {@link playwrightCanvasShooter}. */
  shoot?: CanvasShooter;
  /** How many shots to keep in memory (default 64). */
  cacheSize?: number;
  /** The project's folder: shots are kept on disk under its `.inspa/cache/shots/`, keyed by its source. Omitted = memory only. */
  root?: string;
  /** The project's source fingerprint (tests); default {@link sourceFingerprint} of `root`, re-read at most every second. */
  fingerprint?: () => Promise<string>;
  /** How many shots run at once (default 8: a page mostly waits for its network, and a cold dev server answers the first ones together). */
  concurrency?: number;
  /** The pages to shoot as the API starts, under the keys of the editor's first tiles of them (#1631); off by default. */
  warm?: () => Promise<readonly string[]>;
  /** What the pictures nobody asked for yet wait for: something the computer has to do first. */
  hold?: () => Promise<unknown> | undefined;
}

/** An option (variant) to shoot: where its dev server runs and the folder its source is in. */
export interface ShotOption {
  url: string;
  /** The option's app folder in its worktree; its source fingerprint keys its shots. Omitted: keyed by `url` only. */
  root?: string;
}

export interface CanvasShotApi {
  handle(req: IncomingMessage, res: ServerResponse, path: string): boolean;
  /** Frame snapshots (#439, frame-snapshots.ts) take their shots here: the same browser, limit and caches. */
  frames: FrameShots;
  /** When the newest shot served for `route` (its path) was taken, ISO; undefined before one (FR-8 snapshot). */
  takenAt(route: string): string | undefined;
  /** Waits for the shots being written to disk, so the folder can be removed after. */
  close(): Promise<void>;
}

/** What one frame shows: its route, size, forced theme and the viewer's colour scheme. */
export interface FrameShotSpec {
  route: string;
  width: number;
  height: number;
  theme: string | null;
  scheme: "light" | "dark" | null;
}

/** Shots of this project's app for frame snapshots, keyed like `GET /api/canvas/shot` with no `v`. */
export interface FrameShots {
  /** The project's source fingerprint. `fresh`: read it again now, not the one memoised in the last second. */
  fingerprint(fresh?: boolean): Promise<string>;
  /** Which sample data answers the app now: it changes with no edit to the code. */
  data?(): string;
  /** The shot of `spec` at source `source`, from memory or disk only (null when not taken), and when it was taken. */
  peek(spec: FrameShotSpec, source: string): Promise<{ png: Buffer; takenAt: number } | null>;
  /** Take the shot of `spec` at source `source` (or reuse the one already taken). */
  take(spec: FrameShotSpec, source: string): Promise<Buffer>;
  /** A state's thumbnail (#1456) at build `build`, from memory or disk only; null when not rendered. */
  peekThumb(spec: StateThumbSpec, build: string): Promise<Buffer | null>;
  /** Render a state's thumbnail at build `build` (or reuse the one already rendered); the same limit as every shot. */
  thumb(spec: StateThumbSpec, build: string): Promise<Buffer>;
  /**
   * The app's declared data states (#291, `window.__INSPA__.dataStates`, what the overlay sends in `inspa:ready`), read
   * from the last page of this project's app the screenshot browser loaded (#1873): null when it declares none,
   * undefined while no page has been loaded. Asking while unknown loads the app's `/` once, past the shot caches.
   */
  dataStates(): DataStates | null | undefined;
  /** Called when the app's declared data states are first known or change. Returns the unsubscribe. */
  onDataStates(fn: () => void): () => void;
}

/** One frame state to picture (#1456): the screen's route and width, and the state (a fixture state or a pin). */
export interface StateThumbSpec {
  route: string;
  /** The screen's viewport width: the page is laid out at it, then scaled down. */
  width: number;
  state: string;
  /**
   * The route with the state applied, as the editor's state row loads it (#1873): a declared state's own query
   * (`/invoices?state=empty`), a held request state's `__inspa_requests`. Absent: the state goes on the URL as
   * `__inspa_state` (a fixtures file or saved state), or a pin replays its recipe.
   */
  at?: string;
}

/** A page's `window.__INSPA__.dataStates` if well-formed (overlay `parseDataStates`): a short query, 1–12 short values. */
export function parsePageDataStates(v: unknown): DataStates | null {
  if (!v || typeof v !== "object") return null;
  const o = v as { query?: unknown; values?: unknown };
  if (typeof o.query !== "string" || !/^[\w.-]{1,64}$/.test(o.query) || !Array.isArray(o.values)) return null;
  const values: string[] = [];
  for (const x of o.values) {
    if (typeof x !== "string" || !/^[\w.-]{1,64}$/.test(x) || values.includes(x)) continue;
    values.push(x);
    if (values.length === 12) break;
  }
  return values.length ? { query: o.query, values } : null;
}

/**
 * The viewport a thumbnail is shot at: the screen's width (rounded to a multiple of 22) and the thumbnail's 22:15
 * aspect, so scaling it to {@link FRAME_STATE_THUMB_WIDTH} × {@link FRAME_STATE_THUMB_HEIGHT} is exact.
 */
export function thumbViewport(width: number): { width: number; height: number } {
  const u = Math.min(Math.floor(MAX_SHOT_SIDE / 22), Math.max(Math.ceil(MIN_SHOT_SIDE / 15), Math.round(width / 22)));
  return { width: u * 22, height: u * 15 };
}

export const MIN_SHOT_SIDE = 100;
/**
 * The tiles the warm-up takes (#1631): the editor's first tile of a page on a first open is `w=1280&h=800&v=s-0` (a new
 * canvas's frame size; the editor's `SHOT_BOOT` "s" and reload count 0, packages/ui/src/CanvasShot.tsx), in the
 * look the editor last asked for. A tile of another size just misses; one of another theme ends the warm-up.
 */
const WARM_SIZE = { width: 1280, height: 800 };
const WARM_V = "s-0";
export const MAX_SHOT_SIDE = 4000;
const THEME_RE = /^[A-Za-z0-9_-]{1,64}$/;
/** A variant id: `dense-pill-a` (core `slugify` plus a letter). */
const OPTION_RE = /^[A-Za-z0-9_-]{1,128}$/;
/** Shots kept on disk; the oldest go past this. */
export const MAX_DISK_SHOTS = 300;
/** The disk cache's folder under the project. */
export const SHOT_CACHE_DIR = path.join(".inspa", "cache", "shots");

function parseLook(text: string): { theme: string | null; scheme: "light" | "dark" | null } | null {
  try {
    const { theme, scheme } = JSON.parse(text) as { theme?: unknown; scheme?: unknown };
    return {
      theme: typeof theme === "string" && THEME_RE.test(theme) ? theme : null,
      scheme: scheme === "light" || scheme === "dark" ? scheme : null,
    };
  } catch {
    return null;
  }
}

export interface ParsedShot {
  route: string;
  width: number;
  height: number;
  theme: string | null;
  scheme: "light" | "dark" | null;
  branch: "main" | null;
  /** `option=<variant id>`: shoot that option's dev server (#331). */
  option: string | null;
  /** `state=<state id>` (#440): shoot the frame in that state (a pin replays its recipe). */
  state?: string;
  v: string;
}

/** Validate the query string. Returns an error message for a bad request. */
export function parseShotQuery(params: URLSearchParams): ParsedShot | { error: string } {
  const route = params.get("route") ?? "/";
  if (!route.startsWith("/") || route.startsWith("//")) return { error: `"route" must be a path like /invoices` };
  const width = Number(params.get("w"));
  const height = Number(params.get("h"));
  const ok = (n: number) => Number.isInteger(n) && n >= MIN_SHOT_SIDE && n <= MAX_SHOT_SIDE;
  if (!ok(width) || !ok(height))
    return {
      error: `"w" and "h" must be whole numbers from ${MIN_SHOT_SIDE} to ${MAX_SHOT_SIDE}`,
    };
  const theme = params.get("theme") || null;
  if (theme !== null && !THEME_RE.test(theme)) return { error: `"theme" is not a theme name` };
  const b = params.get("branch") || null;
  if (b !== null && b !== "main") return { error: `"branch" must be "main" or omitted` };
  const scheme = params.get("scheme") || null;
  if (scheme !== null && scheme !== "light" && scheme !== "dark") return { error: `"scheme" must be "light" or "dark"` };
  const option = params.get("option") || null;
  if (option !== null && !OPTION_RE.test(option)) return { error: `"option" is not an option id` };
  if (option !== null && b !== null) return { error: `"option" and "branch" can't both be given` };
  const state = params.get("state") || null;
  if (state !== null && !FrameStateIdSchema.safeParse(state).success) return { error: `"state" is not a state id` };
  if (state !== null && (b !== null || option !== null)) return { error: `"state" can't be given with "branch" or "option"` };
  return {
    ...(state !== null ? { state } : {}),
    route,
    width,
    height,
    theme,
    scheme,
    branch: b,
    option,
    v: (params.get("v") ?? "").slice(0, 64),
  };
}

/** A tiny LRU (Map keeps insertion order). */
class Lru<V> {
  private readonly map = new Map<string, V>();
  constructor(private readonly max: number) {}
  get(k: string): V | undefined {
    const v = this.map.get(k);
    if (v !== undefined) {
      this.map.delete(k);
      this.map.set(k, v);
    }
    return v;
  }
  set(k: string, v: V): void {
    this.map.delete(k);
    this.map.set(k, v);
    while (this.map.size > this.max) this.map.delete(this.map.keys().next().value as string);
  }
}

/** Folders that are never the app's source (dependencies, builds, caches, Inspa's own scratch folder). */
const NOT_SOURCE = new Set(["node_modules", "dist", "build", "out", "coverage", "target", "vendor"]);
/** Most files the fingerprint looks at: past this, the rest of a huge tree is not walked. */
const MAX_FINGERPRINT_FILES = 20_000;

/**
 * The project's source fingerprint: a hash of every source file's path, size and modification time (no file is read).
 * Hidden folders and files (`.git`, `.inspa`, `.next`, ...) and NOT_SOURCE folders are skipped. Any change to the app's
 * files (an edit, a pull, a branch switch) changes it.
 */
export async function sourceFingerprint(root: string, max = MAX_FINGERPRINT_FILES): Promise<string> {
  const entries: string[] = [];
  const walk = async (dir: string, rel: string): Promise<void> => {
    if (entries.length >= max) return;
    let list;
    try {
      list = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    list.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    const files = list.filter((e) => e.isFile() && !e.name.startsWith("."));
    const stats = await Promise.all(files.map((f) => stat(path.join(dir, f.name)).catch(() => null)));
    files.forEach((f, i) => {
      const s = stats[i];
      if (s && entries.length < max) entries.push(`${rel}${f.name}\0${s.size}\0${Math.round(s.mtimeMs)}`);
    });
    for (const e of list) {
      if (!e.isDirectory() || e.name.startsWith(".") || NOT_SOURCE.has(e.name)) continue;
      await walk(path.join(dir, e.name), `${rel}${e.name}/`);
    }
  };
  await walk(root, "");
  return createHash("sha1").update(entries.join("\n")).digest("hex").slice(0, 16);
}

/** Runs at most `n` at a time, in the order asked; `later` ones only when nothing else waits. */
function limiter(n: number) {
  let running = 0;
  const waiting: (() => void)[] = [];
  const waitingLater: (() => void)[] = [];
  return async <T>(fn: () => Promise<T>, later = false): Promise<T> => {
    if (running >= n) await new Promise<void>((r) => (later ? waitingLater : waiting).push(r));
    running++;
    try {
      return await fn();
    } finally {
      running--;
      (waiting.shift() ?? waitingLater.shift())?.();
    }
  };
}

export function createCanvasShotApi(opts: CanvasShotApiOptions): CanvasShotApi {
  const concurrency = Math.max(1, opts.concurrency ?? 8);
  // The app's declared data states (#1873), read from each page of this project's app the shooter loads.
  let declared: DataStates | null | undefined;
  const declaredListeners = new Set<() => void>();
  const appOrigin = (() => {
    try {
      return new URL(opts.appUrl).origin;
    } catch {
      return "";
    }
  })();
  const ofApp = (url: string) => {
    try {
      return new URL(url).origin === appOrigin;
    } catch {
      return false;
    }
  };
  const settle = (next: DataStates | null) => {
    if (declared !== undefined && JSON.stringify(next) === JSON.stringify(declared)) return;
    declared = next;
    for (const fn of declaredListeners) fn();
  };
  const learn: PageFacts = (url, facts) => {
    if (ofApp(url)) settle(parsePageDataStates(facts.dataStates));
  };
  const owned = opts.shoot ? undefined : createPlaywrightCanvasShooter(60_000, concurrency);
  const shootPage = opts.shoot ?? owned!.shoot;
  const shoot = async (req: CanvasShotRequest, onNote?: (note: ShotNote) => void, onTheme?: (theme: string) => void): Promise<Buffer> => {
    const png = await shootPage(req, (url, facts) => {
      learn(url, facts);
      if (facts.note) onNote?.(facts.note);
      if (facts.theme) onTheme?.(facts.theme);
    });
    // A page of this app that said nothing declares nothing.
    if (declared === undefined && ofApp(req.url)) settle(null);
    return png;
  };
  const cache = new Lru<Buffer>(opts.cacheSize ?? 64);
  const inflight = new Map<string, Promise<Buffer>>();
  /** What is wrong with the last picture taken under a key. */
  const notes = new Map<string, ShotNote>();
  /** The theme the page of a picture was in. */
  const themes = new Map<string, string>();
  const limit = limiter(concurrency);
  const diskDir = opts.root ? path.join(opts.root, SHOT_CACHE_DIR) : null;
  const pinnedState =
    opts.pinnedState ??
    (async (id: string) => {
      if (!opts.root || !id.startsWith("pin-")) return undefined;
      const { workspace } = await loadWorkspace(opts.root);
      for (const screen of workspace.screens) {
        const pin = screen.pinned?.find((x) => x.id === id);
        if (pin) return pin.recipe;
      }
      return undefined;
    });
  let closed = false;
  /** When each kept shot was taken (ms), by cache key; and the newest served per route path (FR-8). */
  const shotAt = new Map<string, number>();
  const routeAt = new Map<string, number>();
  const noteTaken = (key: string, ms: number) => {
    shotAt.delete(key);
    shotAt.set(key, ms);
    if (shotAt.size > 1000) shotAt.delete(shotAt.keys().next().value!);
  };
  const readKept = async (key: string, file: string | null): Promise<Buffer | null> => {
    if (!file) return null;
    const kept = await readFile(file).catch(() => null);
    if (kept) {
      const theme = await readFile(themeFile(file), "utf8").catch(() => "");
      if (theme) themes.set(key, theme);
    }
    if (kept) noteTaken(key, (await stat(file).catch(() => null))?.mtimeMs ?? Date.now());
    return kept;
  };

  // The fingerprint, re-read at most once a second (a canvas asks for all its shots at once).
  let fp: { at: number; value: Promise<string> } | null = null;
  const fingerprint = async (fresh = false): Promise<string> => {
    if (opts.fingerprint) return opts.fingerprint();
    if (!opts.root) return "";
    return (await codeFingerprint(opts.root, fresh)) + sampleVersion(sampleDirOf(opts.root));
  };
  const codeFingerprint = (root: string, fresh: boolean): Promise<string> => {
    const now = Date.now();
    if (fresh || !fp || now - fp.at > 1000)
      fp = {
        at: now,
        value: sourceFingerprint(root).catch(() => String(now)),
      };
    return fp.value;
  };

  // An option's source fingerprint (#331), per folder, re-read at most once a second like the project's.
  const optionFps = new Map<string, { at: number; value: Promise<string> }>();
  const optionFingerprint = (root: string): Promise<string> => {
    const now = Date.now();
    const memo = optionFps.get(root);
    if (memo && now - memo.at <= 1000) return memo.value;
    const value = sourceFingerprint(root).catch(() => String(now));
    optionFps.set(root, { at: now, value });
    if (optionFps.size > 32) optionFps.delete(optionFps.keys().next().value!);
    return value;
  };

  /** Shots being written under `diskDir`: `close()` waits for them (a shot that ends after close is not written). */
  const pending = new Set<Promise<unknown>>();
  const track = (p: Promise<unknown>): void => {
    const done = p.catch(() => undefined).finally(() => pending.delete(done));
    pending.add(done);
  };

  /** Where a shot is kept on disk; null for one that is not kept (no root, or the main app's). */
  const diskFile = (etag: string | null) => (diskDir && etag ? path.join(diskDir, `${etag}.png`) : null);
  let writes = 0;
  const toDisk = async (etag: string | null, png: Buffer, theme?: string) => {
    const file = diskFile(etag);
    // After close() nothing is written: the project folder may be going away.
    if (!file || !diskDir || closed) return;
    try {
      await mkdir(diskDir, { recursive: true });
      if (theme) await writeFile(themeFile(file), theme);
      const tmp = `${file}.${process.pid}.tmp`;
      await writeFile(tmp, png);
      await rename(tmp, file);
      if (++writes % 20 === 0) await prune(diskDir);
    } catch {
      /* a cache: a shot not kept is taken again next time */
    }
  };

  /**
   * The newest shot asked for of each picture (`keyOf`'s `same`: a route, size, theme and source, any `v`), so a
   * request under another `v` of the same source can be answered with it (#1631).
   */
  const newest = new Map<string, { key: string; etag: string }>();
  const noteNewest = (same: string, key: string, etag: string) => {
    newest.delete(same);
    newest.set(same, { key, etag });
    if (newest.size > 256) newest.delete(newest.keys().next().value!);
  };
  /** That shot, from memory or joining it in flight; null when there is none. */
  const sameSource = async (same: string, key: string): Promise<{ png: Buffer; key: string; etag: string } | null> => {
    // Without a source fingerprint (no project root) `v` is the only thing that tells an edit apart: never.
    if (!opts.root && !opts.fingerprint) return null;
    const near = newest.get(same);
    if (!near || near.key === key) return null;
    const png = cache.get(near.key) ?? (await inflight.get(near.key)?.catch(() => null)) ?? null;
    return png ? { png, ...near } : null;
  };

  const get = (key: string, etag: string | null, req: CanvasShotRequest, later = false): Promise<Buffer> => {
    const hit = cache.get(key);
    if (hit) return Promise.resolve(hit);
    const pending = inflight.get(key);
    if (pending) return pending;
    const p = (async () => {
      const kept = await readKept(key, diskFile(etag));
      if (kept) return kept;
      const before = notes.get(key);
      notes.delete(key);
      const png = await limit(
        () =>
          shoot(
            req,
            (note) => notes.set(key, note),
            (theme) => themes.set(key, theme),
          ),
        later,
      );
      // Still "loading" the second time: that is how the page looks (a dot that always pulses).
      const now = notes.get(key);
      if (before === "busy" && now === "busy") notes.delete(key);
      // A state's small picture of a page that went blank or broke twice is what that state looks like, for this source.
      if (req.scaleTo && now && before === now) cache.set(key, png);
      noteTaken(key, Date.now());
      // A picture that isn't the page as it should be is taken again next time, never kept as if it were.
      if (!notes.has(key)) track(toDisk(etag, png, themes.get(key)));
      return png;
    })().then(
      (png) => {
        const note = notes.get(key);
        if (!note || note === "missing") cache.set(key, png);
        inflight.delete(key);
        return png;
      },
      (e: unknown) => {
        inflight.delete(key);
        throw e;
      },
    );
    inflight.set(key, p);
    return p;
  };

  /** From memory or disk only; null when the shot has not been taken. */
  const cached = async (key: string, etag: string | null): Promise<Buffer | null> => {
    const hit = cache.get(key);
    if (hit) return hit;
    const pending = inflight.get(key);
    if (pending) return pending.catch(() => null);
    const kept = await readKept(key, diskFile(etag));
    if (kept) cache.set(key, kept);
    return kept;
  };

  /** The cache key and ETag of a shot of this project's app (not the main app's). */
  const keyOf = (
    url: string,
    width: number,
    height: number,
    theme: string | null,
    scheme: "light" | "dark" | null,
    v: string,
    source: string,
    recipe?: StateRecipe,
  ) => {
    // A pinned state's recipe is part of the key: a re-recorded pin never shows the old picture.
    const key = JSON.stringify([`${SHOT_SCALE}x`, url, width, height, theme, scheme, v, source, ...(recipe ? [recipe] : [])]);
    return {
      key,
      etag: createHash("sha1").update(key).digest("hex").slice(0, 24),
      // The same picture of the same source under any `v` (#1631): what a request under a new one may answer with.
      same: JSON.stringify([url, width, height, theme, scheme, source, ...(recipe ? [recipe] : [])]),
    };
  };

  const frameRequest = (spec: FrameShotSpec): CanvasShotRequest => ({
    url: shotUrl(opts.appUrl, spec.route),
    width: spec.width,
    height: spec.height,
    theme: spec.theme,
    scheme: spec.scheme,
  });
  /** A state thumbnail's request and key (#1456): a pin on its recipe's route over its base state, else the state on the URL. */
  const thumbRequest = async (spec: StateThumbSpec, build: string) => {
    const recipe = await pinnedState(spec.state);
    // `live` is the app's own data: no state parameter. A state the editor loads on its own query (`at`) goes there.
    const stateParam = recipe ? recipe.state : spec.state === "live" ? null : spec.state;
    const url = !recipe && spec.at ? shotUrl(opts.appUrl, spec.at) : withState(shotUrl(opts.appUrl, recipe ? recipe.route : spec.route), stateParam);
    const view = thumbViewport(spec.width);
    const req: CanvasShotRequest = {
      url,
      ...view,
      theme: null,
      scheme: null,
      scaleTo: { width: FRAME_STATE_THUMB_WIDTH, height: FRAME_STATE_THUMB_HEIGHT },
      ...(recipe ? { recipe } : {}),
    };
    return { req, ...keyOf(url, view.width, view.height, null, null, `thumb:${spec.state}`, build, recipe) };
  };
  const held = async () => {
    for (let wait = opts.hold?.(); wait && !closed; wait = opts.hold?.()) await wait;
  };
  let probed = false;
  const frames: FrameShots = {
    fingerprint: (fresh) => fingerprint(fresh),
    data: () => (opts.root ? sampleVersion(sampleDirOf(opts.root)) : ""),
    dataStates() {
      // Unknown, and no shot on its way will tell (every one so far came from the caches): load the app's `/` once to read it.
      if (declared === undefined && !probed && !inflight.size && !closed && !opts.shoot) {
        probed = true;
        const req = frameRequest({ route: "/", width: WARM_SIZE.width, height: WARM_SIZE.height, theme: null, scheme: null });
        void limit(() => (closed ? Promise.resolve(null) : shoot(req))).catch(() => undefined);
      }
      return declared;
    },
    onDataStates(fn) {
      declaredListeners.add(fn);
      return () => declaredListeners.delete(fn);
    },
    async peekThumb(spec, build) {
      const { key, etag } = await thumbRequest(spec, build);
      return cached(key, etag);
    },
    async thumb(spec, build) {
      if (closed) throw new Error("the canvas shots are closed");
      // A pin's replay here never changes its reachability: that is the live frame's and the canvas shot's to say, and
      // a background render must not race the frame the designer is looking at. A failed one just has no picture.
      await warmed; // the pages on the canvas first
      const { req, key, etag } = await thumbRequest(spec, build);
      await held();
      if (closed) throw new Error("the canvas shots are closed");
      return get(key, etag, req, true);
    },
    async peek(spec, source) {
      const req = frameRequest(spec);
      const { key, etag } = keyOf(req.url, req.width, req.height, req.theme, req.scheme ?? null, "", source);
      const png = await cached(key, etag);
      if (!png) return null;
      const file = diskFile(etag);
      const kept = file ? await stat(file).catch(() => null) : null;
      return { png, takenAt: kept ? Math.round(kept.mtimeMs) : Date.now() };
    },
    take(spec, source) {
      if (closed) return Promise.reject(new Error("the canvas shots are closed"));
      const req = frameRequest(spec);
      const { key, etag } = keyOf(req.url, req.width, req.height, req.theme, req.scheme ?? null, "", source);
      return get(key, etag, { ...req, source });
    },
  };

  // Warm-up (#1631): each shot is taken under the key of the editor's first tile of that page, so that tile's first
  // request (under any `v` of the same source) finds it in the cache or joins the shot still being taken. The source is
  // read before each one: a cold dev server may write files (a generated route tree). close() closes the browser,
  // which ends a warm-up still loading.
  let warming = true;
  // In the theme the canvas was last looked at in: its first tiles are asked for in it again.
  type Look = { theme: string | null; scheme: "light" | "dark" | null };
  const lookFile = diskDir ? path.join(diskDir, "look.json") : null;
  let look: Look = { theme: null, scheme: null };
  const lookRead = (async () => {
    const kept = lookFile ? await readFile(lookFile, "utf8").catch(() => "") : "";
    const q = parseLook(kept);
    if (q) look = q;
  })();
  const lookedAt = (next: Look) => {
    if (next.theme === look.theme && next.scheme === look.scheme) return;
    warming = false; // these pictures are not the ones it takes
    look = next;
    if (lookFile && diskDir && !closed) track(lookRead.then(() => mkdir(diskDir, { recursive: true })).then(() => writeFile(lookFile, JSON.stringify(next))));
  };
  const warmed = opts
    .warm?.()
    .then(async (routes) => {
      await lookRead;
      const { theme, scheme } = look;
      const left = [...routes];
      const work = async () => {
        for (let route = left.shift(); route !== undefined && warming && !closed; route = left.shift()) {
          await held();
          if (closed) return;
          const req = frameRequest({ route, ...WARM_SIZE, theme, scheme });
          const { key, etag, same } = keyOf(req.url, req.width, req.height, theme, scheme, WARM_V, (req.source = await fingerprint()));
          noteNewest(same, key, etag);
          await get(key, etag, req, true).catch(() => undefined);
        }
      };
      return Promise.all(Array.from({ length: concurrency }, work));
    })
    .catch(() => undefined);

  const send = (res: ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    });
    res.end(JSON.stringify(body));
  };

  return {
    handle(req, res, urlPath) {
      if (urlPath !== "/api/canvas/shot") return false;
      if (req.method !== "GET" && req.method !== "HEAD") {
        send(res, 405, { error: "method not allowed" });
        return true;
      }
      const q = parseShotQuery(new URL(req.url ?? "/", "http://x").searchParams);
      if ("error" in q) {
        send(res, 400, q);
        return true;
      }
      const option = q.option ? opts.option?.(q.option) : undefined;
      if (q.option && !option) {
        send(res, 404, { error: "that option isn't in the current set" });
        return true;
      }
      const base = option ? option.url : q.branch === "main" ? opts.mainUrl?.() : opts.appUrl;
      if (!base) {
        send(res, 409, {
          error: "the main app isn't running (start Compare with main)",
        });
        return true;
      }
      if (!q.option && !q.branch && !q.state) lookedAt({ theme: q.theme, scheme: q.scheme });
      void (async () => {
        // A state (#440): a pin is shot on its recipe's route over its base state, then replayed; any other state id
        // is a fixture state, on the URL.
        const recipe = q.state ? await pinnedState(q.state) : undefined;
        const stateParam = recipe ? recipe.state : (q.state ?? null);
        const url = withState(shotUrl(base, recipe ? recipe.route : q.route), stateParam);
        const shot: CanvasShotRequest = {
          url,
          width: q.width,
          height: q.height,
          theme: q.theme,
          scheme: q.scheme,
          ...(recipe ? { recipe } : {}),
        };
        // The main app is another checkout: its source is not this project's, so its shots are not kept on disk.
        // An option's shots are keyed by its own worktree's source (#331), so they are kept like the project's.
        const optionSource = option ? `option:${q.option}:${option.root ? await optionFingerprint(option.root) : base}` : null;
        const source = optionSource ?? (q.branch === "main" ? `main:${base}` : await fingerprint());
        if (source && q.branch !== "main" && (!option || option.root)) shot.source = source;
        const { key, etag, same } = keyOf(url, q.width, q.height, q.theme, q.scheme, q.v, source, recipe);
        let quoted = `"${etag}"`;
        if (req.headers["if-none-match"] === quoted) {
          res.writeHead(304, {
            ...(themes.has(key) ? { [SHOT_THEME_HEADER]: themes.get(key) } : {}),
            etag: quoted,
            "cache-control": "private, no-cache",
          });
          return res.end();
        }
        const kept = q.branch === "main" || (option && !option.root) ? null : etag;
        let png: Buffer | null = null;
        let from = key;
        // Asked under a new `v` with the source unchanged (#1631: the editor's reload count also moves when its frames
        // first load): the picture already taken of it, as a shot of the same source looks the same. The source is
        // read again first, so a hot reload after an edit is never answered with the picture from before it.
        const near = !option && q.branch !== "main" && !cache.get(key) && newest.has(same) ? await sameSource(same, key) : null;
        if (near && (await fingerprint(true)) === source) {
          png = near.png;
          from = near.key;
          quoted = `"${near.etag}"`;
        }
        if (!png) {
          if (!option && q.branch !== "main") noteNewest(same, key, etag);
          png = await get(key, kept, shot).then(
            (p) => {
              if (recipe && q.state) opts.onReplay?.(q.state, { ok: true });
              return p;
            },
            (e: unknown) => {
              if (e instanceof StateReplayError && q.state)
                opts.onReplay?.(q.state, { ok: false, reason: e.reason, ...(e.step !== undefined ? { step: e.step } : {}) });
              throw e;
            },
          );
        }
        // Frame status (FR-8) is about this session's app: an option's or main's shots don't count.
        const at = q.branch === "main" || option ? undefined : shotAt.get(key);
        if (at !== undefined) {
          const route = routePath(q.route);
          routeAt.set(route, Math.max(at, routeAt.get(route) ?? 0));
        }
        // The same key means the same app source: the browser keeps it and asks again (a 304 when nothing changed).
        const note = notes.get(from);
        // A picture to be taken again has no ETag: the browser would ask with it, and a 304 give it the same one back.
        const again = note && note !== "missing";
        res.writeHead(200, {
          ...(note ? { [SHOT_NOTE_HEADER]: note } : {}),
          ...(themes.has(from) ? { [SHOT_THEME_HEADER]: themes.get(from) } : {}),
          "content-type": "image/png",
          "content-length": png.length,
          ...(again ? { "cache-control": "no-store" } : { "cache-control": "private, no-cache", etag: quoted }),
        });
        res.end(req.method === "HEAD" ? undefined : png);
      })().catch((e: unknown) => {
        if (res.headersSent) return res.end();
        if (e instanceof StateReplayError) return send(res, 409, { error: e.message, reason: e.reason, ...(e.step !== undefined ? { step: e.step } : {}) });
        // A version just kept or thrown away takes its app with it: no picture, and nothing went wrong.
        if (q.option && opts.option?.(q.option)?.url !== base) {
          res.writeHead(204, { "cache-control": "no-store" });
          return res.end();
        }
        const unavailable = e instanceof ScreenshotsUnavailableError;
        send(res, unavailable ? 503 : 502, {
          error: e instanceof Error ? e.message : String(e),
        });
      });
      return true;
    },
    frames,
    takenAt(route) {
      const at = routeAt.get(routePath(route));
      return at === undefined ? undefined : new Date(at).toISOString();
    },
    async close() {
      closed = true;
      // A disk write still running would write into a folder its caller may remove next.
      while (pending.size) await Promise.all([...pending]);
      await owned?.close();
    },
  };
}

/** `url` with the frame-state parameter set (`__inspa_state`), or unchanged when `state` is null. */
function withState(url: string, state: string | null): string {
  if (!state) return url;
  const u = new URL(url);
  u.searchParams.set(FRAME_STATE_PARAM, state);
  return u.href;
}

/**
 * The viewport scaled down to `to` by the browser itself (#1456): CDP's `Page.captureScreenshot` with a clip scale, so
 * a thumbnail is the frame's own layout in small, not a narrow page. `to` has the viewport's aspect.
 */
async function scaledShot(
  page: { context(): { newCDPSession(p: unknown): Promise<{ send(m: string, p?: object): Promise<unknown>; detach(): Promise<void> }> } },
  width: number,
  height: number,
  to: { width: number; height: number },
): Promise<Buffer> {
  const cdp = await page.context().newCDPSession(page);
  try {
    const scale = to.width / width;
    const out = (await cdp.send("Page.captureScreenshot", {
      format: "png",
      clip: { x: 0, y: 0, width, height, scale: scale / SHOT_SCALE },
    })) as { data: string };
    return Buffer.from(out.data, "base64");
  } finally {
    await cdp.detach().catch(() => undefined);
  }
}

/** How long the headless page waits for the overlay's `inspa:state-restored` (its own waits are 4 s per step). */
const REPLAY_TIMEOUT_MS = 40_000;

/** Beside a kept picture: the theme its page was in. */
const themeFile = (png: string) => png.replace(/\.png$/, ".theme");

/** Keeps the newest MAX_DISK_SHOTS shots in `dir`. */
export async function prune(dir: string, max = MAX_DISK_SHOTS): Promise<void> {
  const names = (await readdir(dir).catch(() => [] as string[])).filter((n) => n.endsWith(".png"));
  if (names.length <= max) return;
  const withTime = await Promise.all(
    names.map(async (n) => ({
      n,
      t: (await stat(path.join(dir, n)).catch(() => null))?.mtimeMs ?? 0,
    })),
  );
  withTime.sort((a, b) => b.t - a.t);
  await Promise.all(
    withTime
      .slice(max)
      .flatMap((x) => [path.join(dir, x.n), themeFile(path.join(dir, x.n))])
      .map((file) => unlink(file).catch(() => undefined)),
  );
}

/** How long a loaded page must stop changing before it is shot (a chart drawing itself in). */
const SETTLE_MS = 300;
/** Longest a page that already shows content and no spinner waits for mutations to stop (an endless animation). */
const SETTLE_MAX_MS = 1_500;
/** Whether a page has drawn something of its own: a library's floating developer button is not the page. */
const DRAWN = `(b) => {
  if (b.innerText.trim()) return true;
  return [...b.querySelectorAll("img, svg, canvas, video, input, button")].some((e) => !e.closest(".tsqd-parent-container, .TanStackRouterDevtools, #react-scan-root"));
}`;
/** Whether it is still showing that it loads: a spinner, a skeleton, or the word alone. */
const BUSY = `(b) =>
  /^(loading|please wait)[ .\u2026]*$/i.test(b.innerText.trim()) ||
  [...b.querySelectorAll('[aria-busy="true"], .animate-spin, .animate-pulse')].some((e) => e.checkVisibility())`;
/**
 * Whether the page shows something and is done loading, as a script (this package has no DOM types): it has words or a
 * picture or a control, nothing on screen says it is still busy (a spinner, a skeleton), and it has not changed for
 * 300 ms (or 1.5 s since it showed content, so an endless animation cannot stall the shot). The first call starts
 * watching for changes; the observer disconnects once the page is ready.
 */
export const PAGE_READY = `(() => {
  const w = window;
  const now = performance.now();
  if (!w.__inspaObs) {
    w.__inspaChanged = now;
    w.__inspaReadyAt = null;
    const obs = new MutationObserver(() => { w.__inspaChanged = performance.now(); });
    obs.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
    w.__inspaObs = obs;
  }
  const b = document.body;
  const drawn = !!b && (${DRAWN})(b);
  const busy = drawn && (${BUSY})(b);
  if (!drawn || busy) {
    w.__inspaReadyAt = null;
    return false;
  }
  if (w.__inspaReadyAt === null) w.__inspaReadyAt = now;
  if (now - w.__inspaChanged < ${SETTLE_MS} && now - w.__inspaReadyAt < ${SETTLE_MAX_MS}) return false;
  w.__inspaObs.disconnect();
  return true;
})()`;
export const HIDE_DEV_OVERLAY = `(() => {
  if (document.querySelector("style[data-inspa-shot]")) return;
  const s = document.createElement("style");
  s.setAttribute("data-inspa-shot", "");
  s.textContent = "vite-error-overlay,nextjs-portal,#webpack-dev-server-client-overlay{display:none!important}";
  (document.head || document.documentElement).append(s);
})()`;
/** What was wrong with the page when its picture was taken, read just before it. `status` is its document's. */
export const PAGE_NOTE = (status: number) => `(() => {
  const b = document.body;
  const next = document.querySelector('meta[name="next-error"]');
  const text = b ? b.innerText.trim() : "";
  // An app that finds its pages in the browser answers every address: a short page that says so is one too. Not a menu
  // with a link to the app's 404 page.
  const lines = (s) => s.split("\\n").map((l) => l.trim());
  const links = new Set(text.length < 600 ? [...b.querySelectorAll("a, button, nav")].flatMap((e) => lines(e.innerText)) : []);
  const says = text.length < 600 && lines(text).some((l) => !links.has(l) && /^((error )?404\\b.{0,40}|(oops[!.,]* )?((this|the|that) )?(page|route) (was |is |could )?not (be )?found[.!]?|not found[.!]?|(sorry,? )?(we )?(can['’]?t|cannot|could ?n['’]?t) (seem to )?find (the|this|that) page.{0,40})$/i.test(l));
  // Not on the app's own 404 page, which is on the canvas to be designed.
  if ((${status === 404} || (next && next.content === "not-found") || says) && !/(^|[/_-])(404|not-?found)([/_-]|$)/i.test(location.pathname)) return "missing";
  // An error page of the server; not where Next then drew the page in the browser after all.
  if (${status >= 500} && !(window.__next_f && document.documentElement.id !== "__next_error__")) return "crashed";
  if (window.__INSPA__ && window.__INSPA__.crashed) return "crashed";
  if (!b || !(${DRAWN})(b)) return "blank";
  return (${BUSY})(b) ? "busy" : null;
})()`;
/** How long a loaded page may take to have the overlay in it. */
const OVERLAY_TIMEOUT_MS = 2_000;
/** How long a page may stay blank or busy once its network is quiet: past this it is drawn as it is. */
export const READY_TIMEOUT_MS = 4_000;

/** Whether the page the app was sent to is there and still, as {@link PAGE_READY}, once its document changed at all. */
const PAGE_MOVED = `!!window.__inspaObs && (window.__inspaChanged > window.__inspaFrom) && ${PAGE_READY}`;
/** How long an app may take to go to another page by itself before the page is loaded instead. */
const MOVE_TIMEOUT_MS = 4_000;
/** The same while the page's code or data is still on its way. */
const MOVE_LOAD_TIMEOUT_MS = 15_000;
/** Pages of one app that finds its pages in the browser: each costs a whole load, going on from there almost nothing. */
const APP_PAGES = 3;

/** What the helpers below need of a Playwright page. */
interface ScriptPage {
  evaluate(script: string): Promise<unknown>;
  waitForFunction(script: string, arg: undefined, options: { timeout: number }): Promise<unknown>;
}

/** Puts a loaded page into one of the app's own themes. */
export async function forceTheme(page: ScriptPage, theme: string): Promise<void> {
  // A string script: this package has no DOM types. The overlay answers its own window when not framed, and one
  // still on its way (a cold dev server) reads the window's name as it comes up.
  const msg = JSON.stringify({ type: "inspa:force-theme", version: PROTOCOL_VERSION, theme });
  await page.evaluate(`window.name = ${JSON.stringify(`inspa-theme:${theme}`)}; window.postMessage(${msg}, "*")`);
  const there = `!window.__INSPA__ || window.__INSPA__.theme === ${JSON.stringify(theme)}`;
  await page.waitForFunction(there, undefined, { timeout: OVERLAY_TIMEOUT_MS }).catch(() => undefined);
  // Let the page restyle.
  await page.evaluate("new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))");
}

/** Puts a loaded page back into a pinned state. Throws {@link StateReplayError}. */
export async function replayState(page: ScriptPage, recipe: StateRecipe): Promise<void> {
  // A pinned state (#440): the overlay replays the recipe and answers its own window (string script: no DOM types).
  const id = `shot-${Date.now().toString(36)}`;
  const msg = JSON.stringify({ type: "inspa:restore-state", version: PROTOCOL_VERSION, id, recipe });
  const answer = (await page.evaluate(
    `new Promise((resolve) => {
      const t = setTimeout(() => resolve({ ok: false, noAnswer: true }), ${REPLAY_TIMEOUT_MS});
      addEventListener("message", function on(e) {
        const d = e.data;
        if (!d || d.type !== "inspa:state-restored" || d.id !== ${JSON.stringify(id)}) return;
        clearTimeout(t);
        removeEventListener("message", on);
        resolve({ ok: !!d.ok, reason: d.reason, step: d.step });
      });
      window.postMessage(${msg}, "*");
    })`,
  )) as { ok: boolean; reason?: string; step?: number; noAnswer?: true };
  // No answer is not the pin's fault (no overlay in the page, say): a plain error (502), never "unreachable".
  if (answer.noAnswer) throw new Error("The page never answered the state replay (is the inspa overlay in it?)");
  if (!answer.ok) {
    const reason = (RESTORE_FAILURES as readonly string[]).includes(answer.reason ?? "") ? (answer.reason as RestoreFailure) : "invalid";
    throw new StateReplayError(reason, typeof answer.step === "number" ? answer.step : undefined);
  }
  await page.evaluate("new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))");
}

/**
 * The default shooter: the handoff's screenshot browser (Edge → Chrome → Playwright's Chromium,
 * #184), up to `pages` pages reused for every shot, closed after `idleMs` without a request.
 */
export function createPlaywrightCanvasShooter(idleMs = 60_000, pages = 1): { shoot: CanvasShooter; close(): Promise<void> } {
  type Browser = Awaited<ReturnType<ReturnType<typeof sharedScreenshotBrowser>["launch"]>>;
  type Context = Awaited<ReturnType<Browser["newContext"]>>;
  type Page = Awaited<ReturnType<Context["newPage"]>>;
  /** One context for every page: they share the HTTP cache, so only the first page loads the app's modules. */
  let context: Promise<Context> | undefined;
  /**
   * A page, and the app it runs when its server sends every address the same document (`doc`, with the app's source):
   * its other pictures are taken by going there inside the app, which costs a fraction of loading it all again.
   */
  interface Tab {
    page: Page;
    doc: string | null;
    /** Requests it is waiting for. */
    open: number;
  }
  /** Open pages not in use (at most `pages` are kept). */
  const free: Tab[] = [];
  /** By document: the tabs that run it or are loading it, whether one is loaded, and how often going on failed. */
  const apps = new Map<string, { tabs: number; ready: boolean; failed: number }>();
  let waiting: (() => void)[] = [];
  const wake = () => {
    const all = waiting;
    waiting = [];
    for (const f of all) f();
  };
  const leave = (tab: Tab) => {
    const app = tab.doc === null ? undefined : apps.get(tab.doc);
    tab.doc = null;
    if (app) app.tabs--;
    wake();
  };
  const tabOf = async (c: Context): Promise<Tab> => {
    const tab: Tab = { page: await c.newPage(), doc: null, open: 0 };
    tab.page.on("request", () => void tab.open++);
    const done = () => void (tab.open = Math.max(0, tab.open - 1));
    tab.page.on("requestfinished", done);
    tab.page.on("requestfailed", done);
    // An app that threw may be half gone: its next picture is of a new load.
    tab.page.on("pageerror", () => leave(tab));
    return tab;
  };
  /**
   * The document the server sends for `url`, when a picture of it can be taken from inside a running app. "crashed": the
   * server answered with an error and the browser gets nothing to draw the page with.
   */
  const docOf = async (c: Context, req: CanvasShotRequest): Promise<string | "crashed" | null> => {
    // A page that signs people in, reached from inside an app that has someone signed in, sends them on.
    if (!req.source || req.recipe || new URL(req.url).search || SIGN_IN_PAGE.test(new URL(req.url).pathname)) return null;
    const r = await c.request.get(req.url, { headers: { accept: "text/html" }, timeout: 30_000 }).catch(() => null);
    if (r && r.status() >= 500) {
      const text = await r.text();
      return text.startsWith("Inspa proxy:") || text.includes("__next_f") ? null : "crashed";
    }
    if (r?.status() !== 200) return null;
    return JSON.stringify([req.source, req.theme, req.scheme ?? null, new URL(req.url).origin, await r.text()]);
  };
  /** Go to `url` inside the running app. "same": it shows the same words after it, so only a load can tell. "stuck": it didn't go. */
  const goInside = async (tab: Tab, url: string): Promise<"there" | "same" | "stuck"> => {
    const to = new URL(url);
    const text = "document.body.innerText";
    const before = await tab.page.evaluate(text);
    if (new URL(tab.page.url()).pathname === to.pathname) return "same";
    tab.open = 0;
    await tab.page.evaluate(`(() => {
      window.__inspaObs?.disconnect();
      window.__inspaObs = null;
      ${PAGE_READY};
      // A moment earlier: an app that changes at once does so within the clock's own step.
      window.__inspaFrom = window.__inspaChanged -= 1;
      history.pushState(null, "", (window.__INSPA_HASH__ ? "/#" : "") + ${JSON.stringify(to.pathname)});
      dispatchEvent(new PopStateEvent("popstate", { state: null }));
    })()`);
    const from = Date.now();
    let still = 0;
    while (Date.now() - from < (tab.open ? MOVE_LOAD_TIMEOUT_MS : MOVE_TIMEOUT_MS)) {
      const there = tab.open === 0 && (await tab.page.evaluate(PAGE_MOVED));
      // Twice: a page's code arrives before the page does.
      if (there && ++still === 2) {
        const now = (await tab.page.evaluate(text)) as string;
        return now.trim() && now !== before ? "there" : "same";
      }
      if (!there) still = 0;
      await new Promise((r) => setTimeout(r, 100));
    }
    return "stuck";
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  let busy = 0;

  const close = async () => {
    if (timer) clearTimeout(timer);
    timer = undefined;
    const c = context;
    context = undefined;
    free.length = 0;
    apps.clear();
    wake();
    await (await c?.catch(() => undefined))
      ?.browser()
      ?.close()
      .catch(() => undefined);
  };

  const shoot: CanvasShooter = async (req, onPage) => {
    const { url, width, height, theme, scheme, recipe, scaleTo } = req;
    if (timer) clearTimeout(timer);
    busy++;
    let page: Page | undefined;
    let tab: Tab | undefined;
    try {
      context ??= sharedScreenshotBrowser()
        .launch()
        .then((b) => b.newContext({ deviceScaleFactor: SHOT_SCALE }));
      const c = await context.catch((e: unknown) => {
        context = undefined;
        throw e;
      });
      let doc = await docOf(c, req);
      // Loading the error again takes as long once more, and an app that can't start does it on every page.
      const failed = doc === "crashed";
      if (failed) doc = null;
      let inside = false;
      while (doc !== null) {
        const app = apps.get(doc) ?? { tabs: 0, ready: false, failed: 0 };
        apps.set(doc, app);
        const at = free.findIndex((t) => t.doc === doc);
        if (at >= 0 && app.failed < 2) {
          tab = free.splice(at, 1)[0]!;
          inside = true;
        } else if (app.failed < 2 && (app.tabs >= APP_PAGES || (app.tabs > 0 && !app.ready))) {
          await new Promise<void>((r) => waiting.push(r));
          continue;
        } else app.tabs++;
        break;
      }
      if (!tab) {
        const at = free.findIndex((t) => t.doc === null || t.doc !== doc);
        tab = at >= 0 ? free.splice(at, 1)[0]! : await tabOf(c);
        leave(tab);
        tab.doc = doc;
      }
      page = tab.page;
      await page.setViewportSize({ width, height });
      // The page is reused: set the colour scheme every time (the asked theme's; else the viewer's, light unless it is dark).
      await page.emulateMedia({ colorScheme: theme === "light" || theme === "dark" ? theme : (scheme ?? "light") });
      const app = doc === null ? undefined : apps.get(doc);
      if (inside) {
        const went = await goInside(tab, url).catch(() => "same" as const);
        inside = went === "there";
        if (app && went !== "same") app.failed = inside ? 0 : app.failed + 1;
      }
      let status = 200;
      const holdsLoading = new URL(url).searchParams.get("__inspa_requests") === "loading";
      if (failed) {
        await page.setContent("");
        status = 500;
      } else if (!inside) {
        await page.evaluate("window.name = ''").catch(() => undefined);
        const answer = await page.goto(url, { waitUntil: "load", timeout: 30_000 });
        // The proxy's own page saying the dev server is not there (yet) is not a picture of the app, nor one to keep.
        if (answer?.status() === 502 && (await answer.text()).startsWith("Inspa proxy:")) throw new Error("The app's dev server did not answer");
        // A page whose requests are held loading (#307, the Loading state) never goes idle: wait only a moment for it.
        if (!holdsLoading && !recipe) await page.evaluate(PAGE_READY).catch(() => undefined);
        await page.waitForLoadState("networkidle", { timeout: holdsLoading ? 800 : 5_000 }).catch(() => undefined);
        // A quiet network is not a drawn page: a cold dev server may still be about to reload it, or its data to arrive.
        if (!holdsLoading && !recipe) await page.waitForFunction(PAGE_READY, undefined, { timeout: READY_TIMEOUT_MS }).catch(() => undefined);
        status = answer?.status() ?? 200;
      }
      if (app && !app.ready) {
        app.ready = true;
        wake();
      }
      if (onPage) {
        // What the overlay sends in `inspa:ready` (#291): the app's declared data states (string script: no DOM types).
        const dataStates = await page.evaluate("(window.__INSPA__ && window.__INSPA__.dataStates) || null").catch(() => null);
        const note = holdsLoading || recipe ? null : ((await page.evaluate(PAGE_NOTE(status)).catch(() => null)) as ShotNote | null);
        if (!theme)
          await page.waitForFunction("!window.__INSPA__ || 'theme' in window.__INSPA__", undefined, { timeout: OVERLAY_TIMEOUT_MS }).catch(() => undefined);
        const shows = theme ? null : await page.evaluate("(window.__INSPA__ && window.__INSPA__.theme) || null").catch(() => null);
        onPage(url, { dataStates, ...(note ? { note } : {}), ...(typeof shows === "string" ? { theme: shows } : {}) });
      }
      if (theme) await forceTheme(page, theme);
      if (recipe) await replayState(page, recipe);
      // The dev server's own error screen and corner button are not the app's.
      await page.evaluate(HIDE_DEV_OVERLAY).catch(() => undefined);
      const png = scaleTo ? await scaledShot(page, width, height, scaleTo) : await page.screenshot({ type: "png", animations: "disabled" });
      // The replayed state stays in the page. So does the theme, but only pages asked for in it go on from there.
      if (recipe) leave(tab);
      if (free.length < pages) free.push(tab);
      else {
        leave(tab);
        await page.close().catch(() => undefined);
      }
      wake();
      return png;
    } catch (e) {
      // A replay that failed leaves a working page: keep it for the next shot.
      if (tab) leave(tab);
      if (e instanceof StateReplayError && page && tab) {
        if (free.length < pages) free.push(tab);
        else await page.close().catch(() => undefined);
        throw e;
      }
      // A page that failed is not used again; a browser that is gone starts over on the next shot. The others go on.
      await page?.close().catch(() => undefined);
      if (!(await context?.catch(() => undefined))?.browser()?.isConnected()) await close();
      throw e;
    } finally {
      busy--;
      if (!busy) {
        timer = setTimeout(() => void close(), idleMs);
        timer.unref?.();
      }
    }
  };
  return { shoot, close };
}
