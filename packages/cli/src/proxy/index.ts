/**
 * Local proxy (#1423, zero-config install): a reverse proxy in front of the customer's dev server
 * that puts the Inspa overlay into every HTML page, with no edit to the customer's repo.
 *
 * ## Interface (keep it small: #1424 wires it into the CLI, #1425 and #1448 build on it)
 *
 *   const proxy = await startProxy({ target: "http://localhost:5173", root: "/path/to/app" });
 *   proxy.url      // "http://127.0.0.1:<port>": open this instead of the dev server
 *   proxy.port     // the port it listens on (`port` option, default: a free one picked by the OS)
 *   proxy.target   // the normalized target origin, e.g. "http://localhost:5173"
 *   proxy.server   // the node:http Server (it already has the "upgrade" listener of ./upgrade.ts)
 *   await proxy.close()   // stops listening and drops every open connection
 *
 * Also exported: `CLIENT_PATH`, `OVERLAY_PREFIX`, `SCRIPT_TAG`, `clientSource(root)`,
 * `defaultOverlayDir()` and, from ./inject.ts, `createHtmlInjector()`.
 *
 * ## What it does
 * - Listens on 127.0.0.1 only, on its own port: a different origin from the Inspa UI, so the
 *   request guard (../guard.ts) still keeps the app's scripts away from the Inspa API.
 * - Forwards every request (any method, the path and query as sent, all headers, the body as a
 *   stream) to `target`, and streams the response back. `Host` is forwarded unchanged, so the
 *   redirects and absolute URLs the dev server builds from it point back at the proxy.
 *   Only hop-by-hop headers (`Connection`, `Keep-Alive`, ...) are dropped, as any proxy must.
 * - `text/html` responses get `SCRIPT_TAG` as the first child of `<head>` (./inject.ts), on the
 *   first chunk that holds the `<head>` tag, without buffering the page. For these responses a
 *   gzip / deflate / brotli body is decompressed and sent uncompressed, and `Content-Length` is
 *   dropped (the response becomes chunked). `Accept-Encoding` is narrowed to those three codings on
 *   the way up, so the dev server never picks one the proxy cannot read; if it does anyway, the
 *   page passes through unchanged.
 * - `POST /__inspa/source-text` is the text a webpack module version was compiled from, read out of
 *   the map of the script it came in, for a module whose code carries no map (./source-text.ts).
 * - A webpack 5 development runtime script (`.js`, starts with `// webpackBootstrap`) gets three
 *   statements that hand `__webpack_require__` to the early script (#1614, ./webpack-runtime.ts);
 *   such a `.js` response is decoded and sent without `Content-Length`, unchanged when it is not one.
 * - Every other response is passed through byte for byte, with its headers (`Content-Length`,
 *   `Content-Encoding`, `ETag`, ...) as the dev server sent them.
 * - Not injected: responses without a body (HEAD, 204, 304), a page that already loads the Vite
 *   plugin's `/@inspa/client`, and HTML fetched by a script (`Sec-Fetch-Dest` present and not a
 *   document or frame), which is a fragment for the app, not a page.
 * - `GET /__inspa/client.js` is the client module: it sets
 *   `window.__INSPA__ = { version: 1, root, runtimeSource: true, sourceRev, buildRootPath }` and installs the overlay.
 *   `GET /__inspa/rev?f=<file>` is the identity of a project file's text on disk (`sourceRev` is
 *   that URL; see `SOURCE_REV_PATH`).
 *   `GET /__inspa/overlay/*` serves the built overlay modules from `overlayDir` (default: the
 *   copy `scripts/copy-overlay.mjs` puts in the CLI's `dist/overlay`). Everything under
 *   `/__inspa/` is answered by the proxy and never reaches the dev server.
 * - `GET /__inspa/proto/<slug>` is a prototype screen, on the dev server's own page (./prototype.ts).
 * - React 19 (#1422, ./react19/): when the overlay build has the capture module, the page also
 *   gets a classic `<script src="/__inspa/early.js">` in front of the overlay's tag (it must run
 *   before React), and one module of a Vite dev server is answered by the proxy:
 *   `.../deps/react_jsx-dev-runtime.js` becomes three lines that import the real module (same URL
 *   plus a marker the proxy strips before forwarding), hand it to the early script's capture and
 *   export it again. Nothing else is rewritten.
 * - Sign-in (#1449, ./session.ts): a `Location` header that names the target's own origin is rewritten
 *   to the proxy's, at the host the browser used, so a redirect does not take the browser around the
 *   proxy; a redirect to any other origin (an identity provider) is left alone. `Set-Cookie` passes
 *   through; only a `Domain` attribute that covers the dev server's hostname but not the one the browser
 *   used for the proxy is removed (in front of a loopback dev server, and not with `keepHeaders`), so the
 *   browser keeps the cookie. The proxy answers under every loopback name on its port (`localhost`,
 *   `127.0.0.1`), and a `Host` header is checked before it is used in a `Location`.
 * - The dev server cannot be reached, or dies before it answers: `502` with a plain-text message.
 *   If it dies mid-response, the browser's connection is closed too.
 * - No request ends the process (#1722, ./request-check.ts): a request with no `Host`, two `Host`
 *   headers, a `Host` that is not one host name or a target that is not a path gets `400` and is not
 *   forwarded. An exception while handling one request is caught: that request gets `502` (building or
 *   relaying the upstream request) or `500` (anything else), or its connection is closed when the
 *   status line is already out, and `onRequestError` hears one line without the request's contents.
 *   The `400` closes the connection (#1743): a request pipelined behind it is never forwarded.
 * - A request must arrive whole within `REQUEST_TIMEOUT_MS` (60 s, #1743), body included: a body sent a
 *   byte at a time is cut off there (`408` if nothing was answered yet) instead of after Node's 300 s.
 *
 * - Hot reload passes through (#1425, ./upgrade.ts): a WebSocket upgrade is piped to the dev server
 *   both ways, untouched, with `Host` and `Origin` pointed at the target; a `text/event-stream`
 *   response is relayed event by event (headers sent at once, never injected, never held back).
 *   When the dev server stops, those connections close, so the app's own client reconnects.
 *   A client that names the dev server's own port (webpack-dev-server, Create React App) is pointed
 *   at the proxy by the early script (./socket.ts, #1632).
 *
 * - Framing headers (#1448, ./headers.ts): on the HTML documents it injects into, and only in front
 *   of a dev server on a loopback address, `X-Frame-Options` is removed, CSP `frame-ancestors` is
 *   limited to the Inspa UI's origin (`uiPort`), and the CSP script directive (header or `<meta>`) of
 *   each policy allows the injected script alone (a fresh per-response nonce, or the `/__inspa/` URL).
 *   `keepHeaders` turns this off; `onHeadersAdjusted` hears what was changed, once.
 *
 * - Fixtures (#242, ./fixtures.ts): with `fixtures`, API responses can be recorded into `inspa/fixtures/<name>.json`
 *   (`record`), answered from it without the target (`replay`), or answered from it when the target is down or
 *   answers 5xx (`fallback`). `handle.fixtures.setMode()` switches between them while the proxy runs.
 *
 * - States per frame (#243, ./states.ts): with `fixtures`, a request naming a state (`x-inspa-state`, or
 *   `__inspa_state` on its URL or its page's) is answered from that state (empty, loading, error, or another
 *   fixtures file), in any mode; other frames' requests are unaffected.
 *
 * - Frame status (FR-8, #442, ./app-signals.ts): with `onAppSignal`, the proxy reports what it sees of the app: a page
 *   navigation redirected (`redirect`, for sign-in) or answered (`page`), the dev server answering (`reachable`) or
 *   refusing the connection (`unreachable`), and its hot-reload sockets' messages and losses (./upgrade.ts). Only
 *   reported; nothing sent changes.
 *
 * ## Not here yet
 * - Only `http:` targets.
 */
