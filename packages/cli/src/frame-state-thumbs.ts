/**
 * State thumbnails (FR-3 state menu, #1456; master doc › E04 Frames): a picture of each fixture state and each pinned
 * state (FR-10) of a screen, so the state menu shows the state, not a loading placeholder. The editor half is #1450.
 *
 * - Each picture is rendered once, off-screen, through the canvas shots (`canvas-shot-api.ts` `frames.thumb`: the same
 *   headless browser, after every other shot, memory and disk caches): the screen's route
 *   in that state, laid out at the screen's width and scaled down by the browser to 264 × 180 (2× of 132 × 90).
 * - It is keyed by route + state + the app's build: the project's source fingerprint when the route's pictures were
 *   last made, and a count of the edits that landed on that route since (`step.added` on the route, or with none;
 *   `step.moved` for undo and redo). Hot reloads (`hmr.applied`, `file.changed`) never re-render.
 * - {@link StateThumbs.url} answers the picture's URL only once its PNG exists (`/api/frames/<frame>/states/<state>/
 *   thumb.png?v=<key>`), else starts the render and answers undefined: a missing thumbnail means "not ready yet".
 *   When renders finish, `onReady(frameId)` is called (once per frame per burst), so the daemon can send the frame's
 *   report again and the editor never polls.
 *
 * - A state the editor loads on its own query (a declared state, a held request state; #1873) is pictured on that
 *   route (`at`), so the picture is what the editor's row shows. {@link StateThumbs.declared} is the app's declaration,
 *   read by the screenshot browser; when it is first known or changes, every frame asked about gets `onReady`.
 *
 * All work is in the daemon; the editor only loads finished PNGs.
 */
import { createHash } from "node:crypto";
import type { DaemonEvent, DataStates } from "@inspa/protocol";
import type { FrameShots, StateThumbSpec } from "./canvas-shot-api.js";
import type { EventBus } from "./event-bus.js";
import { routePath } from "./frame-status.js";

/** A screen as the thumbnails need it: its id, route and width (the canvas workspace's `screens[]`). */
export interface ThumbScreen {
  id: string;
  route: string;
  w?: number;
}

export interface StateThumbsOptions {
  /** The canvas shots' frame API; undefined until the server is up (no render then). */
  shots: () => FrameShots | undefined;
  /** Landed edits come from here (`step.added`, `step.moved`). */
  events: Pick<EventBus, "subscribe">;
  /** Renders for this frame finished: its states' report has new thumbnails. */
  onReady?: (frameId: string) => void;
  /** How long to wait for more renders of a frame before `onReady`, in ms (default 150). */
  readyDebounceMs?: number;
}

export interface StateThumbs {
  /** The picture's URL when its PNG is ready, else undefined (and its render starts). `at`: see StateThumbSpec. */
  url(screen: ThumbScreen, state: string, at?: string): Promise<string | undefined>;
  /** The picture's PNG when it is ready, else undefined; starts nothing. */
  peek(screen: ThumbScreen, state: string, at?: string): Promise<Buffer | undefined>;
  /** The picture's PNG, rendered now if it isn't yet. Null while there is no app to shoot. */
  png(screen: ThumbScreen, state: string, at?: string): Promise<Buffer | null>;
  /** The app's declared data states (#291): null for none, undefined while not known yet (`FrameShots.dataStates`). */
  declared(): DataStates | null | undefined;
  /** Stop listening for landed edits. */
  close(): void;
}

/** A render that failed (the app not up yet, say) is tried again after this long, in ms. */
const RETRY_FAILED_MS = 30_000;

/** The width a screen is laid out at when it has none. */
const DEFAULT_WIDTH = 1280;

