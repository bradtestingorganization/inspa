/**
 * The page crashed (FR-8, #442; master doc › E04 Frames › FR-8 Frame status): "This screen crashed", with the error,
 * file and line, and Fix it sends both to the agent. The overlay hears what nothing in the page caught — an uncaught
 * error (`error` on the window: a throw in a handler, a timer, or React's root error, which React rethrows) and an
 * unhandled rejection (`unhandledrejection`) — and posts `inspa:frame-error` with the message, the browser's stack and,
 * when the runtime source mapping can read it, where it was thrown in the project's own files. The editor words it.
 *
 * - **Once per error per load.** The same error from the same place (its name and message, and its first frame's
 *   script, line and column) posts once; a page load starts over, and so does a hot update (`inspa:hot-update`, which
 *   the Vite plugin's client fires, and behind the proxy its early script on a dev server's rebuild,
 *   packages/cli/src/proxy/hot-update-tap.ts, #950): the updated code may throw the same error again, and the daemon
 *   may have cleared the crash. At most {@link MAX_FRAME_ERRORS} per load or update.
 * - **Only to the editor.** An error message can carry page text, so it goes to the origin that said `inspa:hello`
 *   only. Errors from before the hello wait (at most {@link MAX_FRAME_ERRORS}) and go when it comes, for at most
 *   {@link WAIT_FOR_HELLO_MAX_MS}; a page that is not in a frame keeps none and never waits.
 * - **Only a screen that is gone.** A throw in a click handler or a failed request leaves the page as it was: after
 *   {@link STILL_SHOWN_MS} a page that still shows something posts nothing. A page that did crash is looked at until it
 *   shows its screen again without a new load, and then posts `inspa:frame-shown`.
 * - **Not a hot update that didn't take.** An update can leave a page with half its old code (a context made again that
 *   some parts still read from the old module), which stays crashed though the code is fine. A crash a boundary caught
 *   within {@link AFTER_UPDATE_MS} of a hot update loads the page again and posts nothing; code that is really broken
 *   crashes on that load too, and posts then.
 * - **Gone before it is a crash.** As soon as the page has nothing of its screen to show (blank after an error, about to
 *   load again, answered with an error by the server) it posts `inspa:frame-gone`, so the editor can keep the last good
 *   picture up; `inspa:frame-shown` follows when the screen is back without a new load.
 * - **The server's error page too.** An answer of 500 or more that puts no screen there is told after {@link SERVER_ERROR_MS},
 *   with what Next's error document says was thrown. It loads again once the server answers without an error.
 * - **Not a script that never came.** A dev server that is still building can leave a chunk unanswered until webpack gives
 *   up (`ChunkLoadError`). The page loads again, once: a page that was loaded again already posts it.
 * - **Not noise.** `ResizeObserver loop …` (a browser warning sent as an error), a cross-origin `Script error.` with no
 *   error object (nothing to say), and errors thrown by the overlay's own script are left out.
 * - **Where, never a guess.** `source` comes from the first frame of the stack in a script of the page's own origin
 *   that is not a dependency, through its source map (../runtime-source/react19/maps.ts) and the project root
 *   (`window.__INSPA__.root`; without it the dev server's path, which serves the root at `/`). A frame with no map, a
 *   dependency, or a lookup slower than {@link SOURCE_LOOKUP_MS} gives no `source`: the error still posts.
 *
 * Errors an error boundary catches never reach the window: React 19 reports them on `console.error` only, and the
 * page shows the boundary's fallback instead of the screen. The overlay hears them there ({@link BOUNDARY_LOG}): a
 * `console.error` call that carries React's "recreate this component tree … using the error boundary you provided"
 * line and the thrown error posts it with `via: "boundary"`, once, like any other. The call itself still reaches the
 * console unchanged. React 18 in development also fires the error on the window before its boundary catches it, so
 * there it posts from the window and its console line (which carries no error object) adds nothing.
 *
 * A production build logs only the error, which reads like any app log, and an app that passes its own
 * `onCaughtError` to `createRoot` may log nothing at all. For those the overlay asks React itself, through the
 * DevTools hook (`__REACT_DEVTOOLS_GLOBAL_HOOK__`, which the early script or the DevTools extension put there before
 * React loaded; {@link hookBoundaryCommits}):
 * - **Every root's `onCaughtError`** (React 19 reads it off the root at each catch) is wrapped once, at the root's
 *   first commit the overlay hears (or at install, for roots already mounted): the app's handler runs first,
 *   unchanged, then the error posts via `boundary`.
 * - **A catch in the commit that first showed the root** comes before that wrap. After each commit the overlay finds
 *   the class boundaries that caught in it (React's `DidCapture` flag, followed down `subtreeFlags` only, so it walks
 *   just the path to them) and posts each one's error: the Error the boundary kept in its state (as
 *   `getDerivedStateFromError` usually returns it), else an Error the page logged with `console.error` since the
 *   last commit (a production build's default log). A boundary that kept nothing and logged nothing is not posted:
 *   there is no message to show.
 * The same error heard twice (its log and its wrap, or a later commit) posts once, as above.
 */