import { createReadStream, existsSync, statSync } from "node:fs";
import https from "node:https";
import http, { type IncomingMessage, type OutgoingHttpHeaders, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import tls from "node:tls";
import { pipeline, Readable, Transform, type Duplex } from "node:stream";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";
import { CLIENT_PATH, createHtmlInjector, injectionOffset, SCRIPT_TAG, VITE_CLIENT_URL } from "./inject.js";
import { prototypeAsked, prototypePage } from "./prototype.js";
import { EARLY_PATH, EARLY_TAG, loadEarlySource } from "./react19/early.js";
import { isCutShort, isNextChunk } from "./next-chunk.js";
import { isManifestError, MANIFEST_RETRIES, MANIFEST_RETRY_MS, mendManifest } from "./next-manifest.js";
import { hotUpdateTapSource } from "./hot-update-tap.js";
import { hashSource } from "@inspa/core";
import { createUsesPool, type UsesPool } from "./react19/runtime-uses-pool.js";
import { viteRuntimeRequest, wrapperModule } from "./react19/vite-runtime.js";
import { fileRev } from "../source-rev.js";
import { BUILD_ROOT_PATH, buildRootOf } from "./build-root.js";
import { socketRewriteSource } from "./socket.js";
import { DEV_SERVER_CONNECT, forwardUpgrades, isEventStream } from "./upgrade.js";
import { createIntegrityWatch, createWebpackRuntimeTransform, warmUpRuntimeParser } from "./webpack-runtime.js";
import { createSourceTextService, fetchFromTarget, serveSourceText, SOURCE_TEXT_PATH } from "./source-text.js";
import { adjustFramingHeaders, createMetaCspRewriter, frameAncestorsFor, isLoopbackTarget, withNonce, type HeaderMap } from "./headers.js";
import { adjustSetCookieHeaders, checkedHost, hostnameOf, rewriteLocation } from "./session.js";
import { connectionRefused, failureLine, refuseConnection, requestProblem } from "./request-check.js";
import {
  createFixtureStore,
  fixturesFilePath,
  recordResponse,
  sendFixture,
  type FixtureControl,
  type FixtureStore,
  type ProxyFixturesOptions,
} from "./fixtures.js";
import { HASH_SCRIPT, hashRouted } from "./hash-routes.js";
import { createSampleHandler } from "./sample-data.js";
import { createDataWorker } from "./data-worker.js";
import { createStateServer, STATE_HEADER, stateIdOf, stripStateParam } from "./states.js";
import { type AppSignalListener, createSseTap, isWebpackHotMiddleware, offsiteRedirect, redirectRoute, safeSignal } from "./app-signals.js";

export { CLIENT_PATH, SCRIPT_TAG, createHtmlInjector } from "./inject.js";
export { EARLY_PATH, EARLY_TAG } from "./react19/early.js";
export {
  createFixtureStore,
  FIXTURE_HEADER,
  fixturesFilePath,
  importHarFile,
  type FixtureControl,
  type FixtureStore,
  type ProxyFixturesOptions,
} from "./fixtures.js";
export { STATE_HEADER, STATE_PARAM, stateIdOf, stripStateParam } from "./states.js";
export type { AppSignal, AppSignalListener, HmrKind } from "./app-signals.js";

/** Everything under this path is served by the proxy itself. */
export const RESERVED_PREFIX = "/__inspa/";
/**
 * `GET /__inspa/rev?f=<file>&f=...`: `{ revs: { "<file>": "<hash>" | null } }`, the identity of each
 * project file's text on disk (../source-rev.ts). The overlay asks after every hot update, so that a
 * source location it read from the running app is only used while the file still has that text (#1422).
 */
export const SOURCE_REV_PATH = "/__inspa/rev";
/** #1704: where the page's React 19 reader asks which uses of the JSX runtime a module's code makes (`answerRuntimeUses`). */
export const JSX_USES_PATH = "/__inspa/jsx-uses";
/** Most files answered in one request. */
const MAX_REV_FILES = 200;
/** URL prefix of the built overlay modules. */
export const OVERLAY_PREFIX = "/__inspa/overlay/";
/** The overlay bundled into one module, always served for `client.js` (a 500 when the overlay dir lacks it, #51). */
export const OVERLAY_BUNDLE_FILE = "client.bundle.js";

const HOST = "127.0.0.1";

/**
 * How long one request may take to arrive, headers and body (#1743); Node's default is 300 s. A dev upload
 * crosses loopback at hundreds of MB a second (500 MB took about 1 s through the proxy), so 60 s cuts off
 * only a body that is dripped in on purpose, or one a dev server reads at under ~1 MB/s for a minute
 * (the proxy passes its back-pressure on). Measured from the request's first byte; Node checks every
 * `TIMEOUT_CHECK_MS`, so a request is cut off between 60 and 65 s.
 */
export const REQUEST_TIMEOUT_MS = 60_000;
const TIMEOUT_CHECK_MS = 5_000;

export interface ProxyOptions {
  /** Origin of the dev server, e.g. `http://localhost:5173`, or of a deployed preview (`https:`, #851); a path or query is ignored. */
  target: string;
  /** Absolute path of the customer's project, published to the overlay as `window.__INSPA__.root`. */
  root: string;
  /** Port to listen on (127.0.0.1). Default: a free port picked by the OS. */
  port?: number;
  /** The built data service worker (DA-1). Default: `@inspa/data/sw`; null: none, so frames get no worker. */
  dataWorkerFile?: string | null;
  /** Directory of the built overlay modules (holds `client.js` and `client.bundle.js`). Default: `defaultOverlayDir()`. */
  overlayDir?: string;
  /** Pass `X-Frame-Options` and `Content-Security-Policy` through unchanged (`--keep-headers`, #1448). */
  keepHeaders?: boolean;
  /**
   * The Inspa UI's port, read per response: `frame-ancestors` then names exactly that origin. Undefined
   * (or returning undefined, e.g. before the UI server is up) falls back to any page on this machine.
   */
  uiPort?: () => number | undefined;
  /** The port of Inspa's Home, when it opened this project: its tabs hold the UI, so it is allowed above it. */
  homePort?: number;
  /** Called once, the first time a page's framing headers are changed, with what was changed (./headers.ts). */
  onHeadersAdjusted?: (changes: string[]) => void;
  /**
   * Called once, when a page the proxy serves loads a script or stylesheet with Subresource Integrity
   * (`integrity="sha384-…"`): from then on no webpack runtime is edited (./webpack-runtime.ts), since an
   * edited script would not match its hash. Elements of a webpack app outside Next then get no location.
   */
  onRuntimeEditsOff?: (why: string) => void;
  /**
   * Hears one line when handling a request threw and the proxy answered it with 500/502 instead (#1722).
   * The line names the error's code, never the request's URL, headers or body. Default: `console.error`.
   */
  onRequestError?: (line: string) => void;
  /** How long one request may take to arrive, body included (#1743). Default `REQUEST_TIMEOUT_MS`; for tests. */
  requestTimeoutMs?: number;
  /** Record, replay or fall back to fixtures (#242, ./fixtures.ts). Default: none, the plain proxy. */
  fixtures?: ProxyFixturesOptions;
  /**
   * Another proxy's fixtures store, shared instead of `fixtures` (#851): the clone's own dev server, started beside a
   * deployed preview, answers from the same file in the same mode, and a mode or file switch reaches both proxies.
   */
  fixtureStore?: FixtureStore;
  /** How long the `loading` state holds an answer (#243, ./states.ts). Default `LOADING_DELAY_MS`; for tests. */
  stateLoadingDelayMs?: number;
  /** Hears what the proxy sees of the app, for frame status (FR-8, ./app-signals.ts). Never changes a response. */
  onAppSignal?: AppSignalListener;
  /**
   * One more CA certificate (PEM) to trust for an `https:` target (#851), beside Node's bundled CAs: a staging server
   * with its own CA. Given, it replaces `NODE_EXTRA_CA_CERTS` for this proxy (the CLI itself relies on that variable).
   * The upstream's certificate is always checked; there is no switch to skip that.
   */
  ca?: string | Buffer;
}

export interface ProxyHandle {
  /** The port the proxy listens on. */
  port: number;
  /** `http://127.0.0.1:<port>` */
  url: string;
  /** The normalized target origin. */
  target: string;
  /** The underlying server (for "upgrade" listeners and tests). */
  server: Server;
  /** Whether framing headers are changed on the app's pages (#1448): loopback target and no `keepHeaders`. */
  adjustsHeaders: boolean;
  /** The fixtures mode and file (#242); null without `fixtures`. */
  fixtures: FixtureControl | null;
  /** Stop listening and drop every open connection (browser side and dev-server side). */
  close(): Promise<void>;
}

/**
 * The overlay modules shipped with the CLI: `dist/overlay` next to the built `dist/proxy`. When
 * this file runs from source (tests, `tsx`), the same folder is found from `src/proxy`.
 */
export function defaultOverlayDir(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const built = path.resolve(here, "..", "overlay");
  if (existsSync(path.join(built, "client.js"))) return built;
  return path.resolve(here, "..", "..", "dist", "overlay");
}

/** The tags the proxy put in the page, as one selector: the client module takes them out again (#1630). */
export const INJECTED_SELECTOR = `script[src^="${CLIENT_PATH}"], script[src^="${EARLY_PATH}"]`;

/**
 * First in the early script. React 19 hydrating `<head>` takes a script there for the app's own unless it is marked
 * `async`, and an app with a script of its own in `<head>` then gets a mismatch. The mark is only for React to see: the
 * browser decided how to run both tags when it read them. The overlay's tag is in front of the early one, so both are here.
 */
const SETTLE_TAGS = `for (const tag of window.document?.querySelectorAll(${JSON.stringify(INJECTED_SELECTOR)}) ?? []) tag.setAttribute("async", "");\n`;

/**
 * Source of the client module served at `CLIENT_PATH`. It does nothing on a page that also loads
 * the Vite plugin's client (module scripts run after parsing, so the whole document is there to
 * check), which covers a `<script>` the injector could not see in the first chunk.
 *
 * Its first, synchronous step moves the proxy's own `<script>` tags from the start of `<head>` to its
 * end (#1630): they have run (they do not run again), and React 18 ignores extra nodes at the end.
 * They are injected first in `<head>` so the early script runs before React, but React 18 hydrating
 * `document` (Remix 2, React Router 7 on React 18) compares `<head>`'s children in order, finds a
 * script where the app rendered `<meta charSet>`, and throws the server HTML away. A script that has
 * started keeps running when its element is removed, and this module runs before the app's own
 * module scripts (document order), so the head React hydrates is the one the server rendered.
 */
export function clientSource(root: string, dataWorker: string | null = null): string {
  const meta = JSON.stringify({
    version: 1,
    root: root.replace(/\\/g, "/"),
    runtimeSource: true,
    sourceRev: SOURCE_REV_PATH,
    buildRootPath: BUILD_ROOT_PATH,
    ...(dataWorker ? { dataWorker } : {}),
  });
  return [
    `const meta = ${meta};`,
    `const injected = typeof document !== "undefined" ? [...document.querySelectorAll(${JSON.stringify(INJECTED_SELECTOR)})] : [];`,
    // Moved to the end of <head>, where React 18 leaves extra nodes alone; a script that has run does
    // not run again, and the page keeps showing what the proxy added (its nonce included, #1627).
    `for (const tag of injected) document.head?.appendChild(tag);`,
    `if (typeof window !== "undefined" && !document.querySelector(${JSON.stringify(`script[src^="${VITE_CLIENT_URL}"]`)})) {`,
    `  window.__INSPA__ = meta;`,
    `  const { installOverlay } = await import(${JSON.stringify(`${OVERLAY_PREFIX}client.js`)});`,
    // Installed at once; only its layer waits for React to hydrate a server-rendered document, where
    // in <html> it would make React 18 throw the server HTML away (#1630). An older overlay build: no wait.
    `  const hydration = await import(${JSON.stringify(`${OVERLAY_PREFIX}hydration.js`)}).catch(() => null);`,
    `  installOverlay();`,
    `  if (hydration && typeof hydration.keepLayerOutUntilHydrated === "function") hydration.keepLayerOutUntilHydrated(window);`,
    `}`,
    `export default meta;`,
    ``,
  ].join("\n");
}

/** Headers that belong to one connection and are never forwarded (RFC 9110 §7.6.1). */
const HOP_BY_HOP = new Set(["connection", "keep-alive", "proxy-connection", "proxy-authenticate", "proxy-authorization", "te", "trailer", "upgrade"]);

/** Content codings the proxy can read, and so the only ones it lets the dev server choose from. */
const DECODERS: Record<string, () => Duplex> = {
  gzip: () => zlib.createGunzip(),
  "x-gzip": () => zlib.createGunzip(),
  deflate: () => zlib.createInflate(),
  br: () => zlib.createBrotliDecompress(),
};

/** `/_next/...` and `/__nextjs_font/...`, under any basePath. */
const NEXT_DEV_FILE = /^[^?#]*\/(?:_next\/|__nextjs)/;

/**
 * An app can listen before it can answer: one that makes its content as it starts (Contentlayer) says "not found" to
 * every page until that is there, and a page on the canvas would keep saying it. Until a first page has shown, a page it
 * can't find or make is asked for again.
 */
const START_RETRIES = 3;
const START_RETRY_MS = 1000;
/** How often a script of Next's that was cut short is asked for again (./next-chunk.ts), and how long after. */
const CHUNK_RETRIES = 10;
const CHUNK_RETRY_MS = 200;

const FRAME_DESTS = new Set(["document", "iframe", "frame", "embed", "object"]);

/** Raw header pairs as a map that keeps the sender's casing and repeated headers, minus the dropped names. */
function headerMap(raw: string[], drop: (lower: string) => boolean): HeaderMap {
  const listed = new Set<string>();
  for (let i = 0; i < raw.length; i += 2) {
    if (raw[i]!.toLowerCase() === "connection") for (const name of raw[i + 1]!.split(",")) listed.add(name.trim().toLowerCase());
  }
  const out: HeaderMap = {};
  const names = new Map<string, string>();
  for (let i = 0; i < raw.length; i += 2) {
    const lower = raw[i]!.toLowerCase();
    if (HOP_BY_HOP.has(lower) || listed.has(lower) || drop(lower)) continue;
    const name = names.get(lower) ?? raw[i]!;
    names.set(lower, name);
    const had = out[name];
    out[name] = had === undefined ? raw[i + 1]! : Array.isArray(had) ? [...had, raw[i + 1]!] : [had, raw[i + 1]!];
  }
  return out;
}

function setHeader(map: HeaderMap, lower: string, value: string | undefined): void {
  for (const name of Object.keys(map)) if (name.toLowerCase() === lower) delete map[name];
  if (value !== undefined) map[lower] = value;
}

/** `Accept-Encoding` with only the codings in `DECODERS` (and `identity`); undefined if none is left. */
export function narrowAcceptEncoding(value: string): string | undefined {
  const kept = value
    .split(",")
    .map((part) => part.trim())
    .filter((part) => {
      const coding = part.split(";")[0]!.trim().toLowerCase();
      return coding === "identity" || coding in DECODERS;
    });
  return kept.length ? kept.join(", ") : undefined;
}

function first(value: string | string[] | undefined): string {
  return (Array.isArray(value) ? value[0] : value) ?? "";
}

function sendText(res: ServerResponse, status: number, body: string, type = "text/plain; charset=utf-8"): void {
  const bytes = Buffer.from(body);
  res.writeHead(status, { "Content-Type": type, "Content-Length": bytes.length, "Cache-Control": "no-store" });
  res.end(bytes);
}

/**
 * The last resort for one request (#1722): handling it threw. Log a line without its contents, answer
 * `status` when nothing has been sent yet, else drop the connection (the status line is gone). Never throws.
 */
function answerFailure(res: ServerResponse, err: unknown, status: number, log: (line: string) => void): void {
  if (process.env.INSPA_PROXY_DEBUG) console.error(err);
  try {
    log(failureLine(err, status));
  } catch {
    // A broken logger must not take the request, or the process, with it.
  }
  try {
    if (res.headersSent || res.writableEnded || res.destroyed) {
      res.destroy();
      return;
    }
    for (const name of res.getHeaderNames()) res.removeHeader(name);
    const text = status === 502 ? "Inspa proxy: the request could not be passed to the dev server.\n" : "Inspa proxy: internal error.\n";
    sendText(res, status, text);
  } catch {
    res.destroy();
  }
}

/**
 * The largest module `GET /__inspa/jsx-uses` reads: larger ones are "unproven". The dev modules recorded
 * from Vite 6, 7 and 8 are 3.6 to 15 KB as the dev server sends them (code plus the inline map, about 3.5
 * times the source), and the largest source file of the compat fixtures and the demo app is 4.2 KB:
 * this leaves room for app files some sixty times larger, and the worker reads 1 MB well within its time limit.
 */
export const MAX_JSX_USES_MODULE = 1024 * 1024;
/** The header the page's reader sends, so that a cross-site request needs a preflight this route never answers. */
export const JSX_USES_HEADER = "x-inspa-jsx-uses";

/**
 * `GET /__inspa/jsx-uses?url=<path>` (#1704): the uses of React's JSX runtime that the app module at
 * `<path>` (a path on the dev server, query included, as the page loaded it) makes, with the content hash
 * of the text that was read: `{ ok, calls | reason, hash }` (./react19/runtime-uses.ts).
 * The proxy fetches the module from the dev server itself: the page sends no code, so nothing it sends is parsed.
 * The page compares the hash with that of the text it has, and uses the answer only when they are equal.
 * Refused (403) unless the request is the page's own: a `Host` that is the proxy's own loopback name and
 * port (checked for every `/__inspa/*` URL: a rebound DNS name does not pass), the custom header (a
 * cross-site request with it needs a preflight, which this route does not answer), an `Origin` that is
 * that host when there is one, and no `Sec-Fetch-Site: cross-site` / `same-site`.
 */
function answerRuntimeUses(req: IncomingMessage, res: ServerResponse, target: string, agent: http.Agent, pool: UsesPool, host: string): void {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    sendText(res, 405, "Inspa proxy: method not allowed.\n");
    return;
  }
  const origin = req.headers.origin;
  const site = req.headers["sec-fetch-site"];
  // `host`: the request's `Host`, checked to be the proxy's own loopback name and port (`checkedHost`).
  const own = `http://${host}`;
  if (req.headers[JSX_USES_HEADER] !== "1" || (origin !== undefined && origin !== own) || (site !== undefined && site !== "same-origin" && site !== "none")) {
    sendText(res, 403, "Inspa proxy: forbidden.\n");
    return;
  }
  const url = new URLSearchParams((req.url ?? "").split("?").slice(1).join("?").split("#")[0] ?? "").get("url");
  if (!url || url.length > 2048 || !url.startsWith("/") || url.startsWith("//") || /[\s\\]/.test(url) || url.startsWith(RESERVED_PREFIX)) {
    sendText(res, 400, "Inspa proxy: bad module URL.\n");
    return;
  }
  const answer = (body: Record<string, unknown>) => sendText(res, 200, JSON.stringify(body), "application/json; charset=utf-8");
  fetchModule(target, url, agent).then(
    (text) => {
      if (text === null) return answer({ ok: false, reason: "the module could not be read" });
      return pool.run(text).then((uses) => answer({ ...uses, hash: hashSource(text) }));
    },
    () => answer({ ok: false, reason: "the module could not be read" }),
  );
}

/** The text of the dev server's module at `url`, or null when it is not a 200 of at most `MAX_JSX_USES_MODULE` bytes within 5 s. */
function fetchModule(target: string, url: string, agent: http.Agent): Promise<string | null> {
  return new Promise((resolve) => {
    const request = http.get(new URL(url, target), { agent, headers: { accept: "*/*", "accept-encoding": "identity" }, timeout: 5000 }, (response) => {
      if (response.statusCode !== 200) {
        response.resume();
        return resolve(null);
      }
      const chunks: Buffer[] = [];
      let size = 0;
      response.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > MAX_JSX_USES_MODULE) {
          request.destroy();
          resolve(null);
        } else chunks.push(chunk);
      });
      response.on("end", () => resolve(size > MAX_JSX_USES_MODULE ? null : Buffer.concat(chunks).toString("utf8")));
      response.on("error", () => resolve(null));
    });
    request.on("timeout", () => request.destroy());
    request.on("error", () => resolve(null));
  });
}

