/**
 * Whether a module version's `jsxDEV` source arguments may be used, and whether its own code proves
 * them exact (#1704), once per module version.
 *
 * In JavaScriptCore a JSX call in tail position has no stack frame (./stack.ts), so the reader can
 * only place it by its `jsxDEV` source argument (`{ fileName, lineNumber, columnNumber }`), and only
 * where that argument is known to be right: some toolchains number it wrongly (the ADR: Vite 7 with
 * plugin-react 4.7 puts every line 19 too high, Vite 6 shifts the columns of keyed elements in a
 * `.map()`), and a module can hand an element any argument it likes.
 *
 * What the module's code does with React's JSX runtime is read by parsing it, on the Inspa side
 * (`GET /__inspa/jsx-uses`, packages/cli/src/proxy/react19/runtime-uses.ts): every binding of the
 * runtime, followed by data flow, and every use of each. The answer is either "unproven" (a use that
 * cannot be checked: an argument held in a variable, a maker passed on, `.call`, a parse error ...)
 * or the list of the module's element-maker calls, each with its callee's place in the code and the
 * literal source argument it writes out (or none).
 *
 * Here each call's callee is looked up in the module's source map (that is where a stack frame of the
 * call maps to: the `<` of its tag). An element's argument is then used (`vouches`) only when every use
 * of the runtime writes its argument out (otherwise an element could carry another element's place:
 * QA on PR #1773, #1775), and every call that writes this argument is mapped to exactly the place it
 * names. That is what places a UI kit's one-element components that repeat a `<div>`, which no frame
 * proves. Vite 7 disagrees at every call (each line 19 too high), Vite 6 at its keyed rows: those
 * arguments are never used; the other calls of a Vite 6 module still vouch for their own.
 * No answer (the request failed: no proxy, as on a page of the build plugin) is "unproven".
 */
import { hashSource } from "../hash.js";
import type { DecodedSourceMap } from "./sourcemap.js";
import { originalPosition } from "./sourcemap.js";

/** One element-maker call, as packages/cli/src/proxy/react19/runtime-uses.ts reports it. */
export interface RuntimeCall {
  line: number;
  column: number;
  argument: { line: number; column: number } | null;
}
export type RuntimeUses = { ok: true; calls: RuntimeCall[] } | { ok: false; reason: string };

export interface ArgumentCheck {
  /** Calls whose literal names the place their callee is mapped to. */
  agree: number;
  /** Calls whose literal names another place, or that write none out. */
  disagree: number;
  /** Of those, the calls with no literal argument. Any, and no argument of the module is used. */
  unverifiable: number;
  /** Per literal (`line:column`): how many calls that write it agree with the map, and how many do not. */
  sites: Map<string, { agree: number; disagree: number }>;
}

/** The check of a module version's calls against its map, or null when the module is unproven as a whole. */
export function checkUses(uses: RuntimeUses | null, map: DecodedSourceMap): ArgumentCheck | null {
  if (!uses || uses.ok !== true || !Array.isArray(uses.calls)) return null;
  const check: ArgumentCheck = { agree: 0, disagree: 0, unverifiable: 0, sites: new Map() };
  for (const call of uses.calls) {
    const at = Number.isInteger(call?.line) && Number.isInteger(call?.column) ? originalPosition(map, call.line, call.column) : null;
    const argument = call?.argument;
    if (!argument || !Number.isInteger(argument.line) || !Number.isInteger(argument.column)) {
      check.unverifiable++;
      check.disagree++;
      continue;
    }
    const key = `${argument.line}:${argument.column}`;
    let site = check.sites.get(key);
    if (!site) check.sites.set(key, (site = { agree: 0, disagree: 0 }));
    if (at && at.line === argument.line && at.column === argument.column) {
      check.agree++;
      site.agree++;
    } else {
      check.disagree++;
      site.disagree++;
    }
  }
  return check;
}

/**
 * True when the module version's code vouches for an element's source argument `line`:`column`:
 * every use of the runtime writes its argument out, and every call that writes this one is mapped
 * to exactly that place (at least one). A call elsewhere that writes the same numbers (an argument
 * naming another element's place) makes them worthless, for every element that carries them.
 */
export function vouches(check: ArgumentCheck | null, line: number, column: number): boolean {
  if (!check || check.unverifiable > 0) return false;
  const site = check.sites.get(`${line}:${column}`);
  return !!site && site.agree > 0 && site.disagree === 0;
}

/** Where the proxy answers, and the header it requires (packages/cli/src/proxy/index.ts `JSX_USES_PATH`, `JSX_USES_HEADER`). */
export const JSX_USES_PATH = "/__inspa/jsx-uses";
export const JSX_USES_HEADER = "x-inspa-jsx-uses";

/** Asks for the uses of the JSX runtime in the module version `code` (loaded from `url`); null when there is no answer. */
export type UsesLoader = (code: string, url: string) => Promise<RuntimeUses | null>;

/**
 * The page's own proxy, through `fetch`: it reads the module from the dev server itself (the page sends
 * only the module's URL) and answers with the content hash of what it read. An answer about any other
 * text than the one this page has (the file changed in between) is no answer.
 */
export function proxyUses(): UsesLoader {
  // One question at a time: the proxy parses one module at a time and turns away a long queue.
  let last: Promise<unknown> = Promise.resolve();
  const askOnce = async (code: string, url: string): Promise<RuntimeUses | null> => {
    try {
      if (typeof fetch !== "function" || typeof location !== "object") return null;
      const module = new URL(url, location.href);
      if (module.origin !== location.origin) return null;
      const ask = new URL(`${JSX_USES_PATH}?url=${encodeURIComponent(module.pathname + module.search)}`, location.origin).href;
      const response = await fetch(ask, { headers: { [JSX_USES_HEADER]: "1" } });
      if (!response.ok) return null;
      const body = (await response.json()) as RuntimeUses & { hash?: unknown };
      return body.hash === hashSource(code) ? body : null;
    } catch {
      return null;
    }
  };
  return (code, url) => {
    const answer = last.then(() => askOnce(code, url));
    last = answer.catch(() => undefined);
    return answer;
  };
}