import { sourceRoot } from "../runtime-source/build-root.js";
import type { FrameSource } from "@inspa/protocol";
import type { OverlayContext } from "../context.js";
import type { OverlayFeature } from "../features.js";
import { type FrameErrorMessage, type FrameGoneMessage, PROTOCOL_VERSION } from "../protocol.js";
import { relativeToRoot } from "../runtime-source/paths.js";
import { SERVER_UPDATE_EVENT } from "../runtime-source/versions.js";
import { HOT_UPDATE_EVENT } from "../style-sync.js";
import { loadMapFor } from "../runtime-source/react19/maps.js";
import { originalPosition } from "../runtime-source/react19/sourcemap.js";

/** The most distinct errors one page load posts. */
export const MAX_FRAME_ERRORS = 20;
/** How long the source lookup may take before the error posts without `source`. */
export const SOURCE_LOOKUP_MS = 1000;
/** The caps of `@inspa/protocol`'s frame error (FRAME_ERROR_MESSAGE_MAX, FRAME_ERROR_STACK_MAX). */
const MESSAGE_MAX = 2000;
const STACK_MAX = 16_000;
/** A script of the overlay itself, as a dev server serves it (the package, its workspace folder, or the proxy's client). */
export const OVERLAY_SCRIPT = /\/@inspa\/overlay\/|\/packages\/overlay\/(?:src|dist)\/|\/__inspa\/overlay/;
/** How often waiting errors look for the editor's hello. */
const WAIT_FOR_HELLO_MS = 250;
/** How long waiting errors wait for the hello in all before they are dropped (a frame of some other page). */
export const WAIT_FOR_HELLO_MAX_MS = 30_000;

/** A page that still shows something this long after an error did not crash. */
export const STILL_SHOWN_MS = 500;
/** A boundary that has not caught again this long after a hot update or a new route shows the screen again. */
export const QUIET_MS = 1000;
/** A crash this soon after a hot update may be the update's: the page loads again before it is told. */
export const AFTER_UPDATE_MS = 3000;

/** What goes wrong this soon after a hot update may be a change half made. */
export const HALF_MADE_MS = 5000;
/** How long a loaded page may take to draw before it counts as showing nothing. */
export const BLANK_MS = 1000;
/** How often a page with nothing to show is looked at again. */
export const GONE_LOOK_MS = 250;

/** How long the server's error page stands before it is told, when nothing on it said what went wrong. */
export const SERVER_ERROR_MS = 1500;

/** When the server's error page first asks whether the page is fine by now, and how long at most between two asks. */
export const LOOK_AGAIN_MS = 1000;
const LOOK_AGAIN_MAX_MS = 30_000;

/** The status the server answered this document with (200 where the browser doesn't say). */
function answerOf(win: Window): number {
  const nav = win.performance?.getEntriesByType?.("navigation")[0] as (PerformanceNavigationTiming & { responseStatus?: number }) | undefined;
  return nav?.responseStatus || 200;
}

/** Whether the server answered this document with an error, and the page has not put its screen there since. */
function serverErrorPage(win: Window): () => boolean {
  const status = answerOf(win);
  const href = win.location?.href;
  // Next draws the page again in the browser after an error on the server: its error document's id then goes.
  const ofNext = () => win.document?.documentElement?.id === "__next_error__";
  const wasNext = ofNext();
  return () => status >= 400 && win.location?.href === href && (!wasNext || ofNext());
}

