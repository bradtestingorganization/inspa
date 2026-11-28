/**
 * The webpack runtime, as the local proxy serves it (#1614).
 *
 * Without a build plugin, a selection needs to know which version of a module made an element (so a
 * location is only given while it is true of the file as it is now, and the edit token binds it to
 * that text). On webpack that is told by the module execution interceptors of the runtime
 * (`__webpack_require__.i`, development builds with hot updates), and the early script's capture
 * (packages/vite-plugin/src/overlay/runtime-source/react19/capture.ts) needs `__webpack_require__`
 * to add one. Next hands it over through its chunk array (`webpackChunk_N_E`); any other webpack app
 * (a hand-written config, Create React App) has no such door. Nothing in the page is patched to find
 * it: the proxy, which serves the runtime anyway, adds a few statements to its text.
 *
 * ## What is added, and where
 * The places are found in the script's syntax tree (`webpackRuntimeEdits` in @inspa/core), never by a
 * text match alone: an app module can hold webpack's runtime text in a string, a template literal, a
 * comment or a regular expression (QA on PR #1653), and the module table comes before the runtime.
 *   1. After `__webpack_require__.m = …; .c = …; .i = [];` at the top level of the bootstrap function,
 *      on the same line: a `var` of the runtime's own closure gets what the capture's hook
 *      (`__INSPA_R19__[Symbol.for("inspa.webpack")]`) answers for `__webpack_require__` and
 *      `document.currentScript.src`. No hook (no early script, another page): null, nothing else happens.
 *   2. At the start of the hot-update callback and after `var [chunkIds, moreModules, runtime] = data;`
 *      of the chunk callback: the modules that came in are handed to that variable, while the script
 *      that brought them is `document.currentScript` (so CRA's modules, whose code carries no map, are
 *      known by their script: ./source-text.ts reads their text).
 * Every statement goes on a line that is already there, so no line of the bundle moves (its own source
 * map stays right), and each is in a `try`.
 *
 * ## Cost, and when nothing is added
 * A script whose start is webpack's bootstrap (`// webpackBootstrap`, a cheap test) and that contains
 * the `.i = []` text is held until its end and parsed once per distinct text (`VERDICTS`, by its hash);
 * the next load of the same text is edited from the remembered places without parsing (3 to 7 ms for
 * the hash). Parsing takes about 50 ms for the eval bundle of webpack-babel-react18 (4 MB, mostly
 * strings) and 100 to 370 ms for Create React App's (1.7 MB of code, measured on this machine under
 * load), so it runs in a thread of its own (./runtime-parser-worker.ts, started and warmed up with the
 * proxy: the proxy keeps answering everything else) and only this script waits for it, the first time
 * its text is seen, at most `PARSE_BUDGET_MS`: past that, this load gets the script as the dev server
 * sent it, with `Cache-Control: no-store` (and no validators) so that the browser asks again: the next
 * load is edited from the places the thread found meanwhile. Any other script streams through untouched. The script is served exactly as the dev server sent it when:
 *   - it does not parse, or the bootstrap shape is not there (a production build has no `.i`);
 *   - it is Next's (`/_next/`, decided by the caller: Next's runtime is reached by its chunk array);
 *   - the page loads scripts with Subresource Integrity (decided by the caller: an edited script would
 *     not match its hash, and the browser would refuse it);
 *   - it is bigger than `MAX_RUNTIME_BYTES`.
 * Lazy chunks and hot updates are never edited (they do not start with the bootstrap), so a hash a
 * runtime sets on them (webpack-subresource-integrity) still matches.
 */
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { Transform } from "node:stream";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import { webpackRuntimeEdits, type WebpackRuntimeEdit } from "@inspa/core";

/** How much of a script's start tells a webpack runtime from anything else (eval devtools put a banner comment first). */
export const HEAD_BYTES = 4096;
/** The largest runtime script that is held and parsed; a bigger one is served as it is. */
export const MAX_RUNTIME_BYTES = 32 * 1024 * 1024;
/** How many distinct runtime texts keep their parsed places. */
const VERDICTS = 32;
/**
 * How long a runtime script waits for its first parse before it is served as it is (that load only). Only
 * the runtime script is held, and only the first time its text is seen.
 */
export const PARSE_BUDGET_MS = 1000;

