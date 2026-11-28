/**
 * The text a webpack or Turbopack module version was compiled from (#1530, #1614).
 *
 * On Next the JSX transform's source argument (`{ fileName, lineNumber, columnNumber }`) is the
 * element's place, exact on every toolchain measured (the runtime-source-react19 decision record), so no
 * source map is needed for the numbers. What is needed is to know which text of the file the numbers
 * are about: a location is only given while it is true of the file as it is now, and the selection
 * token binds it to that text (its `rev`) and to what is written there (its `mark`). The capture
 * (./react19/capture.ts) tells, for each `jsxDEV` call, the module version that made it; this file
 * finds that version's text, which its source map carries (`sourcesContent`):
 *   - webpack (`factory`): Next's development build evaluates each module from a string that ends with
 *     its map as a `data:` URL, so the factory's own text has it; nothing is fetched;
 *   - Turbopack, a module of a hot update (`map`): the update brought the module's map as text;
 *   - Turbopack, a module of a chunk the page loaded (`chunk`): the chunk's map, a file next to it
 *     (fetched once per chunk by the reader);
 *   - webpack with a devtool that does not `eval` (Create React App's `cheap-module-source-map`, #1614):
 *     the factory has no map of its own, and `chunk` is the script it came in (the bundle, a chunk or a
 *     hot update). That script's map carries the text of every module in it, megabytes the page does not
 *     read itself: the proxy is asked for the one file (`createServedTextLoader`, served by
 *     packages/cli/src/proxy/source-text.ts), and answers only while the script it serves still holds the
 *     module's code exactly as the page runs it.
 * A version whose text is not known gets no location.
 */
import { hashSource, sourceMark, type SourceMark } from "./hash.js";
import { relativeToRoot } from "./paths.js";
import type { CapturedModule } from "./react19/capture.js";
import { pageLoaded, textOfDataUrl } from "./react19/maps.js";
import { decodeSourceMap, type DecodedSourceMap } from "./react19/sourcemap.js";

/** A module version whose text is told by webpack or Turbopack (not a Vite module URL). */
export function isBundled(module: CapturedModule | undefined): boolean {
  return !!module && (module.factory !== undefined || module.map !== undefined || module.chunk !== undefined);
}

const fromFactory = new WeakMap<object, DecodedSourceMap | null>();
const fromUpdate = new WeakMap<object, DecodedSourceMap | null>();

