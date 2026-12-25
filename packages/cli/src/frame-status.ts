/**
 * Frame status in the daemon (FR-8, #442; master doc › Canvas screens › E04 Frames › FR-8 Frame status): what the
 * proxy sees of the app (./proxy/app-signals.ts) turned into `@inspa/protocol`'s `frames.status.changed` and
 * `project.build.changed` on the event bus (./event-bus.ts). The engine sends the raw facts; the editor words them.
 *
 * - **Sign in**: a page navigation to a frame's route answered with a redirect to a sign-in route (`/login`,
 *   `/log-in`, `/signin`, `/sign-in`, `/sign_in`, `/auth…`, `/oauth`, `/sso`, as any segment of the path, or one of
 *   `signInRoutes`, from `inspa.config.json`: {@link configSignInRoutes}) sets every frame showing that route to `sign-in { from, to }`. The next page that route shows
 *   (a 2xx HTML answer once signed in, or a redirect to a page that is no sign-in) sets it back to `live`. A redirect to another origin (an identity provider,
 *   http or https) whose path is a sign-in path by the default segments (`/oauth/authorize`, `/o/oauth2/auth`,
 *   `/login`) is one too: `provider` is that origin and `to` the path and query there. The app's own `signInRoutes`
 *   are not matched on another origin. A client-side redirect (the app's own pushState / replaceState after load, no
 *   3xx) comes as the editor's `navigated { from, to }` report: into a sign-in route sets that one frame to
 *   `sign-in { from, to }`, and moving on from it to a page that isn't one sets it back to `live`.
 *
 * Frame ids are the canvas screens' ids and, for a report, the editor's frames made from a screen
 * (`<screen>~state-…`, `~size-…`, `~theme-…`, `~pin-…`: Spread and pinned state frames, FR-7 and FR-10, which the
 * editor keeps in its own view and the daemon never lists).
 * - **Snapshot**: the dev server refusing connections sets every frame to `snapshot { reason: "app-stopped" }` (a
 *   reset connection only when the probe then finds nothing listening: a kept-alive socket can be reset by a running
 *   server); a
 *   hot-reload socket it dropped sets them to `snapshot { reason: "relay-lost" }` once `probeDelayMs` passed with no
 *   answer from it since, or `app-stopped` when the probe then finds nothing listening. `takenAt` is the frame's last
 *   canvas shot (`takenAt(route)`, ./canvas-shot-api.ts), absent when it has none. The dev server answering again
 *   sets the frames this module put on a snapshot back to `live`.
 * - **Build broken**: the dev server's hot-reload messages (./build-status.ts) set the project's build status; one
 *   `project.build.changed` when it changes, however many frames heard the same error, and never a frame status.
 * - **Crashed**: the editor's report ({@link FrameStatusTracker.report}, `POST /api/frames/status`): the overlay's
 *   `inspa:frame-error`, relayed with the frame it came from. Its `source.file` is kept only when it is a file of the
 *   project. A frame on a snapshot keeps it (the page's own errors then are what the app stopping caused). A crash is
 *   cleared by the editor's `live` report (the frame loaded again), by Vite's `full-reload`, and by a Vite hot update
 *   of the file it was thrown in. Each of those runs the page's code again, and the overlay posts the error again
 *   when it still throws (a new load, or the updated module's new `?t=` URL, which its dedupe key carries). A webpack
 *   rebuild that ended with no errors (Next's `building` then `built`, webpack-dev-server's `invalid` then `ok`, read
 *   per socket, #950) clears every crash: it names no file, and the proxy's overlay forgets its errors on the same
 *   rebuild (`inspa:hot-update`, ./proxy/hot-update-tap.ts), so a page that still throws posts again. What a socket
 *   hears on connect (`sync`, `ok`) clears nothing, nor does a rebuild whose `hash` did not move. With Turbopack the
 *   page runs new code on a `turbopack-message`, so that clears every crash and its `built` clears nothing. Any other
 *   hot update leaves the crash: the overlay might not post it again, and the frame would read live over a blank page.
 *   Where the daemon hears no hot-reload socket (the Vite plugin, no proxy), the project's `file.changed` of that file
 *   ({@link FrameStatusTracker.filesChanged}) does the same: the plugin's overlay forgets its errors on every hot
 *   update, so it posts the error again when the page still throws. A crash reported in the last `fileChangeWindowMs`
 *   before the change is kept, since `file.changed` comes a debounce after the write and that report can be the page
 *   saying it still throws.
 *
 * Frames are the canvas's screens (`.inspa/workspace.json`, read with no side effect, a missing file being the default
 * layout); the base branch's screens (`branch: "main"`) show another app and are left out. A screen's route is matched
 * on its path alone (`/settings?x=1` is `/settings`; a trailing `/` does not count).
 *
 * Only what this module set is changed back, and only by the rule that set it: a sign-in by the next page of its route,
 * a snapshot by the dev server answering, a crash as above. A `live` report never clears a sign-in or a snapshot.
 */
