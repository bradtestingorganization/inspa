/**
 * The server's side of selection tokens (#1422).
 *
 * The check itself is not here. It is where a location is used: `resolveSource` and `commitSource`
 * in @inspa/core (source-resolve.ts), the one function that turns a client's location into a
 * position in a file, and the one that writes the file back. Every edit helper goes through them,
 * so a route cannot parse a location on its own terms and there is no second reading of a request
 * that could disagree with the first.
 *
 * What this file does for the HTTP routes, once, around all of them (`guardEditRoutes`):
 *   - **the transport.** A location can never travel without its token: the client writes the token
 *     inside the location string (`src/A.tsx:42:5#<rev>.<mark>`), in the body and in the query.
 *     Here each such string is taken apart: the routes see the plain location they always saw
 *     (they put it in history, in answers, in prompts), and the token goes into the request's
 *     context, bound to exactly that string. When a route's helper resolves that string, the
 *     resolver finds its token there. A location that came without one has none, and in a runtime
 *     session the resolver refuses it, however it is spelled.
 *   - **one answer.** Whatever a helper or a route does with a refusal (most turn it into their
 *     own "invalid" error), the response is `409 { ok: false, reason: "stale-source", why, at }`.
 *     Nothing was written: the refusal comes before any write, and `commitSource` writes nothing
 *     for a request that has one.
 *   - **the way on.** After a request's own writes, the new tokens of the locations it used, where
 *     they can be told exactly (`tokensAfter`), go back in `X-Inspa-Selection-Update`. For any
 *     other location the page describes the element again after its hot update.
 * Which sessions need a token is the server's own knowledge (`noteRuntimeSession`, said by
 * app-proxy.ts when it starts a proxy for a project with no plugin), never the request's.
 *
 * Also here: `fileRev`, the identity of a project file's text, which the proxy answers
 * `GET /__inspa/rev` with.
 */