/** What Next's older error document says was thrown (a middleware's error comes in it): its page data. */
function nextDataError(win: Window): { message?: string; stack?: string } | null {
  try {
    const err = (JSON.parse(win.document.getElementById("__NEXT_DATA__")?.textContent ?? "null") as { err?: Record<string, unknown> } | null)?.err;
    const text = (v: unknown) => (typeof v === "string" && v ? v : undefined);
    return err ? { message: text(err.message), stack: text(err.stack) } : null;
  } catch {
    return null;
  }
}

/** Whether the page shows anything: words, or a picture or a control with a size. */
function showsSomething(win: Window): boolean {
  const body = win.document?.body;
  if (!body) return false;
  if ((body.innerText ?? "").trim()) return true;
  return [...body.querySelectorAll("img, svg, canvas, video, input, button")].some((e) => {
    const r = e.getBoundingClientRect();
    return r.width > 1 && r.height > 1;
  });
}

/** React's line for an error a boundary caught (react-dom 19's and 18's `defaultOnCaughtError` / `logCapturedError`). */
export const BOUNDARY_LOG = /React will try to recreate this component tree from scratch using the error boundary you provided/;

/** The thrown value of a `console.error` call React made for an error a boundary caught, or undefined. */
export function boundaryErrorOf(args: readonly unknown[]): unknown {
  if (!args.some((a) => typeof a === "string" && BOUNDARY_LOG.test(a))) return undefined;
  return args.find((a) => a instanceof Error || (typeof a === "object" && a !== null && "message" in a && "stack" in a));
}

/** A position in a script the browser ran (1-based), as a stack frame prints it. */
export interface ScriptFrame {
  url: string;
  line: number;
  column: number;
}

/** Where `frame` is in the project's files, or null. Async: it may load the script's source map. */
export type SourceResolver = (frame: ScriptFrame) => Promise<FrameSource | null>;

const POSITION = /^(.*):(\d+):(\d+)$/;

