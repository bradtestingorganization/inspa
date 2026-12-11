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
 * there it posts from the window and its console line (which carries no error object) adds nothing. A production
 * build logs only the error, which reads like any app log: it is not posted.
 */
import { sourceRoot } from "../runtime-source/build-root.js";
import type { FrameSource } from "@inspa/protocol";
import type { OverlayContext } from "../context.js";
import type { OverlayFeature } from "../features.js";
import { type FrameErrorMessage, PROTOCOL_VERSION } from "../protocol.js";
import { relativeToRoot } from "../runtime-source/paths.js";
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
}

export function installFrameErrorWith(ctx: OverlayContext, options: FrameErrorOptions = {}): OverlayFeature {
  const { win } = ctx;
  const resolve = options.resolve ?? mapResolver(win);
  const isSelf = (url: string) => (options.selfUrl ? url.includes(options.selfUrl) : OVERLAY_SCRIPT.test(url));
  const origin = (() => {
    try {
      return win.location?.origin ?? "";
    } catch {
      return "";
    }
  })();
  const seen = new Set<string>();
  const waiting: FrameErrorMessage[] = [];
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
  const send = (msg: FrameErrorMessage) => {
    if (disposed) return;
    const to = ctx.parentOrigin;
    if (to) {
      ctx.post(msg, to);
      return;
    }
    if (!framed || waitedMs >= WAIT_FOR_HELLO_MAX_MS) return;
    if (waiting.length < MAX_FRAME_ERRORS) waiting.push(msg);
    if (timer === null) timer = setTimeout(flush, WAIT_FOR_HELLO_MS);
  };

  const report = (thrown: unknown, fallback: string, via: "error" | "rejection" | "boundary", where?: ScriptFrame | null) => {
    const { message, stack, name } = describeThrown(thrown, fallback);
    if (!message || /^ResizeObserver loop/.test(fallback) || /ResizeObserver loop/.test(message)) return;
    const frame = (stack && appFrame(stack, origin)) || where || null;
    const first = framesOf(stack)[0] ?? where ?? null;
    if (first && isSelf(first.url)) return;
    const key = `${name}\n${message}\n${first ? `${first.url}:${first.line}:${first.column}` : ""}`;
    if (seen.has(key) || seen.size >= MAX_FRAME_ERRORS) return;
    seen.add(key);
    const base: FrameErrorMessage = {
      type: "inspa:frame-error",
      version: PROTOCOL_VERSION,
      message: cut(message, MESSAGE_MAX),
      stack: cut(stack, STACK_MAX),
      via,
    };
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
  const unhookConsole = hookBoundaryLog(win, (thrown) => report(thrown, "Error", "boundary"));
  // A hot update runs changed code: an error it throws again is news (the editor may have cleared the crash).
  const onHotUpdate = () => {
    seen.clear();
  };
  win.addEventListener("error", onError);
  win.addEventListener("unhandledrejection", onRejection);
  win.addEventListener(HOT_UPDATE_EVENT, onHotUpdate);

  return {
    dispose() {
      disposed = true;
      unhookConsole();
      if (timer !== null) clearTimeout(timer);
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
function hookBoundaryLog(win: Window, onCaught: (thrown: unknown) => void): () => void {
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

export function installFrameError(ctx: OverlayContext): OverlayFeature {
  return installFrameErrorWith(ctx);
}