/** Serve the proxy's own URLs (`/__inspa/*`). `early`: the early script's source, or null when there is none. */
function serveReserved(req: IncomingMessage, res: ServerResponse, root: string, overlayDir: string, early: string | null, dataWorker: string | null): void {
  let pathname: string;
  try {
    pathname = decodeURIComponent((req.url ?? "/").split(/[?#]/)[0]!);
  } catch {
    sendText(res, 400, "Inspa proxy: bad URL.\n");
    return;
  }
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.setHeader("Allow", "GET, HEAD");
    sendText(res, 405, "Inspa proxy: method not allowed.\n");
    return;
  }
  const js = "text/javascript; charset=utf-8";
  if (pathname === CLIENT_PATH) {
    const bytes = Buffer.from(clientSource(root, dataWorker));
    res.writeHead(200, { "Content-Type": js, "Content-Length": bytes.length, "Cache-Control": "no-store" });
    res.end(req.method === "HEAD" ? undefined : bytes);
    return;
  }
  if (pathname === SOURCE_REV_PATH) {
    const revs: Record<string, string | null> = {};
    const query = new URLSearchParams((req.url ?? "").split("?")[1]?.split("#")[0] ?? "");
    for (const file of query.getAll("f").slice(0, MAX_REV_FILES)) revs[file] = fileRev(root, file);
    sendText(res, 200, JSON.stringify({ revs }), "application/json; charset=utf-8");
    return;
  }
  if (pathname === BUILD_ROOT_PATH) {
    // #851: the folder a deployed preview was built in, from one file name its build recorded (./build-root.ts).
    const query = new URLSearchParams((req.url ?? "").split("?")[1]?.split("#")[0] ?? "");
    const file = query.get("f");
    sendText(res, 200, JSON.stringify({ buildRoot: file ? buildRootOf(root, file) : null }), "application/json; charset=utf-8");
    return;
  }
  if (pathname === EARLY_PATH && early !== null) {
    const bytes = Buffer.from(early);
    res.writeHead(200, { "Content-Type": js, "Content-Length": bytes.length, "Cache-Control": "no-store" });
    res.end(req.method === "HEAD" ? undefined : bytes);
    return;
  }
  if (pathname.startsWith(OVERLAY_PREFIX) && pathname.endsWith(".js") && !pathname.includes("\0")) {
    // `client.js` is always answered by the overlay bundled into one module (overlay scripts/build-dist.mjs): the
    // raw modules import `@inspa/protocol/overlay/constants` (#51), which a browser cannot resolve, so serving the
    // raw `client.js` would fail in the page with no overlay and no word why. A missing bundle is a 500 that says so.
    const isClient = pathname === `${OVERLAY_PREFIX}client.js`;
    const file = isClient ? path.join(overlayDir, OVERLAY_BUNDLE_FILE) : path.resolve(overlayDir, pathname.slice(OVERLAY_PREFIX.length));
    if (isClient && !statSync(file, { throwIfNoEntry: false })?.isFile()) {
      sendText(res, 500, `Inspa proxy: the overlay bundle ${OVERLAY_BUNDLE_FILE} is missing. Rebuild @inspa/overlay (npm run build).\n`);
      return;
    }
    const inside = file.startsWith(path.resolve(overlayDir) + path.sep);
    const stat = inside ? statSync(file, { throwIfNoEntry: false }) : undefined;
    if (stat?.isFile()) {
      res.writeHead(200, { "Content-Type": js, "Content-Length": stat.size, "Cache-Control": "no-store" });
      if (req.method === "HEAD") res.end();
      else pipeline(createReadStream(file), res, () => {});
      return;
    }
  }
  sendText(res, 404, "Inspa proxy: not found.\n");
}

/** Start the proxy. Rejects when `target` is not an `http:` or `https:` URL or the port cannot be bound. */
export function startProxy(options: ProxyOptions): Promise<ProxyHandle> {
  let targetUrl: URL;
  try {
    targetUrl = new URL(options.target);
  } catch {
    return Promise.reject(new Error(`Inspa proxy: "${options.target}" is not a URL.`));
  }
  if (targetUrl.protocol !== "http:" && targetUrl.protocol !== "https:") {
    return Promise.reject(new Error(`Inspa proxy: only http: and https: targets are supported (got "${options.target}").`));
  }
  // #851: a deployed preview or staging URL. TLS to the upstream; Host, Origin and Referer say the upstream's own.
  const secure = targetUrl.protocol === "https:";
  const target = targetUrl.origin;
  const overlayDir = options.overlayDir ?? defaultOverlayDir();
  const ca = secure && options.ca ? { ca: [...tls.rootCertificates, options.ca] } : {};
  const agent: http.Agent = secure ? new https.Agent({ keepAlive: true, ...ca }) : new http.Agent({ keepAlive: true, ...DEV_SERVER_CONNECT });
  /** #1704: the parses of `GET /__inspa/jsx-uses`, off this event loop. */
  const uses = createUsesPool();
  /** The early script (#1422), read once before the proxy listens; null when this overlay build has none. */
  let early: string | null = null;
  const adjustsHeaders = !options.keepHeaders && (isLoopbackTarget(target) || secure);
  let reported = false;
  const framing = (proxyHost: string): Framing | null =>
    adjustsHeaders
      ? {
          target,
          proxyHost,
          frameAncestors: frameAncestorsFor(options.uiPort?.(), options.homePort),
          report: (changes) => {
            if (reported || !changes.length) return;
            reported = true;
            options.onHeadersAdjusted?.(changes);
          },
        }
      : null;

  const sourceText = createSourceTextService(options.root, fetchFromTarget(targetUrl, undefined, undefined, secure ? agent : undefined));
  // Webpack runtime edits (#1614), off for the rest of the session once a page uses Subresource Integrity.
  let integrity = false;
  const runtimeEditing: RuntimeEditing = {
    enabled: () => !integrity,
    watch: () =>
      createIntegrityWatch(() => {
        if (integrity) return;
        integrity = true;
        options.onRuntimeEditsOff?.("a page loads scripts with Subresource Integrity (integrity=…), and an edited script would not match its hash");
      }),
  };
  setImmediate(warmUpRuntimeParser);
  const log = options.onRequestError ?? ((line: string) => console.error(line));
  const fixtures = options.fixtureStore ?? (options.fixtures ? createFixtureStore(options.fixtures, log) : null);
  // States per frame (#243) need no fixtures mode: without `fixtures`, they read the project's `inspa/fixtures/`
  // (only when a request names a state), and `handle.fixtures` stays null.
  const stateStore =
    fixtures ?? (typeof options.root === "string" && path.isAbsolute(options.root) ? createFixtureStore({ file: fixturesFilePath(options.root) }, log) : null);
  const states = stateStore
    ? createStateServer(stateStore, { log, ...(options.stateLoadingDelayMs === undefined ? {} : { loadingDelayMs: options.stateLoadingDelayMs }) })
    : null;

  const dataWorker = createDataWorker(typeof options.root === "string" && path.isAbsolute(options.root) ? options.root : undefined, options.dataWorkerFile);

  const sample = createSampleHandler(typeof options.root === "string" && path.isAbsolute(options.root) ? options.root : undefined);

  /** The app has shown a page since it was last found stopped. */
  const hashed = () => typeof options.root === "string" && path.isAbsolute(options.root) && hashRouted(options.root);
  let started = false;

  const requestTimeout = options.requestTimeoutMs ?? REQUEST_TIMEOUT_MS;
  const server = http.createServer(
    {
      requestTimeout,
      // Node refuses a headers timeout longer than the request timeout; its own default is 60 s.
      headersTimeout: Math.min(60_000, requestTimeout),
      connectionsCheckingInterval: Math.min(TIMEOUT_CHECK_MS, requestTimeout),
      // An HTTP/1.1 request with no `Host` is refused by `requestProblem` (#1743): Node's own refusal of it
      // leaves the connection open and lets a request pipelined behind it through.
      requireHostHeader: false,
    },
    (req, res) => {
      // Whatever one request does, it never ends the process (#1722): its own answer is 500 instead.
      try {
        handle(req, res);
      } catch (err) {
        answerFailure(res, err, 500, log);
      }
    },
  );

  const handle = (req: IncomingMessage, res: ServerResponse): void => {
    // Pipelined behind a refused request (#1743): not forwarded, not answered. Node closes the
    // connection once the `400` in front of it is out, and this request goes with it.
    if (connectionRefused(req.socket)) return;
    // Refused before anything else, including the proxy's own URLs (./request-check.ts).
    const problem = requestProblem(req);
    if (problem !== null) {
      refuseConnection(req.socket);
      res.setHeader("Connection", "close");
      sendText(res, 400, `Inspa proxy: bad request (${problem}).\n`);
      return;
    }
    let url = req.url ?? "/";
    // The proxy's own URLs answer only a page of the proxy's own loopback name and port (QA on PR #1773):
    // a rebound DNS name (`Host: evil.example:<port>`) gets none of them. Proxied requests carry their
    // `Host` to the dev server, which judges it itself.
    const own = url.startsWith(RESERVED_PREFIX) ? checkedHost(first(req.headers.host), (server.address() as AddressInfo).port) : null;
    if (url.startsWith(RESERVED_PREFIX) && own === null) {
      sendText(res, 403, "Inspa proxy: forbidden.\n");
      return;
    }
    if (url.split(/[?#]/)[0] === SOURCE_TEXT_PATH) {
      // #1614: the text a webpack module version was compiled from, out of its script's map (./source-text.ts).
      serveSourceText(req, res, sourceText, proxyHost(req, (server.address() as AddressInfo).port));
      return;
    }
    if (url.split("?")[0] === JSX_USES_PATH) {
      answerRuntimeUses(req, res, target, agent, uses, own!);
      return;
    }
    const asked = req.method === "GET" ? prototypeAsked(url) : null;
    if (asked && typeof options.root === "string") {
      const page = async () => {
        const up = await fetch(`${target}/`, { headers: { accept: "text/html" } });
        const made = await prototypePage(options.root, asked, await up.text());
        if ("error" in made) return sendText(res, 404, made.error);
        const at = injectionOffset(made.html, true);
        const tags = early === null ? SCRIPT_TAG : SCRIPT_TAG + EARLY_TAG;
        sendText(res, 200, typeof at === "number" ? made.html.slice(0, at) + tags + made.html.slice(at) : made.html, "text/html; charset=utf-8");
      };
      page().catch((e: unknown) => sendText(res, 502, `The app isn't answering (${e instanceof Error ? e.message : String(e)}).`));
      return;
    }
    if (url.startsWith(RESERVED_PREFIX)) {
      // DA-1: the data worker and its fixtures (./data-worker.ts); `client.js` tells the overlay about it when there are some.
      if (dataWorker.serve(req, res) || sample.serve(req, res)) return;
      serveReserved(req, res, options.root, overlayDir, early === null ? null : (hashed() ? HASH_SCRIPT : "") + early + sample.script(), dataWorker.meta());
      return;
    }
    // Vite's pre-bundled `react/jsx-dev-runtime`: answered with a module that wraps the real one (./react19/vite-runtime.ts).
    const runtime = early !== null && req.method === "GET" ? viteRuntimeRequest(url) : null;
    if (runtime?.kind === "wrap") {
      sendText(res, 200, wrapperModule(runtime.raw), "text/javascript; charset=utf-8");
      return;
    }
    if (runtime?.kind === "raw") url = runtime.forward;

    // States per frame (#243, ./states.ts): a request naming a state is answered from it, in any fixtures mode.
    const stateId = states ? stateIdOf(req, url) : null;
    url = stripStateParam(url);
    if (stateId !== null && states!.answer(req, res, url, stateId)) return;

    // Sample data is on: a write never reaches a real backend (./sample-data.ts).
    if (sample.hold(req, res, url)) return;

    // Fixtures (#242): in replay, a request a fixture matches never reaches the target.
    const fixtureMode = fixtures?.mode() ?? "off";
    const fixtureFor = () => fixtures?.match(req.method ?? "GET", url);
    if (fixtureMode === "replay") {
      const hit = fixtureFor();
      if (hit) {
        req.resume();
        sendFixture(req, res, hit, fixtures!.file);
        return;
      }
    }

    const headers = headerMap(req.rawHeaders, (lower) => lower === STATE_HEADER);
    // The sample person is signed in (./sample-data.ts).
    const cookie = sample.cookie(req, url);
    if (cookie !== null) setHeader(headers, "cookie", cookie || undefined);
    if (sample.fresh()) setHeader(headers, "cache-control", "no-cache");
    const acceptEncoding = req.headers["accept-encoding"];
    if (acceptEncoding !== undefined) setHeader(headers, "accept-encoding", narrowAcceptEncoding(first(acceptEncoding)));
    // A script the proxy may edit (a webpack runtime, ./webpack-runtime.ts) is asked for uncompressed: it is
    // edited as it streams, and a dev server that compresses a bundle of megabytes for a loopback page only
    // makes the page wait (#1614: about 30 ms a load on webpack-babel-react18). Next's scripts are left alone.
    if (acceptEncoding !== undefined && early !== null && runtimeEditing.enabled() && mayBeWebpackRuntime(req))
      setHeader(headers, "accept-encoding", "identity");
    // Read to its end before it is sent (./next-chunk.ts), so asked for as it is.
    const chunk = isNextChunk(req.method, url) && req.headers.range === undefined;
    if (chunk) setHeader(headers, "accept-encoding", "identity");
    // A page is always answered in full (no 304 from a copy the browser kept): the proxy has to see every
    // page it serves to know whether it loads scripts with Subresource Integrity (./webpack-runtime.ts).
    if (early !== null && FRAME_DESTS.has(first(req.headers["sec-fetch-dest"]))) {
      setHeader(headers, "if-none-match", undefined);
      setHeader(headers, "if-modified-since", undefined);
    }

    if (secure) {
      // The remote server sees its own name, not the proxy's: virtual hosts, CORS and CSRF checks agree.
      setHeader(headers, "host", targetUrl.host);
      if (req.headers.origin) setHeader(headers, "origin", target);
      const ref = first(req.headers.referer);
      if (ref) {
        try {
          const r = new URL(ref);
          setHeader(headers, "referer", `${target}${r.pathname}${r.search}`);
        } catch {
          setHeader(headers, "referer", undefined);
        }
      }
    } else if (NEXT_DEV_FILE.test(url)) {
      // Next's dev server answers 403 for its own files when the page that asks is at 127.0.0.1 and not localhost.
      const host = checkedHost(first(req.headers.host), (server.address() as AddressInfo).port);
      if (host !== null && first(req.headers.origin).toLowerCase() === `http://${host}`) setHeader(headers, "origin", undefined);
    }
    const page = req.method === "GET" && FRAME_DESTS.has(first(req.headers["sec-fetch-dest"]));
    // Its page is behind the `#`, which no server hears of: every page is its start page.
    if (page && !asked && !/\.\w+$/.test(url.split("?")[0]!) && hashed()) url = `/${url.includes("?") ? url.slice(url.indexOf("?")) : ""}`;
    let upstream: http.ClientRequest | undefined;
    let answered = false;
    let mends = MANIFEST_RETRIES;
    /** A page that sends someone signed in elsewhere, as a home page may: asked for once more with nobody signed in. */
    let sent: IncomingMessage | null = null;
    const signedIn = page && !!cookie && cookie !== first(req.headers.cookie);
    // The browser went away, or its upload broke off: the upstream request goes too.
    res.on("close", () => {
      if (!res.writableEnded) upstream?.destroy();
    });
    req.on("error", () => upstream?.destroy());
    const ask = (again: number): void => {
      try {
        upstream = (secure ? https : http).request({
          agent,
          hostname: targetUrl.hostname.replace(/^\[|\]$/g, ""),
          port: targetUrl.port || (secure ? 443 : 80),
          ...(secure && !/^[\d.]+$|:/.test(targetUrl.hostname) ? { servername: targetUrl.hostname } : {}),
          method: req.method,
          path: url,
          headers: headers as OutgoingHttpHeaders,
          setHost: false,
        });
      } catch (err) {
        // Node refused to build the request (a header or path it will not send): nothing went up.
        answerFailure(res, err, 502, log);
        return;
      }

      const asked = upstream;
      asked.on("error", (err: NodeJS.ErrnoException) => {
        if (answered || res.headersSent) {
          res.destroy();
          return;
        }
        answered = true;
        const why = err.code ?? err.message;
        if (err.code === "ECONNREFUSED") started = false;
        if (err.code === "ECONNREFUSED" || err.code === "ECONNRESET") safeSignal(options.onAppSignal, { kind: "unreachable", code: err.code });
        if (fixtureMode === "fallback") {
          const hit = fixtureFor();
          if (hit) {
            sendFixture(req, res, hit, fixtures!.file);
            return;
          }
        }
        if (fixtureMode === "replay" || fixtureMode === "fallback") {
          const asked = `${req.method ?? "GET"} ${url.split("#")[0]}`;
          sendText(res, 502, `Inspa proxy: no fixture matched ${asked}, and the dev server at ${target} could not be reached (${why}).\n`);
          return;
        }
        sendText(res, 502, `Inspa proxy: could not reach the dev server at ${target} (${why}). Is it still running?\n`);
      });
      asked.on("response", (from) => {
        if (signedIn && sent === null && (from.statusCode ?? 0) >= 300 && (from.statusCode ?? 0) < 400) {
          from.resume();
          sent = Object.assign(Readable.from([]), {
            statusCode: from.statusCode,
            statusMessage: from.statusMessage,
            headers: from.headers,
            rawHeaders: from.rawHeaders,
          }) as unknown as IncomingMessage;
          setHeader(headers, "cookie", req.headers.cookie);
          return ask(again);
        }
        if (sent !== null && from.statusCode !== 200) {
          from.resume();
          return answer(sent);
        }
        const failed = page && mends > 0 && from.statusCode === 500;
        if (!failed && (!chunk || from.statusCode !== 200 || from.headers["content-encoding"])) return answer(from);
        const parts: Buffer[] = [];
        from.on("data", (part: Buffer) => void parts.push(part));
        from.on("error", () => res.destroy());
        from.on("end", () => {
          if (res.destroyed) return;
          const body = Buffer.concat(parts);
          if (failed) {
            if (isManifestError(from, body) && mendManifest(options.root)) {
              mends--;
              return void setTimeout(() => !res.destroyed && ask(again), MANIFEST_RETRY_MS);
            }
          } else if (again > 0 && isCutShort(body)) return void setTimeout(() => !res.destroyed && ask(again - 1), CHUNK_RETRY_MS);
          const { statusCode, statusMessage, headers, rawHeaders } = from;
          answer(Object.assign(Readable.from([body]), { statusCode, statusMessage, headers, rawHeaders }) as unknown as IncomingMessage);
        });
      });
      const answer = (up: IncomingMessage): void => {
        if (answered) {
          up.destroy();
          return;
        }
        const status = up.statusCode ?? 0;
        if (page) sample.answered(url, status, up.headers.location);
        if (page && status < 300) started = true;
        if (page && !started && again > 0 && (status === 404 || status >= 500)) {
          up.resume();
          setTimeout(() => {
            if (!res.destroyed) ask(again - 1);
          }, START_RETRY_MS);
          return;
        }
        answered = true;
        // Fixtures (#242): in fallback, a 5xx from the target is answered from a fixture when one matches.
        if (fixtureMode === "fallback" && (up.statusCode ?? 0) >= 500) {
          const hit = fixtureFor();
          if (hit) {
            up.resume();
            sendFixture(req, res, hit, fixtures!.file);
            return;
          }
        }
        if (fixtureMode === "record") recordResponse(req, url, up, fixtures!, target, log);
        try {
          const port = (server.address() as AddressInfo).port;
          // One check of `Host` for both sign-in rules (./session.ts): a `Host` that fails it never reaches a
          // `Location`, and that response's cookies pass through byte for byte.
          const checked = checkedHost(first(req.headers.host), port);
          const hop: SessionHop = {
            browserHost: checked ?? `${HOST}:${port}`,
            targetHostname: targetUrl.hostname,
            cookies: adjustsHeaders && checked !== null,
          };
          respond(
            req,
            res,
            up,
            target,
            early === null ? SCRIPT_TAG : SCRIPT_TAG + EARLY_TAG,
            framing(proxyHost(req, port)),
            hop,
            early === null ? null : runtimeEditing,
          );
          if (options.onAppSignal) signalResponse(options.onAppSignal, req, up, target, hop.browserHost);
        } catch (err) {
          // Relaying this response threw (e.g. a status line or header Node will not send on): 502 for it alone.
          up.destroy();
          answerFailure(res, err, 502, log);
        }
      };

      // Asked again, the request (a page's GET) has no body left to send.
      if (req.readableEnded) asked.end();
      else req.pipe(asked);
    };
    ask(chunk ? CHUNK_RETRIES : START_RETRIES);
  };

  // Hot reload over WebSocket (#1425): upgrades go to the dev server as raw sockets.
  const upgrades = forwardUpgrades(server, targetUrl, log, options.onAppSignal, secure ? options.ca : undefined, options.root);

  const close = (): Promise<void> =>
    new Promise((resolve) => {
      server.close(() => resolve());
      upgrades.close();
      server.closeAllConnections();
      agent.destroy();
      void uses.close();
    });

  return loadEarlySource(overlayDir).then((source) => {
    // #1632: the same early script points a hot-reload socket that names the dev server's own port at the proxy (./socket.ts).
    // #950: and fires `inspa:hot-update` on the dev server's rebuilds, so the overlay posts a crash again (./hot-update-tap.ts).
    early = source === null ? null : SETTLE_TAGS + source + socketRewriteSource(targetUrl) + hotUpdateTapSource();
    return new Promise<ProxyHandle>((resolve, reject) => {
      server.once("error", reject);
      server.listen(options.port ?? 0, HOST, () => {
        server.off("error", reject);
        const port = (server.address() as AddressInfo).port;
        resolve({ port, url: `http://${HOST}:${port}`, target, server, adjustsHeaders, fixtures, close });
      });
    });
  });
}

/**
 * Frame status (FR-8, ./app-signals.ts): the dev server answered; and when this was a page navigation (a `GET` for a
 * document or a frame, or one without `Sec-Fetch-Dest`), whether it redirected (sign-in) or showed the page.
 */
function signalResponse(listener: AppSignalListener, req: IncomingMessage, up: IncomingMessage, target: string, browserHost: string): void {
  safeSignal(listener, { kind: "reachable" });
  if (req.method === "GET" && isWebpackHotMiddleware(req.url)) tapEventStream(listener, up);
  const dest = first(req.headers["sec-fetch-dest"]);
  const from = req.url ?? "/";
  if (req.method !== "GET" || !(dest === "" || FRAME_DESTS.has(dest)) || !from.startsWith("/")) return;
  const status = up.statusCode ?? 0;
  const location = first(up.headers.location);
  if (status >= 300 && status < 400 && location) {
    const sent = rewriteLocation(location, { target, browserHost });
    const to = redirectRoute(sent, from, browserHost);
    const away = to === null ? offsiteRedirect(sent, from, browserHost) : null;
    safeSignal(listener, away ? { kind: "redirect", from, to, status, provider: away.provider, offsite: away.path } : { kind: "redirect", from, to, status });
  } else if (status >= 200 && status < 300 && /^text\/html\s*(;|$)/i.test(first(up.headers["content-type"]).trim())) {
    safeSignal(listener, { kind: "page", route: from, status });
  }
}

/** webpack-hot-middleware's streams heard so far: each gets the next negative number (WebSockets count up from 1). */
let eventStreams = 0;

/**
 * webpack-hot-middleware's `/__webpack_hmr` (FR-8, #950): its JSON events, read off the dev server's side as they are
 * relayed (a second `data` listener; the page gets the same bytes), as `hmr` signals of one channel. Only an
 * uncompressed `200 text/event-stream`.
 */
function tapEventStream(listener: AppSignalListener, up: IncomingMessage): void {
  const encoding = first(up.headers["content-encoding"]).trim().toLowerCase();
  if (up.statusCode !== 200 || (encoding && encoding !== "identity")) return;
  if (!/^text\/event-stream\s*(;|$)/i.test(first(up.headers["content-type"]).trim())) return;
  const socket = -++eventStreams;
  up.on(
    "data",
    createSseTap((data) => {
      let message: unknown;
      try {
        message = JSON.parse(data);
      } catch {
        return;
      }
      safeSignal(listener, { kind: "hmr", via: "next", message, socket });
    }),
  );
}

/** How a page's framing headers are changed (./headers.ts); null when they pass through. */
interface Framing {
  target: string;
  /** `host:port` the browser loads the injected script from. */
  proxyHost: string;
  /** `frame-ancestors` sources: the Inspa UI's origin, or the fallback. */
  frameAncestors: string;
  report: (changes: string[]) => void;
}

/**
 * The proxy's `host:port` for a CSP source: the request's `Host` when it is plainly this proxy on a
 * loopback name, else `127.0.0.1:<port>`. A `Host` header never reaches a policy unchecked.
 */
function proxyHost(req: IncomingMessage, port: number): string {
  const host = first(req.headers.host).toLowerCase();
  return host === `localhost:${port}` || host === `${HOST}:${port}` ? host : `${HOST}:${port}`;
}

/**
 * A request for a script the proxy may edit as a webpack runtime: a `.js` GET, not Next's (`/_next/`), and not one from
 * `/node_modules/`, which only Vite serves. Those keep their `content-length`: without it, Chrome fails a large one
 * (`ERR_CACHE_WRITE_FAILURE`) when several pages load it at once, and all but one of the pages stay empty.
 */
function mayBeWebpackRuntime(req: IncomingMessage): boolean {
  const scriptPath = (req.url ?? "").split(/[?#]/)[0]!;
  const dest = first(req.headers["sec-fetch-dest"]);
  return req.method === "GET" && /\.js$/i.test(scriptPath) && !/^\/_next\/|\/node_modules\//.test(scriptPath) && (dest === "" || dest === "script");
}

/** Whether webpack runtimes may be edited now, and the watch over each HTML page for what turns that off. */
interface RuntimeEditing {
  enabled(): boolean;
  watch(): Duplex;
}

/** What a sign-in needs to survive the hop (./session.ts). */
interface SessionHop {
  /** `host:port` the browser reached the proxy under, checked (`browserHost()`). */
  browserHost: string;
  /** The dev server's hostname. */
  targetHostname: string;
  /** Whether a `Set-Cookie` `Domain` that no longer matches may be removed: loopback target, no `keepHeaders`, and a `Host` that passed `checkedHost`. */
  cookies: boolean;
}

/** Relay one upstream response to the browser, injecting `tag` when it is an HTML page. */
function respond(
  req: IncomingMessage,
  res: ServerResponse,
  up: IncomingMessage,
  target: string,
  tag: string,
  framing: Framing | null,
  hop: SessionHop,
  runtime: RuntimeEditing | null = null,
): void {
  const status = up.statusCode ?? 502;
  // Node has already undone the upstream's chunking and frames the body again for the browser.
  const headers = headerMap(up.rawHeaders, (lower) => lower === "transfer-encoding");

  // Sign-in (#1449): redirects to the dev server stay in the proxy, and its cookies stay storable.
  const location = first(up.headers.location);
  if (location) {
    const next = rewriteLocation(location, { target, browserHost: hop.browserHost });
    if (next !== location) setHeader(headers, "location", next);
  }
  if (hop.cookies) adjustSetCookieHeaders(headers, { targetHostname: hop.targetHostname, browserHostname: hostnameOf(hop.browserHost) });

  if (status >= 500 && !up.headers["content-type"] && req.method === "GET" && FRAME_DESTS.has(first(req.headers["sec-fetch-dest"]))) {
    // A server that broke answers with a bare line and still says "not in a frame": the browser would draw a grey box.
    // The page throws instead, once the overlay listens, which reads that as a crash, and the canvas says so (FR-8). It
    // loads again when the server is back.
    up.resume();
    const words = `Your app's server answered with an error (${status}) instead of this page`;
    sendText(
      res,
      status,
      `<!doctype html><html><head>${tag}</head><body><script>const t = setInterval(() => { if (!document.querySelector("[data-inspa-overlay]")) return; clearInterval(t); throw new Error(${JSON.stringify(words)}) }, 100); setInterval(() => fetch(location.href, { headers: { accept: "text/html" } }).then((r) => { if (r.ok) location.reload() }, () => {}), 3000)</script></body></html>`,
      "text/html; charset=utf-8",
    );
    return;
  }

  const hasBody = req.method !== "HEAD" && status !== 204 && status !== 304 && status >= 200;
  const isHtml = /^text\/html\s*(;|$)/i.test(first(up.headers["content-type"]).trim());
  const dest = first(req.headers["sec-fetch-dest"]);
  const coding = first(up.headers["content-encoding"]).trim().toLowerCase();
  const decoder = coding === "" || coding === "identity" ? null : DECODERS[coding];
  const inject = hasBody && isHtml && (dest === "" || FRAME_DESTS.has(dest)) && decoder !== undefined;
  // A webpack runtime gets the statements that hand `__webpack_require__` to the early script (#1614,
  // ./webpack-runtime.ts). Only `.js` scripts with a 200, only when there is an early script to hand it to.
  const isScript = /^(?:text|application)\/(?:x-)?(?:java|ecma)script\s*(;|$)/i.test(first(up.headers["content-type"]).trim());
  // Next's runtime is reached through its chunk array instead (`/_next/`).
  const webpackRuntime = runtime !== null && runtime.enabled() && hasBody && status === 200 && isScript && mayBeWebpackRuntime(req) && decoder !== undefined;

  const fail = (err: Error | null): void => {
    // The upstream died (or sent a broken body) mid-response: the status line is gone, so drop the connection.
    if (err) res.destroy();
  };

  if (webpackRuntime) {
    // The body may change length, and is sent decoded. The headers go out with the body's first byte: a
    // runtime the parser has not finished with yet is sent as it came, and must not be kept by the browser.
    setHeader(headers, "content-length", undefined);
    setHeader(headers, "content-encoding", undefined);
    const editor = createWebpackRuntimeTransform({
      onUnfinished: () => {
        setHeader(headers, "cache-control", "no-store");
        setHeader(headers, "etag", undefined);
        setHeader(headers, "last-modified", undefined);
      },
    });
    let headed = false;
    const head = (): void => {
      if (headed) return;
      headed = true;
      res.writeHead(status, up.statusMessage, headers);
    };
    const withHead = new Transform({
      transform(chunk: Buffer, _encoding, done) {
        head();
        done(null, chunk);
      },
      flush(done) {
        head();
        done();
      },
    });
    pipeline([up, ...(decoder ? [decoder()] : []), editor, withHead, res], fail);
    return;
  }

  if (!inject) {
    res.writeHead(status, up.statusMessage, headers);
    if (hasBody && isEventStream(first(up.headers["content-type"]))) {
      // Hot reload over an event stream (#1425): the browser's EventSource opens when the headers
      // arrive, which can be long before the first event, and small events must not wait for more.
      res.flushHeaders();
      res.socket?.setNoDelay(true);
    }
    pipeline(up, res, fail);
    return;
  }

  setHeader(headers, "content-length", undefined);
  setHeader(headers, "content-encoding", undefined);
  // Framing headers (#1448): only on the documents injected into, only in front of a loopback dev server.
  let meta: Duplex | null = null;
  if (framing) {
    const adjusted = adjustFramingHeaders(headers, { target: framing.target, proxyHost: framing.proxyHost, frameAncestors: framing.frameAncestors });
    const allow = { nonce: adjusted.nonce, source: `http://${framing.proxyHost}/__inspa/` };
    tag = withNonce(tag, adjusted.nonce);
    framing.report(adjusted.changes);
    meta = createMetaCspRewriter(allow, () => framing.report(["<meta> Content-Security-Policy script-src allows the Inspa script"]));
  }
  res.writeHead(status, up.statusMessage, headers);
  // Send the headers now: a streamed page may take a while to produce its first byte.
  res.flushHeaders();
  const injector = createHtmlInjector(tag);
  const stages: Duplex[] = [...(decoder ? [decoder()] : []), ...(runtime ? [runtime.watch()] : []), injector, ...(meta ? [meta] : [])];
  pipeline([up, ...stages, res], fail);
}