/** One stack line (V8 `at f (url:l:c)` / `at url:l:c`, Firefox and Safari `f@url:l:c`) → its position, or null. */
function parseFrame(text: string): ScriptFrame | null {
  let rest = text.trim();
  if (rest.startsWith("at ")) {
    rest = rest.slice(3);
    const open = rest.indexOf(" (");
    if (open >= 0 && rest.endsWith(")")) rest = rest.slice(open + 2, -1);
  } else {
    const at = rest.indexOf("@");
    if (at >= 0 && !/^[a-z][a-z0-9+.-]*:\/\//i.test(rest.slice(0, at + 1))) rest = rest.slice(at + 1);
  }
  const m = POSITION.exec(rest);
  if (!m || !m[1]) return null;
  const line = Number(m[2]);
  const column = Number(m[3]);
  return line >= 1 && column >= 1 ? { url: m[1], line, column } : null;
}

/** Every frame of a stack, top first. */
export function framesOf(stack: string): ScriptFrame[] {
  const out: ScriptFrame[] = [];
  for (const line of stack.split("\n").slice(0, 50)) {
    const frame = parseFrame(line);
    if (frame) out.push(frame);
  }
  return out;
}

/** A script of the dev server's dependencies or its own client, not the project's code. */
function isDependency(url: string): boolean {
  return /\/node_modules\/|\/@vite\/|\/@react-refresh|\/@id\/|\/__inspa\/|\/_next\/static\/chunks\/(?:webpack|framework|main|polyfills)/.test(url);
}

/** `url`'s origin, or null when it is not a URL. */
function originOf(url: string): string | null {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

/** The first frame in a script of `origin` that is the project's own code, or null. */
export function appFrame(stack: string, origin: string): ScriptFrame | null {
  for (const frame of framesOf(stack)) {
    if (originOf(frame.url) === origin && !isDependency(frame.url)) return frame;
  }
  return null;
}

/** The project-relative path of a dev server's URL for a file (Vite serves the root at `/`), or null. */
function pathOfServerUrl(url: string, origin: string): string | null {
  try {
    const u = new URL(url);
    if (u.origin !== origin || isDependency(u.pathname)) return null;
    const path = decodeURIComponent(u.pathname).replace(/^\/+/, "");
    return path && !path.startsWith("@") ? path : null;
  } catch {
    return null;
  }
}

/** The default resolver: the frame's script's source map, then the project root (or the dev server's path). */
export function mapResolver(win: Window): SourceResolver {
  return async (frame) => {
    const map = await loadMapFor(frame.url);
    if (!map) return null;
    const at = originalPosition(map, frame.line, frame.column);
    if (!at) return null;
    const root = sourceRoot((win as unknown as { __INSPA__?: { root?: unknown; buildRoot?: unknown } }).__INSPA__);
    const origin = win.location?.origin ?? "";
    const file = typeof root === "string" && root ? relativeToRoot(at.source, root) : pathOfServerUrl(at.source, origin);
    if (!file || file.includes("/node_modules/") || file.startsWith("node_modules/")) return null;
    return { file, line: at.line, column: at.column };
  };
}

/** `TypeError: items is undefined` from whatever was thrown. */
function describeThrown(thrown: unknown, fallback: string): { message: string; stack: string; name: string } {
  if (thrown instanceof Error || (typeof thrown === "object" && thrown !== null && "message" in thrown)) {
    const e = thrown as { name?: unknown; message?: unknown; stack?: unknown };
    const name = typeof e.name === "string" && e.name ? e.name : "Error";
    const text = typeof e.message === "string" ? e.message : String(e.message);
    return { name, message: text ? `${name}: ${text}` : name, stack: typeof e.stack === "string" ? e.stack : "" };
  }
  if (thrown === undefined || thrown === null) return { name: "", message: fallback, stack: "" };
  let text: string;
  try {
    text = typeof thrown === "string" ? thrown : (JSON.stringify(thrown) ?? String(thrown));
  } catch {
    text = String(thrown);
  }
  return { name: "", message: text || fallback, stack: "" };
}

const cut = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

export interface FrameErrorOptions {
  /** How `source` is found (tests stub it). Default: {@link mapResolver}. */
  resolve?: SourceResolver;
  /** The overlay's own script, whose errors are left out. Default: a URL of the overlay package ({@link OVERLAY_SCRIPT}). */
  selfUrl?: string;
  /** Loads the page again (tests stub it). Default: `location.reload()`. */
  reload?: () => void;
  /** Whether the server now answers this page without an error (tests stub it). Default: asks it. */
  askAgain?: () => Promise<boolean>;
}

export function installFrameErrorWith(ctx: OverlayContext, options: FrameErrorOptions = {}): OverlayFeature {
  const { win } = ctx;
  const resolve = options.resolve ?? mapResolver(win);
  const askAgain =
    options.askAgain ??
    (() => win.fetch(win.location.href, { headers: { accept: "text/html" }, cache: "no-store" }).then((r) => (void r.body?.cancel(), r.status < 500)));
  const reload = options.reload ?? (() => win.location.reload());
  /** When the page last took a hot update. */
  let updatedAt = -Infinity;
  const loadedAgain = () => (win.performance?.getEntriesByType?.("navigation")[0] as PerformanceNavigationTiming | undefined)?.type === "reload";
  const isSelf = (url: string) => (options.selfUrl ? url.includes(options.selfUrl) : OVERLAY_SCRIPT.test(url));
  const origin = (() => {
    try {
      return win.location?.origin ?? "";
    } catch {
      return "";
    }
  })();
  const seen = new Set<string>();
  /** Errors the page may have survived: looked at once more before they are told. */
  const surviving = new Set<string>();
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const later = (fn: () => void, ms: number) => {
    const t = setTimeout(() => {
      timers.delete(t);
      fn();
    }, ms);
    timers.add(t);
  };
  /** The crash the editor was told of: what kind, when it was last heard, and where the page was. */
  let crashed: { caught: boolean; at: number; href: string; updated: boolean } | null = null;
  /** For the pictures (cli canvas-shot-api.ts), whose page has nobody to post to. */
  const mark = (on: boolean) => {
    const w = win as unknown as { __INSPA__?: { crashed?: boolean } };
    (w.__INSPA__ ??= {}).crashed = on;
  };
  const look = () => {
    if (disposed || !crashed) return;
    // Nobody said hello: nobody to tell.
    if (!ctx.parentOrigin && waitedMs >= WAIT_FOR_HELLO_MAX_MS) return void (crashed = null);
    const moved = crashed.updated || win.location?.href !== crashed.href;
    const back = crashed.caught ? moved && Date.now() - crashed.at >= QUIET_MS : showsSomething(win) && !answeredError();
    if (!back) return later(look, STILL_SHOWN_MS);
    crashed = null;
    goneTold = false;
    mark(false);
    seen.clear();
    if (ctx.parentOrigin) ctx.post({ type: "inspa:frame-shown", version: PROTOCOL_VERSION }, ctx.parentOrigin);
  };
  const waiting: Array<FrameErrorMessage | FrameGoneMessage> = [];
  let timer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;

  // A page that is not in a frame (opened in a browser tab, or the canvas shots' headless page) has no editor to hear
  // it: its errors are not kept, and nothing waits for a hello that never comes.
  const framed = (() => {
    try {
      return win.parent !== win;
    } catch {
      return true;
    }
  })();
  let waitedMs = 0;
  const flush = () => {
    timer = null;
    if (disposed) return;
    const to = ctx.parentOrigin;
    if (!to) {
      waitedMs += WAIT_FOR_HELLO_MS;
      // No hello in time: the frame is not the editor's. Drop what waited and stop looking.
      if (waitedMs >= WAIT_FOR_HELLO_MAX_MS) {
        waiting.length = 0;
        return;
      }
      timer = setTimeout(flush, WAIT_FOR_HELLO_MS);
      return;
    }
    for (const msg of waiting.splice(0)) ctx.post(msg, to);
  };
  const post = (msg: FrameErrorMessage | FrameGoneMessage) => {
    const to = ctx.parentOrigin;
    if (to) {
      ctx.post(msg, to);
      return;
    }
    if (!framed || waitedMs >= WAIT_FOR_HELLO_MAX_MS) return;
    if (waiting.length < MAX_FRAME_ERRORS) waiting.push(msg);
    if (timer === null) timer = setTimeout(flush, WAIT_FOR_HELLO_MS);
  };
  const halfMade = () => (Date.now() - updatedAt < HALF_MADE_MS ? { afterUpdate: true } : {});
  let goneTold = false;
  const answeredError = serverErrorPage(win);
  const lookGone = () => {
    if (disposed || !goneTold || crashed) return;
    if (!ctx.parentOrigin && waitedMs >= WAIT_FOR_HELLO_MAX_MS) return;
    if (answeredError() || !showsSomething(win)) return later(lookGone, GONE_LOOK_MS);
    goneTold = false;
    if (ctx.parentOrigin) ctx.post({ type: "inspa:frame-shown", version: PROTOCOL_VERSION }, ctx.parentOrigin);
    else for (let i = waiting.length - 1; i >= 0; i--) if (waiting[i]!.type === "inspa:frame-gone") waiting.splice(i, 1);
  };
  /** The page has nothing of its screen to show. `watch`: it may come back without a new load or a crash told next. */
  const gone = (watch = true) => {
    if (!framed || disposed || goneTold) return;
    goneTold = true;
    post({ type: "inspa:frame-gone", version: PROTOCOL_VERSION, ...halfMade() });
    if (watch) later(lookGone, GONE_LOOK_MS);
  };
  const send = (msg: FrameErrorMessage) => {
    if (disposed) return;
    if (msg.via === "boundary") mark(true);
    if (framed && !crashed) later(look, STILL_SHOWN_MS);
    crashed = { caught: msg.via === "boundary", at: Date.now(), href: win.location?.href ?? "", updated: false };
    post(msg);
  };

  const report = (thrown: unknown, fallback: string, via: "error" | "rejection" | "boundary", where?: ScriptFrame | null) => {
    const { message, stack, name } = describeThrown(thrown, fallback);
    if (!message || /^ResizeObserver loop/.test(fallback) || /ResizeObserver loop/.test(message)) return;
    const frame = (stack && appFrame(stack, origin)) || where || null;
    const first = framesOf(stack)[0] ?? where ?? null;
    if (first && isSelf(first.url)) return;
    const key = `${name}\n${message}\n${first ? `${first.url}:${first.line}:${first.column}` : ""}`;
    // React 18 tells the window first, then its boundary: that one is a crash after all.
    const waited = via === "boundary" && surviving.delete(key);
    if ((seen.has(key) && !waited) || seen.size >= MAX_FRAME_ERRORS) return;
    seen.add(key);
    if (name === "ChunkLoadError" && framed && !loadedAgain()) {
      gone(false);
      return reload();
    }
    if (via === "boundary" && framed && Date.now() - updatedAt < AFTER_UPDATE_MS) {
      gone(false);
      updatedAt = -Infinity;
      reload();
      return;
    }
    const base: FrameErrorMessage = {
      type: "inspa:frame-error",
      version: PROTOCOL_VERSION,
      message: cut(message, MESSAGE_MAX),
      stack: cut(stack, STACK_MAX),
      via,
      ...halfMade(),
    };
    // A boundary's fallback is not the screen; for the rest, a page that goes on showing itself is fine.
    // What the server's error page shows is not the screen either.
    if (via !== "boundary" && showsSomething(win) && !answeredError()) {
      surviving.add(key);
      // React takes the screen away just after it told the window.
      later(() => {
        if (surviving.has(key) && !showsSomething(win)) gone();
      }, 50);
      later(() => {
        if (!surviving.delete(key)) return;
        if (showsSomething(win)) seen.delete(key);
        else locate();
      }, STILL_SHOWN_MS);
      return;
    }
    locate();

    function locate() {
      gone(via !== "boundary");
      if (!frame) {
        send(base);
        return;
      }
      let done = false;
      const finish = (source: FrameSource | null) => {
        if (done) return;
        done = true;
        clearTimeout(slow);
        send(source ? { ...base, source } : base);
      };
      const slow = setTimeout(() => finish(null), SOURCE_LOOKUP_MS);
      resolve(frame).then(finish, () => finish(null));
    }
  };

  const onError = (e: Event) => {
    const ev = e as ErrorEvent;
    // A resource that failed to load (an <img>) fires `error` without being an ErrorEvent; not a crash.
    if (typeof ev.message !== "string" && ev.error === undefined) return;
    // Cross-origin script errors are muted to `Script error.` with nothing else: nothing to report.
    if (ev.error == null && /^Script error\.?$/.test(ev.message ?? "")) return;
    const where = ev.filename && ev.lineno ? { url: ev.filename, line: ev.lineno, column: ev.colno || 1 } : null;
    report(ev.error, ev.message || "Error", "error", where);
  };
  const onRejection = (e: Event) => {
    report((e as PromiseRejectionEvent).reason, "Unhandled promise rejection", "rejection");
  };
  // Errors `console.error` logged since the last commit: a production build's boundary log is one of them.
  const logged: unknown[] = [];
  const unhookConsole = hookBoundaryLog(
    win,
    (thrown) => report(thrown, "Error", "boundary"),
    (thrown) => {
      if (logged.length < MAX_LOGGED) logged.push(thrown);
    },
  );
  const onCommits = {
    caught: (thrown: unknown) => report(thrown, "Error", "boundary"),
    committed: (boundaries: unknown[]) => {
      const pending = logged.splice(0);
      for (const kept of boundaries) {
        // The boundary's own log comes last, just before the commit: the newest logged error is its.
        const thrown = kept ?? pending.pop();
        if (thrown !== undefined) report(thrown, "Error", "boundary");
      }
    },
  };
  let unhookCommits = hookBoundaryCommits(win, onCommits);
  if (!hasHook(win)) {
    // The runtime stamper, installed with the other features, may make the hook just after this one: look again once
    // they are all in, before the app's next script loads React.
    queueMicrotask(() => {
      if (!disposed && hasHook(win)) unhookCommits = hookBoundaryCommits(win, onCommits);
    });
  }
  // A hot update runs changed code: an error it throws again is news (the editor may have cleared the crash).
  const onHotUpdate = () => {
    updatedAt = Date.now();
    seen.clear();
    if (crashed) crashed = { ...crashed, at: Date.now(), updated: true };
  };
  const onServerUpdate = () => {
    updatedAt = Date.now();
  };
  // Loaded, and nothing to show: an answer that is an error page, or code that never came.
  // An error page loaded while the change was half made hears of no update when it is fixed: it asks, ever less often.
  const lookAgain = (wait: number) =>
    later(async () => {
      if (!answeredError()) return;
      const ok = await askAgain().catch(() => false);
      if (disposed || !answeredError()) return;
      if (ok) reload();
      else lookAgain(Math.min(wait * 2, LOOK_AGAIN_MAX_MS));
    }, wait);
  const onLoaded = () => {
    later(() => (answeredError() || !showsSomething(win)) && gone(), answeredError() ? 0 : BLANK_MS);
    // The server's error page throws nothing here: it is told in its place, unless the page itself says more first.
    const status = answerOf(win);
    if (status < 500 || /(^|[/_-])(5\d\d|error)([/_-]|$)/i.test(win.location?.pathname ?? "")) return;
    lookAgain(LOOK_AGAIN_MS);
    later(() => {
      if (crashed || !answeredError()) return;
      // Next puts what the server threw in its error document.
      const next = win.document.querySelector("[data-next-error-message]");
      const thrown = next ? null : nextDataError(win);
      const message = next?.getAttribute("data-next-error-message") || thrown?.message || `The server answered this page with an error (${status})`;
      send({
        type: "inspa:frame-error",
        version: PROTOCOL_VERSION,
        message: cut(message, MESSAGE_MAX),
        stack: cut(next?.getAttribute("data-next-error-stack") ?? thrown?.stack ?? "", STACK_MAX),
        via: "error",
      });
    }, SERVER_ERROR_MS);
  };
  if (framed) {
    if (win.document?.readyState === "loading") win.document.addEventListener("DOMContentLoaded", onLoaded, { once: true });
    else onLoaded();
  }
  win.addEventListener(SERVER_UPDATE_EVENT, onServerUpdate);
  win.addEventListener("error", onError);
  win.addEventListener("unhandledrejection", onRejection);
  win.addEventListener(HOT_UPDATE_EVENT, onHotUpdate);

  return {
    dispose() {
      disposed = true;
      unhookConsole();
      unhookCommits();
      if (timer !== null) clearTimeout(timer);
      for (const t of timers) clearTimeout(t);
      win.document?.removeEventListener("DOMContentLoaded", onLoaded);
      win.removeEventListener(SERVER_UPDATE_EVENT, onServerUpdate);
      win.removeEventListener("error", onError);
      win.removeEventListener("unhandledrejection", onRejection);
      win.removeEventListener(HOT_UPDATE_EVENT, onHotUpdate);
    },
  };
}

/**
 * Wraps `win.console.error` so `onCaught` hears the errors React's boundaries caught. The original runs first, with the
 * same `this` and arguments, and nothing the overlay does can throw out of it. The returned function puts the original
 * back, unless something else replaced `console.error` since (then the wrapper stays, and only stops listening).
 */
function hookBoundaryLog(win: Window, onCaught: (thrown: unknown) => void, onLogged?: (thrown: unknown) => void): () => void {
  const con = (win as unknown as { console?: Console }).console;
  const original = con?.error;
  if (!con || typeof original !== "function") return () => {};
  let listening = true;
  const wrapped = function (this: unknown, ...args: unknown[]) {
    const result = original.apply(this, args);
    if (listening) {
      try {
        const thrown = boundaryErrorOf(args);
        if (thrown !== undefined) onCaught(thrown);
        else if (onLogged) {
          const error = args.find(isErrorLike);
          if (error !== undefined) onLogged(error);
        }
      } catch {
        // The overlay never breaks the page's logging.
      }
    }
    return result;
  };
  con.error = wrapped;
  return () => {
    listening = false;
    if (con.error === wrapped) con.error = original;
  };
}

/** The most errors `console.error` logs that wait for the next commit. */
const MAX_LOGGED = 10;
/** The most fibers one commit's walk visits. */
const MAX_FIBERS = 20_000;
/** React's fiber flag for a boundary that caught in this render (ReactFiberFlags `DidCapture`, React 18 and 19). */
export const DID_CAPTURE = 0b10000000;
/** React's fiber tag for a class component (ReactWorkTags `ClassComponent`): the only kind that is an error boundary. */
const CLASS_COMPONENT = 1;

const isErrorLike = (v: unknown): boolean =>
  v instanceof Error || (typeof v === "object" && v !== null && "message" in v && "stack" in v && typeof (v as { stack: unknown }).stack === "string");

interface BoundaryFiber {
  tag?: unknown;
  flags?: unknown;
  subtreeFlags?: unknown;
  memoizedState?: unknown;
  child?: BoundaryFiber | null;
  sibling?: BoundaryFiber | null;
}

/** The Error a boundary kept in its state (`{ error }`, `{ hasError, error }` …), or undefined. */
function keptError(state: unknown): unknown {
  if (isErrorLike(state)) return state;
  if (typeof state !== "object" || state === null) return undefined;
  for (const value of Object.values(state as Record<string, unknown>)) if (isErrorLike(value)) return value;
  return undefined;
}

/**
 * The class boundaries that caught in the commit of `current` (a HostRoot fiber): for each, the Error it kept in its
 * state, or undefined. Only subtrees whose `subtreeFlags` carry `DidCapture` are walked.
 */
export function caughtIn(current: unknown): unknown[] {
  const out: unknown[] = [];
  const top = current as BoundaryFiber | null | undefined;
  if (!top || typeof top !== "object") return out;
  const has = (flags: unknown) => typeof flags === "number" && (flags & DID_CAPTURE) !== 0;
  if (!has(top.subtreeFlags)) return out;
  const stack: BoundaryFiber[] = top.child ? [top.child] : [];
  let visited = 0;
  for (let fiber = stack.pop(); fiber && visited++ < MAX_FIBERS; fiber = stack.pop()) {
    if (fiber.sibling) stack.push(fiber.sibling);
    if (fiber.tag === CLASS_COMPONENT && has(fiber.flags)) out.push(keptError(fiber.memoizedState));
    if (fiber.child && has(fiber.subtreeFlags)) stack.push(fiber.child);
  }
  return out;
}

function hasHook(win: Window): boolean {
  try {
    return typeof (win as unknown as Record<string, unknown>).__REACT_DEVTOOLS_GLOBAL_HOOK__ === "object";
  } catch {
    return false;
  }
}

interface CommitHook {
  onCommitFiberRoot?: (this: unknown, ...args: unknown[]) => unknown;
  getFiberRoots?: (id: number) => Iterable<unknown>;
  renderers?: Map<number, unknown>;
}

/**
 * Hears React's error boundaries through the DevTools hook, when the page has one: wraps each root's `onCaughtError`
 * (React 19) so `caught` hears every later catch, and after each commit tells `committed` the boundaries that caught
 * in it. Returns a function that stops listening and puts the hook back (unless something wrapped it since).
 */
function hookBoundaryCommits(win: Window, on: { caught: (thrown: unknown) => void; committed: (boundaries: unknown[]) => void }): () => void {
  let hook: CommitHook | undefined;
  try {
    hook = (win as unknown as { __REACT_DEVTOOLS_GLOBAL_HOOK__?: CommitHook }).__REACT_DEVTOOLS_GLOBAL_HOOK__;
  } catch {
    hook = undefined;
  }
  if (!hook || typeof hook !== "object") return () => {};
  let listening = true;
  const wrappedRoots = new WeakSet<object>();
  const wrapRoot = (root: unknown) => {
    if (typeof root !== "object" || root === null || wrappedRoots.has(root)) return;
    wrappedRoots.add(root);
    const r = root as { onCaughtError?: unknown };
    const original = r.onCaughtError;
    if (typeof original !== "function") return; // React 18: no such option, its boundaries log on the console
    r.onCaughtError = function (this: unknown, ...args: unknown[]) {
      const result = (original as (...a: unknown[]) => unknown).apply(this, args);
      if (listening) {
        try {
          on.caught(args[0]);
        } catch {
          // The overlay never breaks the app's handler.
        }
      }
      return result;
    };
  };
  try {
    for (const id of hook.renderers?.keys() ?? []) for (const root of hook.getFiberRoots?.(id) ?? []) wrapRoot(root);
  } catch {
    // roots of another shape: wrapped at their next commit
  }
  const previous = hook.onCommitFiberRoot;
  const wrapped = function (this: unknown, ...args: unknown[]) {
    const result = typeof previous === "function" ? previous.apply(this, args) : undefined;
    if (listening) {
      try {
        const root = args[1] as { current?: unknown } | null;
        wrapRoot(root);
        on.committed(caughtIn(root?.current));
      } catch {
        // Never break a React commit over a crash report.
      }
    }
    return result;
  };
  try {
    hook.onCommitFiberRoot = wrapped;
  } catch {
    return () => {}; // a frozen hook
  }
  return () => {
    listening = false;
    if (hook && hook.onCommitFiberRoot === wrapped) hook.onCommitFiberRoot = previous;
  };
}

export function installFrameError(ctx: OverlayContext): OverlayFeature {
  return installFrameErrorWith(ctx);
}
