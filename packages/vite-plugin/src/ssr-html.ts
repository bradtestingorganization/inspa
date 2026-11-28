/**
 * The overlay's `<script>` in server-rendered pages (#1631).
 *
 * `transformIndexHtml` only reaches an `index.html`. A framework that renders the document itself on
 * the Vite dev server (React Router 7 framework mode, Remix 2, and others that answer through Vite's
 * middleware stack) never calls it, so its pages had the stamps but no overlay, and nothing was
 * selectable. `injectClientIntoHtml(req, res, tag)` wraps one dev-server response: when it is an HTML
 * page, `tag` is appended after its last byte.
 *
 * Why after the last byte, and not somewhere in `<head>`: finding a place inside the document means
 * tokenizing HTML (comments, raw text, script escapes, templates, foreign content), and every place
 * a hand-written tokenizer gets wrong puts the tag inside some text, where it never runs and can
 * corrupt the app's own script. Appended after the end, the tag needs no knowledge of the document:
 * the parser treats a start tag after `</html>` (or after the last byte of a page without one) as
 * part of `<body>`, and puts the script at its end. That is also the one place React's hydration of
 * `document` ignores: React 18 skips extra nodes at the end of `<body>` (and of `<head>`), React 19
 * skips unknown nodes. The script is a module, deferred like the app's own, so it runs once the page
 * is parsed; the overlay then waits for React to hydrate `document` before it adds its layer (#1630).
 * The alternative, right after a leading `<!doctype>` (an implied `<head>`), was measured and
 * rejected: the parser then ignores the app's own `<head ...>` tag, so its attributes are lost.
 *
 * - Nothing is held: every chunk is written as it comes, byte for byte. Only `MAX_SKIP_LENGTH` bytes of
 *   the latest chunk are kept, to find a `skip` string split across chunks.
 * - A page that contains one of `skip` (it already loads the client: Vite's `index.html` through
 *   `transformIndexHtml`, the component harness; or it is the library's single render) gets nothing.
 * - A page that ends inside an unclosed raw-text element (`<script>`, `<style>`, `<textarea>`...) or
 *   comment, which is already a broken page, gets the tag as text of that element: no overlay there.
 * - Content-Security-Policy (./csp.ts): when the response enforces a policy that needs a nonce, the
 *   tag gets that response's own nonce; when no single nonce or source lets the tag run, no tag is
 *   added and `onBlocked` is told why. The header itself is never changed.
 * - Only `GET` requests for a document or a frame (no `Sec-Fetch-Dest`, or `document`, `iframe`...),
 *   and only `text/html` with no content coding. React Router's `.data` (`text/x-script`), JSON, JS,
 *   fetches and compressed bodies pass untouched. `Content-Length` is dropped from a page that gets
 *   the tag (it becomes chunked).
 */
import type { IncomingMessage, OutgoingHttpHeader, OutgoingHttpHeaders, ServerResponse } from "node:http";
import { clientCsp, type ClientCsp } from "./csp.js";

/** The longest `skip` string looked for across a chunk boundary. */
export const MAX_SKIP_LENGTH = 128;

const FRAME_DESTS = new Set(["document", "iframe", "frame", "embed", "object"]);

function headerValue(value: OutgoingHttpHeader | undefined): string {
  return String((Array.isArray(value) ? value[0] : value) ?? "");
}

/** The headers a `writeHead(status, [message], headers)` call passes, as an object or a flat array. */
function headersArg(args: unknown[]): OutgoingHttpHeaders | unknown[] | undefined {
  const last = args[args.length - 1];
  return typeof last === "object" && last !== null ? (last as OutgoingHttpHeaders | unknown[]) : undefined;
}

function readHeader(res: ServerResponse, given: OutgoingHttpHeaders | unknown[] | undefined, lower: string): string {
  if (Array.isArray(given)) {
    for (let i = 0; i + 1 < given.length; i += 2) if (String(given[i]).toLowerCase() === lower) return String(given[i + 1]);
  } else if (given) {
    for (const [name, value] of Object.entries(given)) if (name.toLowerCase() === lower) return headerValue(value);
  }
  return headerValue(res.getHeader(lower));
}

/** Every value of a header, from a `writeHead` argument and from `res`. */
function readAll(res: ServerResponse, given: OutgoingHttpHeaders | unknown[] | undefined, lower: string): string[] {
  const out: string[] = [];
  const add = (v: unknown) => {
    if (Array.isArray(v)) v.forEach(add);
    else if (v !== undefined && v !== null) out.push(String(v));
  };
  if (Array.isArray(given)) {
    for (let i = 0; i + 1 < given.length; i += 2) if (String(given[i]).toLowerCase() === lower) add(given[i + 1]);
  } else if (given) {
    for (const [name, value] of Object.entries(given)) if (name.toLowerCase() === lower) add(value);
  }
  add(res.getHeader(lower));
  return out;
}