/** The last inline map in a webpack module factory's text: `sourceMappingURL=data:application/json...` inside the evaluated string. */
function factoryMap(factory: unknown): DecodedSourceMap | null {
  if (typeof factory !== "function") return null;
  let map = fromFactory.get(factory);
  if (map !== undefined) return map;
  map = null;
  try {
    const text = Function.prototype.toString.call(factory);
    const marker = "sourceMappingURL=data:application/json";
    const at = text.lastIndexOf(marker);
    if (at >= 0) {
      // The URL ends where the string literal does; base64 and percent-encoding have no quote, backslash or space.
      const url = /^[^"'`\\\s]+/.exec(text.slice(at + "sourceMappingURL=".length))?.[0];
      const json = url ? textOfDataUrl(url) : null;
      // Only the text is read from it (`versionText`), never a position: no mappings.
      map = json === null ? null : decodeSourceMap(json, undefined, { mappings: false });
    }
  } catch {
    map = null;
  }
  fromFactory.set(factory, map);
  return map;
}

/**
 * Whether reading `module`'s own map can wait no longer: it is read already, or the page has loaded.
 * Before the page's `load` a webpack module's map (base64 in its code, decoded and hashed) is not read:
 * that work must not hold up the app's start (#1614); the readers say "pending" and read it after.
 */
export function carriedMapReady(module: CapturedModule): boolean {
  if (typeof module.factory !== "function" || fromFactory.has(module.factory)) return true;
  return typeof document === "undefined" || document.readyState === "complete";
}

/**
 * The map of a module version when the version itself carries it (webpack, a Turbopack hot update):
 * the decoded map, or null when it has none. Undefined when it has to be fetched: Turbopack's `chunk`.
 */
export function carriedMap(module: CapturedModule): DecodedSourceMap | null | undefined {
  if (module.factory !== undefined) return factoryMap(module.factory);
  if (module.map !== undefined) {
    let map = fromUpdate.get(module);
    if (map === undefined) {
      try {
        map = typeof module.map === "string" ? decodeSourceMap(module.map) : null;
      } catch {
        map = null;
      }
      fromUpdate.set(module, map);
    }
    return map;
  }
  return undefined;
}

/**
 * A map's `sources` entry as a file of the project: `webpack://_N_E/./src/A.tsx?abc`,
 * `turbopack:///[project]/src/A.tsx`, an absolute path or a `file://` URL. Null when it is none.
 */
export function sourceFileOf(source: string, root: string): string | null {
  let s = source.split("?")[0]!.split("#")[0]!;
  const webpack = /^webpack:\/\/[^/]*\/(.*)$/.exec(s);
  if (webpack) s = webpack[1]!;
  s = s.replace(/^turbopack:\/\/\/?/, "");
  return relativeToRoot(s, root);
}

/** What a module version's text says about a place in `file`: the text's identity, and what is written there. */
export interface VersionText {
  /** `hashSource` of the text the version was compiled from. */
  contentHash: string;
  /** The JSX tag at the place in that text, or null when there is none (the numbers are not the text's). */
  mark: SourceMark | null;
}

/** Which of `map`'s sources is `file` with its text, or undefined when the map does not carry that file's text. */
function sourceIndexOf(map: DecodedSourceMap, file: string, root: string): number | undefined {
  const candidates: number[] = [];
  for (let i = 0; i < map.sources.length; i++) if (map.contents[i] != null) candidates.push(i);
  // A webpack module's map is of the one file the module was made from; a Turbopack chunk's names many.
  let found = candidates.find((i) => sourceFileOf(map.sources[i]!, root) === file);
  if (found === undefined && candidates.length === 1 && map.sources.length === 1) found = candidates[0];
  return found;
}

/** `file`'s text in `map` and what is at `line`:`column` in it; null when the map does not carry that file's text. */
export function versionText(map: DecodedSourceMap, file: string, root: string, line: number, column: number): VersionText | null {
  const found = sourceIndexOf(map, file, root);
  if (found === undefined) return null;
  return { contentHash: map.contentHashes[found]!, mark: sourceMark(map.contents[found]!, line, column) };
}

/** Where the proxy answers for a module's text (packages/cli/src/proxy/source-text.ts). */
export const SOURCE_TEXT_PATH = "/__inspa/source-text";

export type PostLike = (url: string, init: { method: "POST"; headers: Record<string, string>; body: string }) => Promise<{ ok: boolean; json(): Promise<unknown> }>;

/** The text of a project file in the build a webpack module version came from, when its code carries no map. */
export interface ServedTextLoader {
  /** A map of just that file (`sources: [file]`), or null when the proxy has no text for it. One request per module version and file. */
  load(module: CapturedModule, file: string): Promise<DecodedSourceMap | null>;
}

/** A webpack module version whose code carries no map, but whose script is known: its text is asked of the proxy. */
export function needsServedText(module: CapturedModule | undefined): boolean {
  return !!module && typeof module.factory === "function" && typeof module.chunk === "string" && factoryMap(module.factory) === null;
}

/** Asks the proxy, after the page's `load` (nothing of this holds up the app's start). */
export function createServedTextLoader(post?: PostLike, endpoint = SOURCE_TEXT_PATH): ServedTextLoader {
  const cache = new WeakMap<object, Map<string, Promise<DecodedSourceMap | null>>>();
  const ask = async (module: CapturedModule, file: string): Promise<DecodedSourceMap | null> => {
    try {
      await pageLoaded();
      const doPost = post ?? (typeof fetch === "function" ? (fetch as unknown as PostLike) : undefined);
      if (!doPost) return null;
      const code = Function.prototype.toString.call(module.factory);
      const response = await doPost(endpoint, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ script: module.chunk, id: module.url, file, code }) });
      if (!response.ok) return null;
      const answer = (await response.json()) as { text?: unknown };
      if (typeof answer?.text !== "string") return null;
      return { lines: [], sources: [file], contents: [answer.text], contentHashes: [hashSource(answer.text)] };
    } catch {
      return null;
    }
  };
  return {
    load(module, file) {
      const factory = module.factory as object;
      let files = cache.get(factory);
      if (!files) cache.set(factory, (files = new Map()));
      let pending = files.get(file);
      if (!pending) files.set(file, (pending = ask(module, file)));
      return pending;
    },
  };
}

/** Per map and source: the places of the source that a mapping points to, as `line:column` (0-based). */
const mappedPlaces = new WeakMap<DecodedSourceMap, Map<number, Set<string>>>();
function placesOf(map: DecodedSourceMap, source: number): Set<string> {
  let bySource = mappedPlaces.get(map);
  if (!bySource) mappedPlaces.set(map, (bySource = new Map()));
  let places = bySource.get(source);
  if (!places) {
    places = new Set();
    for (const segments of map.lines) if (segments) for (const segment of segments) if (segment[1] === source) places.add(`${segment[2]}:${segment[3]}`);
    bySource.set(source, places);
  }
  return places;
}

/**
 * How many times `<tag` is written in `file`'s text as `map` carries it (#1688), or null when the map
 * does not carry the text. It is never lower than the number of JSX elements of that tag in the
 * file: every `<tag` of the raw text counts, in a string too, except one that no mapping points at
 * and that is on a comment's line (`// ...`, `/* ...`, ` * ...`). A JSX element always has a
 * mapping at its `<` (that is how a stack frame finds it), so no element is ever left out.
 */
export function tagCount(map: DecodedSourceMap, file: string, root: string, tag: string): number | null {
  const found = sourceIndexOf(map, file, root);
  if (found === undefined) return null;
  const text = map.contents[found]!;
  const places = placesOf(map, found);
  let count = 0;
  let line = 0;
  let lineStart = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  let scanned = lineStart;
  for (let at = text.indexOf(`<${tag}`); at >= 0; at = text.indexOf(`<${tag}`, at + 1)) {
    // `<li` is not the start of `<link` or `<li-item`: the name ends where a tag name's characters end.
    if (/[\w$.:-]/.test(text.charAt(at + tag.length + 1))) continue;
    for (let next = text.indexOf("\n", scanned); next >= 0 && next < at; next = text.indexOf("\n", scanned)) {
      line++;
      lineStart = scanned = next + 1;
    }
    const lineEnd = text.indexOf("\n", at);
    const commentLine = /^\s*(\/\/|\/\*|\*)/.test(text.slice(lineStart, lineEnd < 0 ? text.length : lineEnd));
    if (commentLine && !places.has(`${line}:${at - lineStart}`)) continue;
    count++;
  }
  return count;
}
