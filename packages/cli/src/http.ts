/**
 * Shared request-body helpers for the local Inspa API routes (#956).
 *
 * Every route used to have its own `readBody` that did `raw += chunk` on Buffer chunks. That
 * decodes each chunk on its own, so a multi-byte UTF-8 character (é, emoji, CJK) split across
 * two chunks turned into U+FFFD, and the size check counted UTF-16 characters, not bytes.
 * These helpers collect the raw Buffers, count bytes, and decode once at the end.
 *
 * Status contract: an over-limit body throws {@link BodyTooLargeError} (routes answer **413**),
 * a body that isn't JSON throws {@link BadJsonError} (routes answer **400**).
 * {@link bodyErrorStatus} maps either (or any other parse error) to the right status.
 */
import type { IncomingMessage, ServerResponse } from "node:http";

/** The request body is over the route's byte limit → 413. */
export class BodyTooLargeError extends Error {
  readonly status = 413;
  constructor(readonly maxBytes: number) {
    super("Request body is too large");
    this.name = "BodyTooLargeError";
  }
}

/** What a malformed JSON body is answered with: fixed words, never anything that was sent (#1572). */
export const BAD_JSON_MESSAGE = "The request body is not valid JSON";

/**
 * The request body isn't valid JSON → 400.
 *
 * The message is always {@link BAD_JSON_MESSAGE} (#1572). It takes no argument on purpose: V8's
 * `JSON.parse` message quotes about ten characters of the input around the error ("Unexpected token
 * 's', ..."K":<start of the value>"... is not valid JSON"), so passing it on puts the start of a pasted secret
 * into the reply, and into whatever shows or logs replies. Not even the position is passed on: the
 * only place to read it from is that same message, where the quoted input comes first.
 */
export class BadJsonError extends Error {
  readonly status = 400;
  constructor() {
    super(BAD_JSON_MESSAGE);
    this.name = "BadJsonError";
  }
}

export interface ReadBodyOptions {
  /** Largest accepted body, in bytes (not characters). */
  maxBytes: number;
}

/**
 * Read the whole request body as UTF-8 text, decoded once from the collected bytes.
 * Rejects with {@link BodyTooLargeError} as soon as more than `maxBytes` bytes arrive; the rest
 * of the body is drained (not buffered) so the route can still send its 413 response.
 */
export function readBody(req: IncomingMessage, { maxBytes }: ReadBodyOptions): Promise<string> {
  const stashed = takeStashedBody(req);
  if (stashed) {
    if (stashed.over || stashed.bytes.length > maxBytes) return Promise.reject(new BodyTooLargeError(maxBytes));
    return Promise.resolve(stashed.bytes.toString("utf8"));
  }
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let over = false;
    req.on("data", (chunk: Buffer | string) => {
      if (over) return;
      const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
      size += buf.length;
      if (size > maxBytes) {
        over = true;
        chunks.length = 0;
        reject(new BodyTooLargeError(maxBytes));
        return;
      }
      chunks.push(buf);
    });
    req.on("end", () => {
      if (!over) resolve(Buffer.concat(chunks, size).toString("utf8"));
    });
    req.on("error", (e) => {
      if (!over) reject(e);
    });
  });
}

/**
 * A body the router's command check (command-check.ts) has already read off the stream, so the handler's
 * {@link readBody} gets these bytes instead of a drained stream. `over` means it was over the check's cap, which is
 * at least the route's own limit, so the handler answers its usual 413.
 */
export type StashedBody = { over: false; bytes: Buffer } | { over: true };

const stashedBodies = new WeakMap<IncomingMessage, StashedBody>();

/** Hand a body read by the router to the request's handler; its next {@link readBody} takes it (once). */
export function stashBody(req: IncomingMessage, body: StashedBody): void {
  stashedBodies.set(req, body);
}

/** The stashed body, removed so it is read once; undefined when the router read none. */
export function takeStashedBody(req: IncomingMessage): StashedBody | undefined {
  const body = stashedBodies.get(req);
  if (body) stashedBodies.delete(req);
  return body;
}

export interface ReadJsonBodyOptions extends ReadBodyOptions {
  /** What an empty (or whitespace-only) body parses to; by default an empty body is malformed JSON. */
  empty?: unknown;
}

/** {@link readBody} then `JSON.parse`; malformed JSON throws {@link BadJsonError}. */
export async function readJsonBody(req: IncomingMessage, opts: ReadJsonBodyOptions): Promise<unknown> {
  const raw = await readBody(req, opts);
  if (opts.empty !== undefined && !raw.trim()) return opts.empty;
  return parseJsonText(raw);
}

/**
 * `JSON.parse` for text that came from a request: malformed JSON throws {@link BadJsonError}, whose
 * message holds nothing from the text. Routes that read the body themselves use this instead of a bare
 * `JSON.parse`, whose own error message quotes the input (#1572).
 */
export function parseJsonText(raw: string): unknown {
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    throw new BadJsonError();
  }
}

/** The HTTP status for an error thrown while reading or validating a request body: 413 when too large, else 400. */
export function bodyErrorStatus(e: unknown): 400 | 413 {
  return e instanceof BodyTooLargeError ? 413 : 400;
}

/** Write a JSON response (no caching). */
export function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

/** The headers of a file the browser saves as `name`. */
export const attachment = (type: string, name: string, length: number) => ({
  "content-type": type,
  "content-length": length,
  "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(name)}`,
  "cache-control": "no-store",
});