const SLOT = "__inspaWebpack__";
const BOOTSTRAP = /^(?:\s|\/\*[\s\S]*?\*\/|\/\/[^\n]*\n)*\(\s*(?:\(\)\s*=>|function\s*\(\)\s*)\s*\{\s*\/\/ webpackBootstrap\b/;

/** Whether the start of a script is a webpack bundle with its runtime: the only scripts worth holding. */
export function looksLikeWebpackRuntime(head: string): boolean {
  return BOOTSTRAP.test(head);
}

const HOOK =
  ` var ${SLOT} = (function () { try {` +
  ` var r = typeof self !== "undefined" ? self.__INSPA_R19__ : undefined, h = r && r[Symbol.for("inspa.webpack")],` +
  ` s = typeof document !== "undefined" && document.currentScript && document.currentScript.src;` +
  ` return typeof h === "function" ? h(__webpack_require__, s || "") : null; } catch (e) { return null; } })();`;
const NOTE = ` try { ${SLOT} && ${SLOT}.scripts(moreModules); } catch (e) {}`;

/** Places by the hash of the text they were found in; null for a text that is not to be edited. */
const verdicts = new Map<string, WebpackRuntimeEdit[] | null>();

const hashOf = (text: string): string => createHash("sha1").update(text).digest("hex");

function remember(key: string, edits: WebpackRuntimeEdit[] | null): void {
  verdicts.delete(key);
  verdicts.set(key, edits);
  while (verdicts.size > VERDICTS) verdicts.delete(verdicts.keys().next().value!);
}

/** Cheap first: no `.i = []` text means no hot updates, nothing to parse. */
const parseNow = (text: string): WebpackRuntimeEdit[] | null => (text.includes("__webpack_require__.i = [];") ? webpackRuntimeEdits(text) : null);

function placesFor(text: string): WebpackRuntimeEdit[] | null {
  const key = hashOf(text);
  const known = verdicts.get(key);
  const edits = known !== undefined ? known : parseNow(text);
  remember(key, edits);
  return edits;
}

// ── the parser's thread ──

let worker: Worker | null | undefined;
let nextId = 0;
const waiting = new Map<number, (edits: WebpackRuntimeEdit[] | null) => void>();

/** The parser's thread, started once; null where it cannot run (the sources run by the tests): parse inline. */
function parserThread(): Worker | null {
  if (worker !== undefined) return worker;
  try {
    const file = new URL("./runtime-parser-worker.js", import.meta.url);
    if (!existsSync(fileURLToPath(file))) return (worker = null);
    const thread = new Worker(file);
    thread.unref();
    thread.on("message", (answer: { id: number; edits: WebpackRuntimeEdit[] | null }) => {
      const done = waiting.get(answer.id);
      waiting.delete(answer.id);
      done?.(answer.edits);
    });
    const fail = () => {
      worker = null;
      for (const done of waiting.values()) done(null);
      waiting.clear();
    };
    thread.on("error", fail);
    thread.on("exit", fail);
    worker = thread;
  } catch {
    worker = null;
  }
  return worker;
}

/**
 * The places for `text`, as soon as they are known: from the cache, from the parser's thread within
 * `budgetMs`, or "later" (the thread's answer is remembered for the next load of the same text).
 */
async function placesWithin(text: string, budgetMs: number): Promise<WebpackRuntimeEdit[] | null | "later"> {
  const key = hashOf(text);
  const known = verdicts.get(key);
  if (known !== undefined) {
    remember(key, known);
    return known;
  }
  if (!text.includes("__webpack_require__.i = [];")) {
    remember(key, null);
    return null;
  }
  const thread = parserThread();
  if (!thread) {
    const edits = parseNow(text);
    remember(key, edits);
    return edits;
  }
  const id = ++nextId;
  const answer = new Promise<WebpackRuntimeEdit[] | null>((resolve) => waiting.set(id, resolve));
  void answer.then((edits) => remember(key, edits));
  thread.postMessage({ id, text });
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<"later">((resolve) => (timer = setTimeout(() => resolve("later"), budgetMs)));
  const first = await Promise.race([answer, late]);
  clearTimeout(timer);
  return first;
}

function applyEdits(text: string, edits: WebpackRuntimeEdit[]): string {
  let out = "";
  let from = 0;
  for (const edit of edits) {
    out += text.slice(from, edit.at) + (edit.kind === "hook" ? HOOK : NOTE);
    from = edit.at;
  }
  return out + text.slice(from);
}

/**
 * The runtime with Inspa's statements added, or null when `text` is not a webpack 5 development
 * runtime by its syntax tree (then it is served unchanged).
 */
export function transformWebpackRuntime(text: string): string | null {
  if (text.length > MAX_RUNTIME_BYTES || !looksLikeWebpackRuntime(text.slice(0, HEAD_BYTES))) return null;
  const edits = placesFor(text);
  return edits && edits.length > 0 ? applyEdits(text, edits) : null;
}

/** Start the parser's thread and have it parse a runtime of some size, so a page's first runtime finds it warm. */
export function warmUpRuntimeParser(): void {
  try {
    const module = '"./src/m.js": ((module, exports, require) => { const a = { b: [1, "two", `three ${4}`], c: (x) => x * 2 }; module.exports = a; }),\n';
    const text = `(() => { // webpackBootstrap\nvar __webpack_modules__ = ({\n${module.repeat(3000)}});\nvar __webpack_module_cache__ = {};\nfunction __webpack_require__(id) {}\n__webpack_require__.m = __webpack_modules__;\n__webpack_require__.c = __webpack_module_cache__;\n__webpack_require__.i = [];\n})();\n`;
    void placesWithin(text, 0);
  } catch {
    // nothing to warm
  }
}

/**
 * A stream that edits a webpack runtime script as `transformWebpackRuntime` says, and passes any other
 * script through as it comes (decided on its first `HEAD_BYTES`). A runtime is held until its end: its
 * places are only certain once the whole script is parsed.
 */
export function createWebpackRuntimeTransform(options: { onUnfinished?: () => void } = {}): Transform {
  const held: Buffer[] = [];
  let size = 0;
  let mode: "deciding" | "runtime" | "pass" = "deciding";
  const release = (stream: Transform) => {
    for (const chunk of held.splice(0)) stream.push(chunk);
  };
  return new Transform({
    transform(chunk: Buffer, _encoding, done) {
      if (mode === "pass") return done(null, chunk);
      held.push(chunk);
      size += chunk.length;
      if (mode === "deciding" && size >= HEAD_BYTES) mode = looksLikeWebpackRuntime(Buffer.concat(held).subarray(0, HEAD_BYTES).toString("utf8")) ? "runtime" : "pass";
      if (mode === "pass" || size > MAX_RUNTIME_BYTES) {
        mode = "pass";
        release(this);
      }
      done();
    },
    flush(done) {
      if (mode === "pass" || held.length === 0) return done();
      const original = Buffer.concat(held);
      held.length = 0;
      const text = original.toString("utf8");
      if (original.length > MAX_RUNTIME_BYTES || !looksLikeWebpackRuntime(text.slice(0, HEAD_BYTES))) return done(null, original);
      placesWithin(text, PARSE_BUDGET_MS).then(
        (edits) => {
          // Served as it is only because the parse is not done yet: the browser must ask again next time.
          if (edits === "later") options.onUnfinished?.();
          done(null, edits && edits !== "later" && edits.length > 0 ? Buffer.from(applyEdits(text, edits), "utf8") : original);
        },
        // any doubt: as the dev server sent it
        () => done(null, original),
      );
    },
  });
}

/** A `<script>` or `<link>` start tag with an `integrity` attribute (Subresource Integrity). */
const INTEGRITY = /<(?:script|link)\b[^>]*?\sintegrity\s*=/i;

/**
 * A stream for an HTML page the proxy serves that calls `onIntegrity` once, before passing on the part of
 * the page where a `<script>` or `<link>` tag carries `integrity`: the browser has not seen that tag yet
 * when runtime editing is turned off, so the script it then asks for is served exactly as the dev server
 * sent it, and its hash still matches. The page itself passes through unchanged.
 */
export function createIntegrityWatch(onIntegrity: () => void): Transform {
  let tail = "";
  let seen = false;
  return new Transform({
    transform(chunk: Buffer, _encoding, done) {
      if (!seen) {
        const text = tail + chunk.toString("latin1");
        if (INTEGRITY.test(text)) {
          seen = true;
          onIntegrity();
        } else {
          // A tag cut between two chunks: keep the end of this one, from its last `<`.
          const lt = text.lastIndexOf("<");
          tail = lt >= 0 && text.length - lt < 8192 ? text.slice(lt) : "";
        }
      }
      done(null, chunk);
    },
  });
}
