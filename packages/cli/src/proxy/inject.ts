/**
 * Streaming HTML injector for the local proxy (#1423). See ./index.ts for the proxy itself.
 *
 * `createHtmlInjector()` is a Transform over the (already decompressed) bytes of one HTML response.
 * It puts `SCRIPT_TAG` right after the opening `<head ...>` tag, i.e. as the first child of `<head>`,
 * and then passes every later chunk through untouched. It never holds the whole page: bytes are held
 * only until the `<head>` tag is complete, which for a streamed page (Next App Router) is the first chunk.
 *
 * - No `<head>` before `<body`, before `MAX_HOLD_BYTES`, or before the end of the body: the tag goes
 *   after `<html ...>`, else after `<!doctype ...>`, else at the very start (the HTML parser moves a
 *   script found there into the head it creates).
 * - A page that already loads the Vite plugin's client (`/@inspa/client`) or this proxy's client
 *   is left as it is. Only the bytes held when `<head>` is found are searched, so the injected
 *   client module checks again in the browser (see `clientSource` in ./index.ts).
 * - An empty body stays empty.
 *
 * Matching is done on a latin1 view of the bytes, so offsets are byte offsets and multi-byte
 * characters split across chunks are never decoded or re-encoded.
 */
import { Transform } from "node:stream";

/** URL of the client module the proxy serves (sets `window.__INSPA__`, installs the overlay). */
export const CLIENT_PATH = "/__inspa/client.js";

/** The tag injected as the first child of `<head>`. */
export const SCRIPT_TAG = `<script type="module" src="${CLIENT_PATH}"></script>`;

/** URL of the Vite plugin's own client module: a page that loads it already has the overlay. */
export const VITE_CLIENT_URL = "/@inspa/client";

/** Most bytes held while looking for `<head>` before falling back. */
export const MAX_HOLD_BYTES = 64 * 1024;

const HEAD_OPEN = /<head(?:\s[^>]*)?>/i;
const HTML_OPEN = /<html(?:\s[^>]*)?>/i;
const DOCTYPE = /^\s*<!doctype[^>]*>/i;
const BODY_OPEN = /<body[\s>]/i;

/**
 * Where to put the tag in `text` (a latin1 view of the bytes held so far): a byte offset, `"skip"`
 * when the page already loads an Inspa client, or `null` to wait for more bytes. With `final`
 * (no more bytes will come, or enough were held) it always decides.
 */
export function injectionOffset(text: string, final: boolean): number | "skip" | null {
  const head = HEAD_OPEN.exec(text);
  if (!head && !final && !BODY_OPEN.test(text)) return null;
  if (text.includes(VITE_CLIENT_URL) || text.includes(CLIENT_PATH)) return "skip";
  if (head) return head.index + head[0].length;
  const html = HTML_OPEN.exec(text);
  if (html) return html.index + html[0].length;
  const doctype = DOCTYPE.exec(text);
  return doctype ? doctype[0].length : 0;
}

/**
 * A Transform that injects `tag` (default `SCRIPT_TAG`) into one HTML document as it streams through.
 * The proxy passes the early script's tag and `SCRIPT_TAG` together (./react19/early.ts, #1422).
 */
export function createHtmlInjector(tag: string = SCRIPT_TAG): Transform {
  let held: Buffer[] = [];
  let heldBytes = 0;
  let done = false;

  const decide = (stream: Transform, final: boolean): void => {
    if (heldBytes === 0) return;
    const bytes = held.length === 1 ? held[0]! : Buffer.concat(held, heldBytes);
    const at = injectionOffset(bytes.toString("latin1"), final || heldBytes >= MAX_HOLD_BYTES);
    if (at === null) {
      held = [bytes];
      return;
    }
    done = true;
    held = [];
    heldBytes = 0;
    if (at === "skip") {
      stream.push(bytes);
      return;
    }
    // One push, so the tag reaches the browser in the same chunk as the bytes around it.
    stream.push(Buffer.concat([bytes.subarray(0, at), Buffer.from(tag, "latin1"), bytes.subarray(at)]));
  };

  return new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      if (done) {
        callback(null, chunk);
        return;
      }
      held.push(chunk);
      heldBytes += chunk.length;
      decide(this, false);
      callback();
    },
    flush(callback) {
      if (!done) decide(this, true);
      callback();
    },
  });
}