import { readFile } from "node:fs/promises";
import net from "node:net";
import { defaultWorkspace, loadConfig, parseWorkspace, workspacePath } from "@inspa/core";
import {
  type DaemonEvent,
  type FrameStatus,
  type FrameStatusEntry,
  type FrameStatusReport,
  FrameStatusChangedEventSchema,
  type ProjectBuildStatus,
  ProjectBuildChangedEventSchema,
  type SnapshotReason,
} from "@inspa/protocol";
import { buildStatusOf, projectFile } from "./build-status.js";
import type { EventBus } from "./event-bus.js";
import type { AppSignal, HmrKind } from "./proxy/app-signals.js";

/** A frame on the canvas: its id and the route it shows. */
export interface FrameRef {
  id: string;
  route: string;
}

export interface FrameStatusOptions {
  /** Where the events go. */
  events: Pick<EventBus, "publish">;
  /** The project folder (its canvas screens, and the files a build error names). */
  root: string;
  /** The frames now; default the canvas's screens ({@link workspaceFrames}). */
  frames?: () => Promise<FrameRef[]>;
  /** When the last picture of a route was taken (ISO), for `snapshot.takenAt`. */
  takenAt?: (route: string) => string | undefined;
  /** More sign-in routes, matched on the exact path (`/account/enter`). */
  signInRoutes?: readonly string[];
  /** The clock, in ms (tests). */
  now?: () => number;
  /** A crash reported this long before a `file.changed` of its file is kept (default {@link FILE_CHANGE_WINDOW_MS}). */
  fileChangeWindowMs?: number;
  /** Whether the dev server takes connections now; default nothing (a dropped relay is then `relay-lost`). */
  probe?: () => Promise<boolean>;
  /** How long a dropped hot-reload socket waits for the dev server to answer before the frames go to snapshot. */
  probeDelayMs?: number;
  /** A publish that failed (a bug: the bus refuses events the schema refuses). */
  onError?: (e: unknown) => void;
}

export interface FrameStatusTracker {
  /** Hear one thing the proxy saw (`ProxyOptions.onAppSignal`). Never throws. */
  signal(signal: AppSignal): void;
  /** The project's build status as last published (`{ ok: true }` before any). */
  build(): ProjectBuildStatus;
  /** What this module last set a frame to; undefined for `live`. */
  status(frameId: string): FrameStatus | undefined;
  /** Every frame this module set to something other than `live`. */
  all(): FrameStatusEntry[];
  /**
   * The editor's report of what a frame's page did (`crashed` or `live` again). Resolves with the frame's status
   * after it, or null when `frameId` is not one of the frames.
   */
  report(report: FrameStatusReport): Promise<FrameStatus | null>;
  /**
   * The project's files changed (`file.changed`, root-relative POSIX paths): clears the crashes thrown in one of them,
   * except one reported in the last `fileChangeWindowMs`. Only for a daemon that hears no hot-reload socket (the Vite
   * plugin, no proxy): the proxy's Vite hot updates already do this, and other dev servers' overlays do not post an
   * error again after a hot update.
   */
  filesChanged(files: readonly string[]): void;
  /**
   * One hot-reload message the daemon heard on a socket of its own (the plugin path, ../vite-hmr-listener.ts, #1763):
   * read for the build only. No page loads code from that socket, so it clears no crash; on that path a crash is
   * cleared when its file changes ({@link filesChanged}).
   */
  buildMessage(via: HmrKind, message: unknown): void;
  /** Inspa started the dev server again: what the one before said of the build is over. */
  restarted(): void;
  /** Settles once the work started by the signals so far is done (tests). */
  idle(): Promise<void>;
  /** Stop the probe timer. */
  close(): void;
}