import { readFileSync, realpathSync, statSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { Readable } from "node:stream";
import { editRequests, hashSource, newEditRequest, splitSelectionToken, tokensAfter, type EditRequestContext } from "@inspa/core";
import { MAX_CHECKED_BODY } from "./command-check.js";
import { BodyTooLargeError, takeStashedBody } from "./http.js";

export {
  hashSource,
  isRuntimeSession,
  makeSelectionToken,
  noteRuntimeSession,
  sourceMark,
  splitSelectionToken,
  STALE_SOURCE_ERROR,
  NO_TOKEN_ERROR,
} from "@inspa/core";

/** Largest file hashed. A source file a designer edits is far below it. */
const MAX_BYTES = 4 * 1024 * 1024;
/** Most bytes of a JSON body held while its tokens are taken out (the routes have their own, smaller limits). */
const MAX_HELD_BODY = 96 * 1024 * 1024;

/** The response header that carries the new tokens after a request's own writes: URI-encoded JSON `{ "<location>": "<token>" }`. */
export const SELECTION_UPDATE_HEADER = "x-inspa-selection-update";

/**
 * The request header with the tokens of the designer's current selection (#1754), the same shape:
 * the UI sends it with every request while it holds any. A location of the request that came plain
 * is bound to its token from here (one in the body or the query wins), so it is held to the file
 * the page drew it from in every session, also on the first request to a route and with the build
 * plugin, where a plain location is otherwise taken as it is. And a request that has it is the
 * editor's: it writes nothing, and hands no agent an element, from a location that came without a
 * token (a change kept from before the page last changed). A plain location is still read. A request
 * without the header (a script, an agent's MCP tool, the CLI) is answered as before: in a project with
 * the build plugin, those callers' plain locations are taken as they are.
 */
export const SELECTION_TOKENS_HEADER = "x-inspa-selection-tokens";
/** Most tokens taken from that header. */
const MAX_HEADER_TOKENS = 500;

/** The tokens of `SELECTION_TOKENS_HEADER`: location → token, each one a token for exactly that location. */
export function headerTokens(raw: string | string[] | undefined): Map<string, string> {
  const out = new Map<string, string>();
  if (typeof raw !== "string" || !raw || raw.length > 256 * 1024) return out;
  try {
    const parsed: unknown = JSON.parse(decodeURIComponent(raw));
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return out;
    for (const [location, token] of Object.entries(parsed).slice(0, MAX_HEADER_TOKENS)) {
      if (typeof token === "string" && splitSelectionToken(token)?.location === location) out.set(location, token);
    }
  } catch {
    // not a header this can read: no proof from it
  }
  return out;
}

/**
 * The text of the project file `file` (POSIX, relative to `root`) as it is on disk now. Null when
 * it is not a plain file inside `root` (a link that leads out of the project is outside it), is in
 * `node_modules`, or is too large.
 */
export function readProjectFile(root: string, file: string): string | null {
  if (!file || file.includes("\0") || path.isAbsolute(file) || /^[A-Za-z]:/.test(file)) return null;
  const parts = file.split("/");
  if (parts.includes("..") || parts.includes("") || parts.includes(".") || parts.includes("node_modules")) return null;
  try {
    const base = realpathSync(path.resolve(root));
    // Where the name really leads: a link inside the project that points out of it is not a project file.
    const full = realpathSync(path.resolve(base, ...parts));
    if (!full.startsWith(base + path.sep) || full.split(path.sep).includes("node_modules")) return null;
    const stat = statSync(full);
    if (!stat.isFile() || stat.size > MAX_BYTES) return null;
    return readFileSync(full, "utf8");
  } catch {
    return null;
  }
}

/** The hash of a project file on disk now, or null (see `readProjectFile`). The proxy answers `GET /__inspa/rev` with it. */
export function fileRev(root: string, file: string): string | null {
  const text = readProjectFile(root, file);
  return text === null ? null : hashSource(text);
}

/**
 * `value` with every selection token taken out of its strings: each `location#rev.mark` becomes
 * `location`, and `tokens` gets `location → token`. Two different tokens for one location string
 * cannot both be meant: the location is then left without any (and is refused where a token is needed).
 */
export function takeTokens(value: unknown, tokens: Map<string, string>, clashes: Set<string>, depth = 0): unknown {
  if (typeof value === "string") {
    const token = splitSelectionToken(value);
    if (!token) return value;
    const had = tokens.get(token.location);
    if (had !== undefined && had !== value) clashes.add(token.location);
    tokens.set(token.location, value);
    return token.location;
  }
  if (depth > 12 || typeof value !== "object" || value === null) return value;
  if (Array.isArray(value)) return value.map((item) => takeTokens(item, tokens, clashes, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [name, item] of Object.entries(value)) out[name] = takeTokens(item, tokens, clashes, depth + 1);
  return out;
}

type Route = (req: IncomingMessage, res: ServerResponse, path: string) => boolean;

/** A request the routes can read like the real one, with the body they are given. */
function standIn(req: IncomingMessage, url: string): IncomingMessage & Readable {
  const copy = new Readable({ read() {} }) as Readable & Record<string, unknown>;
  for (const name of ["method", "headers", "rawHeaders", "httpVersion", "httpVersionMajor", "httpVersionMinor", "socket", "trailers", "rawTrailers"] as const) {
    copy[name] = req[name];
  }
  copy.url = url;
  copy.connection = req.socket;
  copy.complete = false;
  copy.aborted = false;
  return copy as unknown as IncomingMessage & Readable;
}

/** The request's URL with the tokens taken out of its query values. */
function urlWithoutTokens(url: string, tokens: Map<string, string>, clashes: Set<string>): string {
  const at = url.indexOf("?");
  if (at < 0 || (!url.includes("#") && !url.includes("%23"))) return url;
  try {
    const params = new URLSearchParams(url.slice(at + 1));
    const next = new URLSearchParams();
    for (const [name, value] of params) next.append(name, takeTokens(value, tokens, clashes) as string);
    return `${url.slice(0, at)}?${next.toString()}`;
  } catch {
    return url;
  }
}

/**
 * Make every answer of this request follow from what the resolver found: 409 when a location was
 * refused (whatever the route would have said), and the new tokens after a write.
 */
function answerFor(res: ServerResponse, context: EditRequestContext): void {
  if (typeof res.writeHead !== "function" || typeof res.end !== "function") return;
  const writeHead = res.writeHead.bind(res) as (status: number, ...rest: unknown[]) => ServerResponse;
  const end = res.end.bind(res) as (...args: unknown[]) => ServerResponse;
  const write = res.write.bind(res) as (...args: unknown[]) => boolean;
  let refused = false;
  const refuse = (): void => {
    refused = true;
    for (const name of res.getHeaderNames()) res.removeHeader(name);
    writeHead(409, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  };
  const body = (): string => {
    const refusal = context.refusal!;
    return JSON.stringify({ ok: false, reason: "stale-source", why: refusal.why, at: refusal.at, error: refusal.message });
  };
  res.writeHead = ((status: number, ...rest: unknown[]) => {
    if (context.refusal && !res.headersSent) {
      refuse();
      return res;
    }
    if (status >= 200 && status < 300 && context.commits.length && !res.headersSent) {
      const tokens = tokensAfter(context);
      if (Object.keys(tokens).length) res.setHeader(SELECTION_UPDATE_HEADER, encodeURIComponent(JSON.stringify(tokens)));
    }
    return writeHead(status, ...rest);
  }) as typeof res.writeHead;
  res.write = ((...args: unknown[]) => (refused ? true : write(...args))) as typeof res.write;
  res.end = ((...args: unknown[]) => {
    if (context.refusal && !res.headersSent) refuse();
    if (!refused) return end(...args);
    const done = args.find((arg) => typeof arg === "function");
    return done ? end(body(), done) : end(body());
  }) as typeof res.end;
}

/** A request made ready for an edit-request context: what the routes read, and how its body reaches them. */
interface Prepared {
  context: EditRequestContext;
  /** The request to hand to the routes: the real one, or a stand-in whose body arrives with `feed()`. */
  request: IncomingMessage;
  /** Read the real body, take its tokens out, and let it through. A no-op when there is no JSON body. */
  feed(): void;
  /** Put the real request back as it was (when no route took it). */
  undo(): void;
}

function prepare(req: IncomingMessage, res: ServerResponse): Prepared {
  const tokens = new Map<string, string>();
  const clashes = new Set<string>();
  const before = req.url;
  const url = urlWithoutTokens(req.url ?? "/", tokens, clashes);
  const selected = headerTokens(req.headers?.[SELECTION_TOKENS_HEADER]);
  // The editor sends its selection's tokens with every request: from it, no plain location is written or handed to an agent (#1754).
  const context = newEditRequest(tokens, selected.size > 0);
  // #198: a guest's direct edit runs its route inside core `runGuestDirectEdit`'s request, which checks each write
  // against the host's locks (`beforeCommit`) and puts the edit's writes back when one is refused (`commits`). This
  // request shares both with it. Any other outer request is left as it was.
  const outer = editRequests.getStore();
  if (outer?.beforeCommit) {
    context.commits = outer.commits;
    context.beforeCommit = (commit) => outer.beforeCommit?.(commit);
  }
  const settle = (): void => {
    for (const location of clashes) tokens.delete(location);
    // The selection's tokens, for the locations that came without one of their own.
    for (const [location, token] of selected) if (!tokens.has(location) && !clashes.has(location)) tokens.set(location, token);
  };
  // Before the routes run: one that answers at once is held to the same answer. With nothing
  // refused and nothing written the response is passed on as it is.
  answerFor(res, context);
  const json = req.method === "POST" && /^application\/json\b/i.test(String(req.headers?.["content-type"] ?? ""));
  if (!json) {
    // No JSON body to read: the routes get the request itself, with its query's tokens taken out.
    if (url !== before) req.url = url;
    settle();
    return { context, request: req, feed: () => {}, undo: () => void (url !== before && (req.url = before)) };
  }
  // The routes get a stand-in. The one that takes the request waits on it for the body, which
  // arrives with its tokens taken out and bound, in this request's context, to their locations.
  const gated = standIn(req, url);
  const feed = (): void => {
    // The router's command check (command-check.ts) may have read the body already: then it is here, not on the stream.
    const stashed = takeStashedBody(req);
    if (stashed) {
      if (stashed.over) gated.destroy(new BodyTooLargeError(MAX_CHECKED_BODY));
      else deliver(stashed.bytes);
      return;
    }
    req.once("aborted", () => {
      (gated as unknown as { aborted: boolean }).aborted = true;
      gated.emit("aborted");
    });
    const chunks: Buffer[] = [];
    let size = 0;
    let over = false;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_HELD_BODY) over = true;
      else chunks.push(chunk);
    });
    req.on("error", (err) => gated.destroy(err));
    req.on("end", () => {
      if (over) {
        gated.destroy(new Error("Request body is too large"));
        return;
      }
      deliver(Buffer.concat(chunks));
    });
  };
  /** Take the body's tokens out, bind them, and hand the body to the route through the stand-in. */
  const deliver = (raw: Buffer): void => {
    let body = raw;
    try {
      const parsed: unknown = JSON.parse(body.toString("utf8"));
      const plain = takeTokens(parsed, tokens, clashes);
      if (tokens.size) body = Buffer.from(JSON.stringify(plain), "utf8");
    } catch {
      // not JSON after all: the route says so itself
    }
    settle();
    if (body.length) gated.push(body);
    (gated as unknown as { complete: boolean }).complete = true;
    gated.push(null);
  };
  return { context, request: gated, feed, undo: () => {} };
}

/**
 * One handler for all of `routes`: each request runs in an edit-request context (see the top of
 * this file and core's source-resolve.ts). A route added to the registry is inside it without
 * doing anything.
 */
export function guardEditRoutes(routes: readonly Route[]): Route {
  return (req, res, route) => {
    const prepared = prepare(req, res);
    let taken = false;
    editRequests.run(prepared.context, () => {
      taken = routes.some((handle) => handle(prepared.request, res, route));
    });
    if (taken) prepared.feed();
    else prepared.undo();
    return taken;
  };
}

/**
 * The same for a handler that answers asynchronously whether it took the request (the options,
 * plan and preview API, api.ts): every request it is given runs in an edit-request context, so the
 * locations in a selection it is sent come with their tokens, are resolved by the one resolver, and
 * are answered 409 the same way when they do not hold.
 */
export function inEditRequest(
  handler: (req: IncomingMessage, res: ServerResponse) => Promise<boolean>,
): (req: IncomingMessage, res: ServerResponse) => Promise<boolean> {
  return (req, res) => {
    const prepared = prepare(req, res);
    const done = editRequests.run(prepared.context, () => handler(prepared.request, res));
    prepared.feed();
    return done;
  };
}
