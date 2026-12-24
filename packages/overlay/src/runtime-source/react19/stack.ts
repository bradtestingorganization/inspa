/**
 * The frame of the code that wrote a JSX element, from the element's `_debugStack.stack` (#1422).
 *
 * React 19.1+ makes an `Error` inside `jsxDEV` (or `jsx` / `jsxs` / `createElement`), so the stack
 * starts with React's own frame, then the capture wrapper's (./capture.ts) when it is installed,
 * then the frame that called it: the generated code of the JSX. Those leading frames are skipped
 * by what they are, never by counting lines, and a stack that does not start with one of them is
 * not understood: null, never a guess.
 *
 * ## JavaScriptCore (Safari, and the desktop app's window) (#1688)
 * React assigns its element makers as `exports.jsxDEV = function (...) {}`. V8 prints that frame as
 * `exports.jsxDEV` and Firefox as `...</exports.jsxDEV`; JavaScriptCore prints no name at all
 * (`@url:line:column`). An unnamed first frame is therefore React's only when the frame under it is
 * the capture wrapper's: the wrapper calls React's function and nothing else, and it never makes a
 * tail call, so its frame is always there. Without the wrapper an unnamed first frame is not understood.
 *
 * JavaScriptCore also makes proper tail calls in strict code, and a module is strict: a JSX call in
 * tail position (`return <div>...` at the end of a component, `(row) => <li>...` in a `.map()`) leaves
 * NO frame of the function that wrote it. The frame after the wrapper is then React's, a native
 * one, or the caller's, which would be a wrong place. So a frame read from such a stack is marked
 * `unproven`, and the reader (./reader.ts) uses it only after proving it is the call site.
 *
 * Whether React's frame has a name does not decide that (#1713): a JavaScriptCore build that prints
 * `jsxDEV@url` still drops the tail call's frame, and with a name its stack looks exactly like
 * Firefox's. So EVERY frame read from a stack in the `name@url` notation (Firefox's and
 * JavaScriptCore's) is `unproven`, named or not. Firefox makes no tail calls: its frame after the
 * wrapper is the call site, and it passes the proof. Only V8's notation (`at name (url)`), whose
 * engine makes no tail calls either, gives a frame that is used as it is.
 */

/** A position in generated code. `line` and `column` are 1-based, as the engine prints them. */
export interface StackFrame {
  url: string;
  line: number;
  column: number;
  /**
   * True when the stack is in the `name@url` notation (JavaScriptCore's and Firefox's), whether or
   * not React's own frame has a name (#1713). An engine of that notation may have dropped the call
   * site's frame (a tail call), so this is only "the frame after the wrapper": the reader has to prove
   * it is where the JSX is written before using it.
   */
  unproven?: true;
}

/**
 * - a frame: where the JSX call is, in the module the browser runs;
 * - `"placeholder"`: React's one shared stack for elements past its cap (`UnknownOwner`);
 * - `"server"`: an element that came from a Server Component (`fakeJSXCallSite`);
 * - null: a stack of a shape this does not know.
 */
export type JsxFrame = StackFrame | "placeholder" | "server" | null;

interface ParsedLine extends StackFrame {
  /** The function name as printed, without ` [as x]`; "" for an anonymous frame. */
  fn: string;
  /** True for V8's notation (`at name (url:line:column)`, `at url:line:column`). */
  v8: boolean;
}

/** The name of the capture wrapper (`function __inspaJsxDEV` in ./capture.ts). */
const WRAPPER = "__inspaJsxDEV";
/** The functions of React that make an element, and the wrapper. */
const ELEMENT_MAKERS = new Set(["jsxDEV", "jsx", "jsxs", "createElement", WRAPPER]);

const POSITION = /^(.*):(\d+):(\d+)$/;

/**
 * One line of a stack:
 * - V8: `    at name (url:line:column)` or `    at url:line:column`; the URL may hold parentheses
 *   (`webpack-internal:///(app-pages-browser)/./src/A.jsx`) and a `?t=` query;
 * - Firefox and Safari: `name@url:line:column`, `@url:line:column` or `url:line:column`.
 */
function parseLine(text: string): ParsedLine | null {
  let rest = text.trim();
  let fn = "";
  const v8 = rest.startsWith("at ");
  if (v8) {
    rest = rest.slice(3);
    const open = rest.indexOf(" (");
    if (open >= 0 && rest.endsWith(")")) {
      fn = rest.slice(0, open);
      rest = rest.slice(open + 2, -1);
    }
  } else {
    const at = rest.indexOf("@");
    // An `@` after the scheme belongs to the URL (`/node_modules/@scope/`, `/@fs/`), not to a name.
    if (at >= 0 && !/^[a-z][a-z0-9+.-]*:\/\//i.test(rest.slice(0, at + 1))) {
      fn = rest.slice(0, at);
      rest = rest.slice(at + 1);
    }
  }
  const m = POSITION.exec(rest);
  if (!m || !m[1]) return null;
  const line = Number(m[2]);
  const column = Number(m[3]);
  if (!(line >= 1) || !(column >= 1)) return null;
  return { fn: fn.replace(/ \[as [^\]]+\]$/, ""), url: m[1], line, column, v8 };
}