export function createStateThumbs(opts: StateThumbsOptions): StateThumbs {
  /** Per route: the source fingerprint its pictures are of. Being read counts: a page's states ask for it all at once. */
  const source = new Map<string, Promise<string>>();
  /** Per route: how many edits landed on it. */
  const landed = new Map<string, number>();
  /** Renders running, by key; renders that failed, by key, with when (tried again after a while or a landed edit). */
  const rendering = new Map<string, Promise<Buffer | null>>();
  const failed = new Map<string, number>();
  const readyTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const debounce = opts.readyDebounceMs ?? 150;

  const bump = (route: string) => {
    landed.set(route, (landed.get(route) ?? 0) + 1);
    source.delete(route);
  };
  const off = opts.events.subscribe((f) => {
    const e = f.event as DaemonEvent;
    if (e.type === "step.added") {
      const route = e.step.route;
      if (route) bump(routePath(route));
      else for (const r of new Set([...source.keys(), ...landed.keys()])) bump(r);
    } else if (e.type === "step.moved") {
      for (const r of new Set([...source.keys(), ...landed.keys()])) bump(r);
    }
  });

  const build = async (shots: FrameShots, route: string): Promise<string> => {
    let fp = source.get(route);
    if (!fp) {
      fp = shots.fingerprint(true);
      source.set(route, fp);
      fp.catch(() => source.delete(route));
    }
    return `${await fp}:${landed.get(route) ?? 0}${shots.data?.() ?? ""}`;
  };

  const specOf = (screen: ThumbScreen, state: string, at?: string): StateThumbSpec => ({
    route: screen.route,
    width: screen.w && screen.w > 0 ? screen.w : DEFAULT_WIDTH,
    state,
    ...(at ? { at } : {}),
  });
  const keyOf = (spec: StateThumbSpec, b: string) =>
    createHash("sha1")
      .update(JSON.stringify([routePath(spec.route), spec.state, spec.width, b, ...(spec.at ? [spec.at] : [])]))
      .digest("hex")
      .slice(0, 16);

  const ready = (frameId: string) => {
    if (!opts.onReady || readyTimers.has(frameId)) return;
    const t = setTimeout(() => {
      readyTimers.delete(frameId);
      opts.onReady?.(frameId);
    }, debounce);
    t.unref?.();
    readyTimers.set(frameId, t);
  };

  const render = (shots: FrameShots, screen: ThumbScreen, spec: StateThumbSpec, b: string, key: string): Promise<Buffer | null> => {
    const running = rendering.get(key);
    if (running) return running;
    const p = shots
      .thumb(spec, b)
      .then(
        (png) => {
          ready(screen.id);
          return png;
        },
        () => {
          failed.set(key, Date.now());
          return null;
        },
      )
      .finally(() => rendering.delete(key));
    rendering.set(key, p);
    return p;
  };

  const urlFor = (screen: ThumbScreen, state: string, key: string) =>
    `/api/frames/${encodeURIComponent(screen.id)}/states/${encodeURIComponent(state)}/thumb.png?v=${key}`;

  /** Frames asked about: each is told when the app's declaration becomes known or changes (its states change). */
  const seen = new Set<string>();
  let offDeclared: (() => void) | undefined;
  const watch = (shots: FrameShots) => {
    offDeclared ??= shots.onDataStates(() => {
      for (const id of seen) ready(id);
    });
  };

  return {
    declared() {
      const shots = opts.shots();
      if (!shots) return undefined;
      watch(shots);
      return shots.dataStates();
    },
    async url(screen, state, at) {
      const shots = opts.shots();
      if (!shots) return undefined;
      watch(shots);
      seen.add(screen.id);
      const spec = specOf(screen, state, at);
      const b = await build(shots, routePath(screen.route));
      const key = keyOf(spec, b);
      // Rendering: not ready, and never wait for it (a report must not hang on a shot or a replay).
      if (rendering.has(key)) return undefined;
      if (await shots.peekThumb(spec, b)) return urlFor(screen, state, key);
      const failedAt = failed.get(key);
      if (failedAt === undefined || Date.now() - failedAt > RETRY_FAILED_MS) void render(shots, screen, spec, b, key);
      return undefined;
    },
    async peek(screen, state, at) {
      const shots = opts.shots();
      if (!shots) return undefined;
      return (await shots.peekThumb(specOf(screen, state, at), await build(shots, routePath(screen.route)))) ?? undefined;
    },
    async png(screen, state, at) {
      const shots = opts.shots();
      if (!shots) return null;
      const spec = specOf(screen, state, at);
      const b = await build(shots, routePath(screen.route));
      return (await shots.peekThumb(spec, b)) ?? (await shots.thumb(spec, b));
    },
    close() {
      off();
      offDeclared?.();
      for (const t of readyTimers.values()) clearTimeout(t);
      readyTimers.clear();
    },
  };
}