function dropHeader(res: ServerResponse, given: OutgoingHttpHeaders | unknown[] | undefined, lower: string): void {
  if (Array.isArray(given)) {
    for (let i = given.length - 2; i >= 0; i -= 2) if (String(given[i]).toLowerCase() === lower) given.splice(i, 2);
  } else if (given) {
    for (const name of Object.keys(given)) if (name.toLowerCase() === lower) delete given[name];
  }
  if (!res.headersSent) res.removeHeader(lower);
}

function toBuffer(chunk: unknown, encoding: unknown): Buffer {
  if (Buffer.isBuffer(chunk)) return chunk;
  if (chunk instanceof Uint8Array) return Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
  return Buffer.from(String(chunk), typeof encoding === "string" ? (encoding as BufferEncoding) : "utf8");
}

/** `html` as `injectClientIntoHtml` sends it: `tag` after the last byte, unless it contains one of `skip`. */
export function injectIntoDocument(html: string, tag: string, skip: readonly string[] = []): string {
  return html.length === 0 || skip.some((s) => html.includes(s)) ? html : html + tag;
}

/**
 * Wrap `res` so that, if it carries an HTML page, `tag` follows its last byte. `skip` lists strings
 * (each at most `MAX_SKIP_LENGTH` long) whose presence in the page means "leave it alone". Does
 * nothing for other requests.
 */
export function injectClientIntoHtml(
  req: IncomingMessage,
  res: ServerResponse,
  tag: string,
  skip: readonly string[],
  onBlocked?: (blocked: Extract<ClientCsp, { allowed: false }>) => void,
): void {
  if (req.method !== "GET") return;
  const dest = headerValue(req.headers["sec-fetch-dest"]);
  if (dest !== "" && !FRAME_DESTS.has(dest)) return;

  const write = res.write.bind(res) as (...args: unknown[]) => boolean;
  const end = res.end.bind(res) as (...args: unknown[]) => ServerResponse;
  const writeHead = res.writeHead.bind(res) as (...args: unknown[]) => ServerResponse;
  /** null until the headers say whether this is a page to change. */
  let html: boolean | null = null;
  let sent = 0;
  let skipped = false;
  /** The last bytes seen (latin1), to find a `skip` string split across chunks. */
  let tail = "";

  const decideHtml = (given?: OutgoingHttpHeaders | unknown[]): boolean => {
    if (html !== null) return html;
    const type = readHeader(res, given, "content-type");
    const coding = readHeader(res, given, "content-encoding");
    html = /^text\/html\s*(;|$)/i.test(type.trim()) && (coding === "" || coding.toLowerCase() === "identity") && !res.headersSent;
    if (!html) return html;
    const src = /\ssrc="([^"]*)"/.exec(tag)?.[1] ?? "/";
    const host = headerValue(req.headers.host) || "localhost";
    const csp = clientCsp(readAll(res, given, "content-security-policy"), src.split("?")[0]!, host, (req.socket as { encrypted?: boolean } | undefined)?.encrypted ? "https" : "http");
    if (!csp.allowed) {
      // A tag the browser would block: none, and say why.
      onBlocked?.(csp);
      skipped = true;
      return (html = false);
    }
    if (csp.nonce) tag = tag.replace(/^<script\b/, `<script nonce="${csp.nonce}"`);
    // The page gets longer: let it go out chunked.
    dropHeader(res, given, "content-length");
    return html;
  };

  const see = (bytes: Buffer): void => {
    if (skipped || bytes.length === 0) return;
    sent += bytes.length;
    const window = tail + bytes.toString("latin1");
    if (skip.some((s) => window.includes(s))) skipped = true;
    tail = window.slice(-MAX_SKIP_LENGTH);
  };

  res.writeHead = function (this: ServerResponse, ...args: unknown[]) {
    decideHtml(headersArg(args.slice(1)));
    return writeHead(...args);
  } as ServerResponse["writeHead"];

  res.write = function (this: ServerResponse, chunk: unknown, encoding?: unknown, cb?: unknown) {
    if (chunk !== undefined && chunk !== null && typeof chunk !== "function" && decideHtml()) {
      const bytes = toBuffer(chunk, encoding);
      see(bytes);
      return write(bytes, typeof encoding === "function" ? encoding : cb);
    }
    return write(chunk, encoding, cb);
  } as ServerResponse["write"];

  res.end = function (this: ServerResponse, chunk?: unknown, encoding?: unknown, cb?: unknown) {
    if (typeof chunk === "function") {
      cb = chunk;
      chunk = undefined;
      encoding = undefined;
    }
    const callback = typeof encoding === "function" ? encoding : cb;
    if (!decideHtml()) return end(chunk, encoding, cb);
    const bytes = chunk === undefined || chunk === null ? Buffer.alloc(0) : toBuffer(chunk, encoding);
    see(bytes);
    // An empty body stays empty; a page with the client already gets nothing.
    if (sent === 0 || skipped) return bytes.length ? end(bytes, callback) : end(callback);
    return end(Buffer.concat([bytes, Buffer.from(tag, "latin1")]), callback);
  } as ServerResponse["end"];
}