/** `exports.jsxDEV`, `Object.jsxDEV`, `async Foo.bar`, `Marked/<` → the last name in it. */
function lastName(fn: string): string {
  const name = fn.replace(/[/<]+$/, "");
  return name.slice(Math.max(name.lastIndexOf("."), name.lastIndexOf(" ")) + 1);
}

export function frameOfStack(stack: unknown): JsxFrame {
  if (typeof stack !== "string" || !stack) return null;
  // Only the first few lines are ever needed, and this runs for every element of every render:
  // the lines are cut one at a time instead of splitting the whole stack.
  const starts: number[] = [0];
  const lineAt = (n: number): string => {
    while (starts.length <= n + 1) {
      const from = starts[starts.length - 1]!;
      if (from < 0) return "";
      const end = stack.indexOf("\n", from);
      starts.push(end < 0 ? -1 : end + 1);
    }
    const from = starts[n]!;
    if (from < 0) return "";
    const next = starts[n + 1]!;
    return next < 0 ? stack.slice(from) : stack.slice(from, next - 1);
  };
  const lines = { at: lineAt };
  // V8 prints the error's name and message first; Firefox and Safari start with a frame.
  let i = parseLine(lines.at(0)) ? 0 : 1;
  const first = parseLine(lines.at(i));
  if (!first) return null;
  const name = lastName(first.fn);
  if (name === "UnknownOwner") return "placeholder";
  if (name === "fakeJSXCallSite") return "server";
  // JavaScriptCore: React's frame has no name. It is React's only when the wrapper's frame is right under it.
  const unnamed = first.fn === "" && lastName(parseLine(lines.at(i + 1))?.fn ?? "") === WRAPPER;
  if (!unnamed && !ELEMENT_MAKERS.has(name)) return null;
  // Skip React's frame(s) and the wrapper's. A later frame counts as React's only when it is in
  // the same script as the first one: a function of the app that happens to be called `jsx` is not skipped.
  let frame: ParsedLine | null = first;
  while (frame && (frame === first || lastName(frame.fn) === WRAPPER || (frame.url === first.url && ELEMENT_MAKERS.has(lastName(frame.fn))))) {
    frame = parseLine(lines.at(++i));
  }
  if (!frame) return null;
  // #1713: a named React frame in the `@` notation may be JavaScriptCore's too, with the same tail calls.
  return unnamed || !first.v8
    ? { url: frame.url, line: frame.line, column: frame.column, unproven: true }
    : { url: frame.url, line: frame.line, column: frame.column };
}

/**
 * #1372: React Flight's server stack names the server module by URL: `about://React/Server/<url>?<n>`
 * (React 19.1+; `rsc://React/Server/` before it). The prefix (with its environment name) and the
 * counter React adds to every replayed frame are dropped: what is left is the server's own URL for
 * the module, e.g. `webpack-internal:///(rsc)/./app/page.tsx` on Next's webpack.
 */
const SERVER_URL = /^(?:about|rsc):\/\/React\/[^/]+\/(.+?)(?:\?\d+)?$/;

/**
 * The frame of the Server Component code that wrote a JSX element (#1372): an element whose stack is
 * React's `fakeJSXCallSite` (see `frameOfStack`) has, right under it, the frame React replayed from
 * the server, whose position is in the server's generated code of that module. Null for any other
 * stack, or a server frame of a shape this does not know. Only V8's notation (Node's, the engine the
 * server ran): a server frame in another notation is not read.
 *
 * An element that was waiting for its Client Component's code keeps the stack as it was sent instead of
 * a replayed one: `[[name, url, line, column, …], …]`.
 */
export function serverFrameOfStack(stack: unknown): StackFrame | null {
  if (Array.isArray(stack)) {
    const [, url, line, column] = Array.isArray(stack[0]) ? (stack[0] as unknown[]) : [];
    return typeof url === "string" && url && typeof line === "number" && typeof column === "number" ? { url, line, column } : null;
  }
  if (typeof stack !== "string" || !stack) return null;
  const lines = stack.split("\n", 4);
  const i = parseLine(lines[0] ?? "") ? 0 : 1;
  const first = parseLine(lines[i] ?? "");
  if (!first || !first.v8 || lastName(first.fn) !== "fakeJSXCallSite") return null;
  const frame = parseLine(lines[i + 1] ?? "");
  if (!frame || !frame.v8) return null;
  const m = SERVER_URL.exec(frame.url);
  if (!m || !m[1]) return null;
  return { url: m[1], line: frame.line, column: frame.column };
}