/** How long before a `file.changed` a crash report is taken as the page throwing after that change (ms). */
export const FILE_CHANGE_WINDOW_MS = 300;

/**
 * The project's own sign-in routes, `signInRoutes` in `inspa.config.json` (FR-8). A config inspa can't read gives none
 * and is passed to `warn`: frame status must not stop the daemon from starting.
 */
export function configSignInRoutes(root: string, warn?: (message: string) => void): string[] {
  try {
    return loadConfig(root).signInRoutes ?? [];
  } catch (e) {
    warn?.((e as Error).message);
    return [];
  }
}

/** What follows `<screen>~` in a frame the editor made from a screen: a spread state, size or theme, or a pinned state. */
const SCREEN_FRAME_SUFFIX = /^(?:state|size|theme|pin)-./;

/** The longest route a status carries (`@inspa/protocol`'s route cap). */
const MAX_ROUTE = 2000;

/** The default sign-in path segments. */
const SIGN_IN_SEGMENT = /^(?:log-?in|sign[-_]?in|auth|auth[-_].*|authenticate|authorize|oauth2?|sso)$/i;

/** A route's path, no query or fragment, no trailing `/` (but `/` itself), with a leading `/`. */
export function routePath(route: string): string {
  let p = route.split(/[?#]/)[0] ?? "";
  if (!p.startsWith("/")) p = `/${p}`;
  p = p.replace(/\/+$/, "");
  return p || "/";
}

/** Whether `route` is a sign-in page: a default segment (`/login`, `/auth/callback`, `/users/sign_in`) or one of `extra`. */
export function isSignInRoute(route: string, extra: readonly string[] = []): boolean {
  const p = routePath(route);
  if (extra.some((r) => routePath(r) === p)) return true;
  let segments: string[];
  try {
    segments = decodeURIComponent(p).split("/");
  } catch {
    segments = p.split("/");
  }
  return segments.some((s) => SIGN_IN_SEGMENT.test(s));
}

/** The canvas's screens of this session's app, read from `.inspa/workspace.json` without changing it. */
export async function workspaceFrames(root: string): Promise<FrameRef[]> {
  let screens = defaultWorkspace().screens;
  try {
    screens = parseWorkspace(JSON.parse(await readFile(workspacePath(root), "utf8"))).screens;
  } catch {
    /* missing or unreadable: the default layout (the app's `/`) */
  }
  return screens.filter((s) => s.branch !== "main").map((s) => ({ id: s.id, route: s.route }));
}

/** Whether something listens at `url`'s host and port (a TCP connect, `timeoutMs` at most). */
export function probeTcp(url: string, timeoutMs = 1000): Promise<boolean> {
  return new Promise((resolve) => {
    let u: URL;
    try {
      u = new URL(url);
    } catch {
      resolve(false);
      return;
    }
    const socket = net.connect({ host: u.hostname.replace(/^\[|\]$/g, ""), port: Number(u.port) || 80 });
    const done = (ok: boolean) => {
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeoutMs, () => done(false));
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
  });
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export function createFrameStatus(opts: FrameStatusOptions): FrameStatusTracker {
  const frames = opts.frames ?? (() => workspaceFrames(opts.root));
  const extra = opts.signInRoutes ?? [];
  const probeDelayMs = opts.probeDelayMs ?? 1000;
  const clock = opts.now ?? Date.now;
  const fileChangeWindowMs = opts.fileChangeWindowMs ?? FILE_CHANGE_WINDOW_MS;
  /** When each crashed frame last had a crash reported (`clock()`), the same crash again included. */
  const crashedAt = new Map<string, number>();
  /** Frames this module set to something other than `live`. */
  const set = new Map<string, FrameStatus>();
  let build: ProjectBuildStatus = { ok: true };
  /** Whether the frames are on a snapshot because of the app, and which time it went down (stale work checks it). */
  let down: SnapshotReason | null = null;
  let downGen = 0;
  /** Bumped whenever the dev server answers: a pending relay check that sees it changed does nothing. */
  let answers = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let closed = false;
  const pending = new Set<Promise<unknown>>();
  /** The hot-reload sockets (`AppSignal` `socket`) that said a webpack build started and not yet how it ended. */
  const rebuilding = new Set<number>();
  /** The hot-reload sockets that said `turbopack-connected` (Next with Turbopack). */
  const turbopack = new Set<number>();
  /** The last compilation `hash` each Next or webpack-hot-middleware socket heard with no errors (`sync`, `built`). */
  const lastHash = new Map<number, string>();
  /** A hot-reload socket closed: forget what it said. */
  const forgetSocket = (socket: number): void => {
    rebuilding.delete(socket);
    turbopack.delete(socket);
    lastHash.delete(socket);
  };

  const publish = (event: DaemonEvent): boolean => {
    try {
      opts.events.publish(event);
      return true;
    } catch (e) {
      opts.onError?.(e);
      return false;
    }
  };

  const setFrame = (frameId: string, status: FrameStatus): void => {
    const before = set.get(frameId) ?? { kind: "live" };
    if (same(before, status)) return;
    const event = FrameStatusChangedEventSchema.safeParse({ type: "frames.status.changed", frameId, status });
    if (!event.success || !publish(event.data)) return;
    if (status.kind === "live") set.delete(frameId);
    else set.set(frameId, status);
    if (status.kind !== "crashed") crashedAt.delete(frameId);
  };

  const track = (work: Promise<unknown>): void => {
    const p = work.catch((e: unknown) => opts.onError?.(e)).finally(() => pending.delete(p));
    pending.add(p);
  };

  const framesAt = async (route: string): Promise<FrameRef[]> => {
    const p = routePath(route);
    return (await frames()).filter((f) => routePath(f.route) === p);
  };

  const signIn = (from: string, to: string | null, provider?: string, offsite?: string): void => {
    if (isSignInRoute(from, extra)) return;
    let status: FrameStatus;
    if (to) {
      // Signed in, this one goes on to another page of the app (`/` to `/dashboard`).
      if (!isSignInRoute(to, extra)) return page(from);
      status = { kind: "sign-in", from, to };
    } else if (provider && offsite && isSignInRoute(offsite)) {
      // An authorize URL's query (scopes, PKCE, state) can outgrow a route: its path alone then.
      status = { kind: "sign-in", from, to: offsite.length > MAX_ROUTE ? routePath(offsite) : offsite, provider };
    } else return;
    track(
      framesAt(from).then((at) => {
        for (const f of at) setFrame(f.id, status);
      }),
    );
  };

  /** Whether `frameId` is a frame of `all`, or a frame the editor made from one (`<screen>~state-…`). */
  const isFrame = (all: FrameRef[], frameId: string): boolean =>
    all.some((f) => f.id === frameId || (frameId.startsWith(`${f.id}~`) && SCREEN_FRAME_SUFFIX.test(frameId.slice(f.id.length + 1))));

  const page = (route: string): void => {
    const p = routePath(route);
    for (const [id, status] of [...set]) {
      if (status.kind === "sign-in" && routePath(status.from) === p) setFrame(id, { kind: "live" });
    }
  };

  const goDown = (reason: SnapshotReason): void => {
    if (down === "app-stopped" && reason === "relay-lost") return;
    if (down === reason) return;
    down = reason;
    const gen = ++downGen;
    track(
      frames().then((all) => {
        if (down !== reason || downGen !== gen) return;
        for (const f of all) {
          const now = set.get(f.id);
          // A frame waiting for a sign-in keeps that status: it still needs one when the app is back.
          if (now && now.kind !== "snapshot") continue;
          const takenAt = opts.takenAt?.(f.route);
          setFrame(f.id, takenAt ? { kind: "snapshot", reason, takenAt } : { kind: "snapshot", reason });
        }
      }),
    );
  };

  const comeBack = (): void => {
    answers++;
    if (timer) {
      clearTimeout(timer);
      timer = undefined;
    }
    if (down === null) return;
    down = null;
    downGen++;
    for (const [id, status] of [...set]) if (status.kind === "snapshot") setFrame(id, { kind: "live" });
  };

  const relayLost = (): void => {
    if (down || timer || closed) return;
    const seen = answers;
    timer = setTimeout(() => {
      timer = undefined;
      if (closed || answers !== seen) return;
      const probe = opts.probe ? opts.probe() : Promise.resolve(true);
      track(
        probe.then((up) => {
          if (closed || answers !== seen) return;
          goDown(up ? "relay-lost" : "app-stopped");
        }),
      );
    }, probeDelayMs);
    timer.unref?.();
  };

  /**
   * A connection the dev server reset: a kept-alive socket it closed just as it was reused does this while the app is
   * fine, so only a probe that finds nothing listening makes it app-stopped.
   */
  const connectionReset = (): void => {
    if (down === "app-stopped" || closed || !opts.probe) return;
    const seen = answers;
    track(
      opts.probe().then((up) => {
        if (!up && !closed && answers === seen) goDown("app-stopped");
      }),
    );
  };

  /** Set every crashed frame `which` picks back to `live`. */
  const clearCrashes = (which: (status: Extract<FrameStatus, { kind: "crashed" }>) => boolean): void => {
    for (const [id, status] of [...set]) if (status.kind === "crashed" && which(status)) setFrame(id, { kind: "live" });
  };

  /** A Vite message that ran the pages' code again: a full reload, or a hot update of the files a crash was in. */
  const viteRan = (message: unknown): void => {
    const msg = message && typeof message === "object" ? (message as { type?: unknown; ifFallback?: unknown; updates?: unknown }) : null;
    if (!msg || ![...set.values()].some((s) => s.kind === "crashed")) return;
    if (msg.type === "full-reload") {
      if (!msg.ifFallback) clearCrashes(() => true);
      return;
    }
    if (msg.type !== "update" || !Array.isArray(msg.updates)) return;
    const files = new Set<string>();
    for (const u of msg.updates as unknown[]) {
      const update = u && typeof u === "object" ? (u as { type?: unknown; path?: unknown; acceptedPath?: unknown }) : null;
      if (update?.type !== "js-update") continue;
      for (const p of [update.path, update.acceptedPath]) {
        const file = typeof p === "string" ? projectFile(p, opts.root) : null;
        if (file) files.add(file);
      }
    }
    if (files.size) clearCrashes((s) => !!s.source && files.has(s.source.file));
  };

  /**
   * A webpack rebuild heard on one hot-reload socket (Next's `/_next/webpack-hmr`, webpack-dev-server's `/ws`): the
   * socket said a build started (`building`, `invalid`), then how it ended (`built`/`sync`, `ok`/`still-ok`/
   * `warnings`/`errors`). A result with no start before it on that socket is what the dev server says on connect, and
   * clears nothing; nor does `still-ok` (webpack-dev-server emitted nothing new, so no code ran again), nor a Next or
   * webpack-hot-middleware `built` whose `hash` is the last one that socket heard from a build with no errors (the
   * page's client applies an update only then, and only when the hash moved from the code it runs). A rebuild that ended with no errors ran the changed code again, which names no file: it
   * clears every crash, and a page that still throws posts again (in proxy mode the overlay hears the same rebuild as
   * `inspa:hot-update`, ./proxy/hot-update-tap.ts, and forgets its errors).
   *
   * Turbopack (a Next socket that said `turbopack-connected`) is different, as Next 15.5's
   * dist/server/dev/hot-reloader-turbopack.js and dist/client/dev/hot-reloader/app/hot-reloader-app.js show: the page
   * runs the new code when a `turbopack-message` comes (its `data`, the updates; sent only for a change, never on
   * connect, and held back while the build has errors), and `building`/`built` come for every compile, a server-only
   * one included, with a `hash` that is a counter. So there a `turbopack-message` with updates clears every crash,
   * and `built` clears nothing: it comes after the updates, and would clear the crash the page just posted again.
   */
  const webpackRan = (via: "next" | "webpack", socket: number | undefined, message: unknown): void => {
    if (socket === undefined) return;
    const msg =
      message && typeof message === "object" ? (message as { action?: unknown; type?: unknown; errors?: unknown; hash?: unknown; data?: unknown }) : null;
    // Next 16 names it `type`, as the others do.
    const what = via === "next" ? (msg?.action ?? msg?.type) : msg?.type;
    if (via === "next" && what === "turbopack-connected") {
      turbopack.add(socket);
      return;
    }
    if (turbopack.has(socket)) {
      if (what === "turbopack-message" && Array.isArray(msg?.data) && msg.data.length > 0) clearCrashes(() => true);
      return;
    }
    if (what === "building" || what === "invalid") {
      rebuilding.add(socket);
      return;
    }
    const ended = via === "next" ? what === "built" || what === "sync" : what === "ok" || what === "still-ok" || what === "warnings" || what === "errors";
    if (!ended) return;
    const failed = via === "next" ? Array.isArray(msg?.errors) && msg.errors.length > 0 : what === "errors" || what === "still-ok";
    // The page runs a build only when it had no errors, so the hash it runs is the last one without errors.
    const hash = via === "next" && typeof msg?.hash === "string" && msg.hash ? msg.hash : undefined;
    const sameHash = hash !== undefined && lastHash.get(socket) === hash;
    if (hash !== undefined && !failed) lastHash.set(socket, hash);
    if (!rebuilding.delete(socket)) return;
    if (!failed && !sameHash) clearCrashes(() => true);
  };

  const report = async ({ frameId, status }: FrameStatusReport): Promise<FrameStatus | null> => {
    if (!isFrame(await frames(), frameId)) return null;
    const now = set.get(frameId);
    if (closed) return now ?? { kind: "live" };
    if (status.kind === "live") {
      if (now?.kind === "crashed") setFrame(frameId, status);
    } else if (status.kind === "navigated") {
      // A client-side redirect (pushState / replaceState after load, no 3xx): into a sign-in route is a sign-in for
      // this frame; out of one to a page that isn't is the frame signed in again.
      if (now?.kind === "snapshot") return now;
      if (!isSignInRoute(status.from, extra) && isSignInRoute(status.to, extra)) {
        setFrame(frameId, { kind: "sign-in", from: status.from, to: status.to });
      } else if (now?.kind === "sign-in" && !now.provider && !isSignInRoute(status.to, extra)) {
        setFrame(frameId, { kind: "live" });
      }
    } else if (now?.kind !== "snapshot") {
      const { source, ...rest } = status;
      const file = source ? projectFile(source.file, opts.root) : null;
      setFrame(frameId, source && file ? { ...rest, source: { ...source, file } } : rest);
      if (set.get(frameId)?.kind === "crashed") crashedAt.set(frameId, clock());
    }
    return set.get(frameId) ?? { kind: "live" };
  };

  const setBuild = (status: ProjectBuildStatus): void => {
    if (same(status, build)) return;
    const event = ProjectBuildChangedEventSchema.safeParse({ type: "project.build.changed", ...status });
    if (!event.success || !publish(event.data)) return;
    build = status;
  };

  return {
    signal(signal) {
      if (closed) return;
      try {
        switch (signal.kind) {
          case "redirect":
            signIn(signal.from, signal.to, signal.provider, signal.offsite);
            break;
          case "page":
            page(signal.route);
            break;
          case "reachable":
            comeBack();
            break;
          case "unreachable":
            if (signal.code === "ECONNRESET") {
              connectionReset();
              break;
            }
            if (timer) clearTimeout(timer);
            timer = undefined;
            goDown("app-stopped");
            break;
          case "relay-lost":
            if (signal.socket !== undefined) forgetSocket(signal.socket);
            relayLost();
            break;
          case "hmr": {
            const status = buildStatusOf(signal.via, signal.message, opts.root);
            if (status) setBuild(status);
            if (signal.via === "vite") viteRan(signal.message);
            else webpackRan(signal.via, signal.socket, signal.message);
            break;
          }
        }
      } catch (e) {
        opts.onError?.(e);
      }
    },
    filesChanged(files) {
      if (closed) return;
      try {
        const changed = new Set(files);
        const before = clock() - fileChangeWindowMs;
        for (const [id, status] of [...set]) {
          if (status.kind !== "crashed" || !status.source || !changed.has(status.source.file)) continue;
          if ((crashedAt.get(id) ?? 0) <= before) setFrame(id, { kind: "live" });
        }
      } catch (e) {
        opts.onError?.(e);
      }
    },
    buildMessage(via, message) {
      if (closed) return;
      try {
        const status = buildStatusOf(via, message, opts.root);
        if (status) setBuild(status);
      } catch (e) {
        opts.onError?.(e);
      }
    },
    restarted() {
      if (!closed) setBuild({ ok: true });
    },
    build: () => build,
    status: (frameId) => set.get(frameId),
    all: () => [...set].map(([frameId, status]) => ({ frameId, status })),
    report(r) {
      const work = report(r);
      track(work);
      return work;
    },
    async idle() {
      while (pending.size) await Promise.all([...pending]);
    },
    close() {
      closed = true;
      if (timer) clearTimeout(timer);
      timer = undefined;
    },
  };
}
