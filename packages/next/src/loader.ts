/**
 * The webpack/Turbopack loader `withInspa()` registers for `.jsx`/`.tsx`/`.js`/`.mjs` in Next dev.
 *
 * It runs the same `stampJsx` transform as `@inspa/vite-plugin`, so a Next app gets identical
 * `data-inspa-src` / `data-inspa-component` / `data-inspa-usage` attributes. Paths are relative
 * to the Next project root (webpack's and Turbopack's `rootContext`) with POSIX slashes.
 *
 * It runs as a pre-loader, before SWC, on the original source, so line:column point at the user's file.
 * Stamping host elements is safe in React Server Components: the attributes are plain string props.
 *
 * Plain `.js`/`.mjs` modules (utilities, config) usually have no JSX: a cheap textual check skips them
 * before parsing, and any file the transform finds no JSX element in is returned byte-identical with
 * its incoming source map. A file that does not parse is also passed through untouched, so Next's own
 * compiler (SWC) reports the syntax error with its usual code frame; this loader never throws.
 *
 * A stamped module also ends with one statement that records, in the browser, the text it was compiled from
 * and the mark of each stamp (#1754, `pluginRevStatement`), so the page proves its locations with selection tokens.
 *
 * One thing is changed in what `stampJsx` returns (#1432): on a tag that may be React's Fragment under
 * another name, the usage stamp is added at run time only when the tag is not a Fragment. See
 * `guardFragments` below.
 */
import path from "node:path";
import { pluginRevStatement, stampJsx, USAGE_ATTR } from "@inspa/vite-plugin/transform";

export interface InspaLoaderOptions {
  /** Stamp composite elements with `data-inspa-usage`. Default true. */
  stampComposites?: boolean;
  /** Project root that paths are made relative to. Defaults to the loader context's `rootContext`, then cwd. */
  root?: string;
}

/** The slice of webpack's (and Turbopack's) loader context this loader uses. */
export interface LoaderContext {
  resourcePath: string;
  rootContext?: string;
  getOptions?: () => InspaLoaderOptions | undefined;
  query?: unknown;
  sourceMap?: boolean;
  cacheable?: (flag?: boolean) => void;
  callback: (err: Error | null, content?: string, map?: unknown) => void;
}

const JSX_FILE = /\.(jsx|tsx|js|mjs)$/;
/** Extensions where JSX is optional, so most files have none and should be skipped cheaply. */
const MAYBE_JSX_FILE = /\.m?js$/;
/**
 * Something that could open a JSX element or fragment: `<div`, `<Foo.Bar`, `<>`. A space after `<` is legal
 * JSX but never written in practice (formatters remove it), and treating it as "no JSX" keeps `a < b` cheap.
 */
const JSX_HINT = /<[A-Za-z_$>]/;
const NODE_MODULES = /[\\/]node_modules[\\/]/;

/** True for project `.jsx`/`.tsx`/`.js`/`.mjs` files (never anything under `node_modules`). */
export function shouldStamp(resourcePath: string): boolean {
  return JSX_FILE.test(resourcePath) && !NODE_MODULES.test(resourcePath);
}

/** Fast pre-check: false means the source certainly has no JSX to stamp. */
export function mayContainJsx(resourcePath: string, source: string): boolean {
  return !MAYBE_JSX_FILE.test(resourcePath) || JSX_HINT.test(source);
}

const IDENT = "[A-Za-z_$][\\w$]*";
const RENAMED_AS = new RegExp(`\\bFragment\\s+as\\s+(${IDENT})`, "g");
const RENAMED_IN_PATTERN = new RegExp(`\\bFragment\\s*:\\s*(${IDENT})`, "g");
/** A plain `=`: an assignment or a default value, not `==`, `===`, `!=`, `<=`, `>=` or `=>`. */
const ASSIGNS_ALL = /(?<![=!<>])=(?![=>])/g;
/** What is being assigned at the end of the text before a plain `=`: `Name`, `Name: Type`, or `key: Name`. */
const ASSIGNED_NAME = new RegExp(`(${IDENT})\\s*(?::\\s*(${IDENT})[^=:]*)?$`);

/**
 * The names under which a module may be rendering React's Fragment:
 *   import { Fragment as Group } from "react";      const Group = React.Fragment;
 *   const { Fragment: Group } = React;               const Wrapper = inline ? Fragment : "div";
 *   function List({ as: Tag = Fragment }) { … }      const Shell = compact ? Group : "section";
 * `stampJsx` knows a fragment by how it is written (`<>`, `<Fragment>`, `<React.Fragment>`), so under
 * another name it is a component like any other and gets a `data-inspa-usage`. React accepts only `key`
 * and `children` on a Fragment: in a Client Component it logs "Invalid prop `data-inspa-usage` supplied to
 * `React.Fragment`", and Next's dev overlay shows that as an error of the app (#1432).
 *
 * This reads the text, not the syntax tree, and finds too many on purpose: every name that is given a value
 * in a line that mentions Fragment (or a name already found), as long as the module uses it as a JSX tag. It
 * decides nothing by itself: `guardFragments` only makes those tags' stamps conditional, and the condition
 * is the tag's value at run time, so a name that is a link in one function and a Fragment in another keeps
 * its stamp wherever it is not a Fragment. What it cannot see is a Fragment that arrives from another
 * module (`<Stack as={Fragment}>` rendered as `<Tag>` inside Stack): that still makes React log the error.
 */
export function fragmentAliases(code: string): string[] {
  if (!code.includes("Fragment")) return [];
  const lines = code.split(/\r?\n/);
  const names = new Set<string>();
  const isTag = (name: string) => name !== "Fragment" && !/^[a-z]/.test(name) && new RegExp(`<${escapeForRegExp(name)}[\\s/>]`).test(code);
  const add = (name: string | undefined) => {
    if (name && !names.has(name) && isTag(name)) names.add(name);
  };
  // Again with the names found so far, until a pass finds no new one: `const A = Fragment; const B = A;`.
  for (let round = 0, before = -1; round < 16 && before !== names.size; round++) {
    before = names.size;
    const mentions = new RegExp(`(?<![\\w$])(?:Fragment|${[...names].map(escapeForRegExp).join("|") || "Fragment"})(?![\\w$])`);
    lines.forEach((line, i) => {
      if (!mentions.test(line)) return;
      for (const m of line.matchAll(RENAMED_AS)) add(m[1]);
      for (const m of line.matchAll(RENAMED_IN_PATTERN)) add(m[1]);
      // The names given a value on this line, when a Fragment is mentioned after their `=` …
      for (const eq of line.matchAll(ASSIGNS_ALL)) {
        if (!mentions.test(line.slice(eq.index))) break;
        const m = ASSIGNED_NAME.exec(line.slice(0, eq.index).trimEnd());
        add(m?.[1]);
        add(m?.[2]);
      }
      // … and the one whose `=` ends the line above, when its value starts here.
      const above = lines[i - 1] ?? "";
      if (/(?<![=!<>])=\s*$/.test(above)) {
        const m = ASSIGNED_NAME.exec(above.replace(/=\s*$/, "").trimEnd());
        add(m?.[1]);
        add(m?.[2]);
      }
    });
  }
  return [...names];
}

function escapeForRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** The helper `guardFragments` appends to a module, and calls as `{...__inspaU(Tag,"12:7")}`. */
export const GUARD_FN = "__inspaU";

/**
 * `GUARD_FN`, or `GUARD_FN` with the first number after it that the module does not use, so the helper never
 * meets a name of the module's own, whatever declares it (const, let, var, import, class, a parameter): any
 * appearance of the name in the module's text counts.
 */
export function guardName(code: string): string {
  const taken = (name: string) => new RegExp(`(?<![\\w$])${name.replace(/\$/g, "\\$")}(?![\\w$])`).test(code);
  if (!taken(GUARD_FN)) return GUARD_FN;
  for (let n = 1; ; n++) if (!taken(`${GUARD_FN}${n}`)) return `${GUARD_FN}${n}`;
}
/** React's Fragment is this symbol in React 17 to 19, on the server and in the browser alike. */
const FRAGMENT_SYMBOL = 'Symbol.for("react.fragment")';

/** The part of a source map `guardFragments` reads and returns: `mappings` may be changed on one line per keyed tag. */
export interface MapLike {
  mappings: string;
  [key: string]: unknown;
}

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/** Read the first number of a source map segment; returns it and where the rest of the segment starts. */
function readVlq(segment: string): [number, number] {
  let value = 0;
  let shift = 0;
  let i = 0;
  for (;;) {
    const digit = B64.indexOf(segment[i++] ?? "");
    if (digit < 0) throw new Error("bad source map segment");
    value += (digit & 31) << shift;
    shift += 5;
    if (!(digit & 32)) break;
  }
  return [value & 1 ? -(value >>> 1) : value >>> 1, i];
}

function writeVlq(n: number): string {
  let v = n < 0 ? (-n << 1) | 1 : n << 1;
  let out = "";
  do {
    let digit = v & 31;
    v >>>= 5;
    if (v) digit |= 32;
    out += B64[digit];
  } while (v);
  return out;
}

/**
 * Move every mapping on generated line `line` (0-based) that starts at or after column `from` by `by` columns.
 * Only each segment's first field (its generated column, the one field that is relative within a line) is
 * rewritten; the other fields are relative to the previous segment and keep their order, so they stay as they are.
 */
export function shiftColumns(mappings: string, line: number, from: number, by: number): string {
  const lines = mappings.split(";");
  if (!lines[line]) return mappings;
  let col = 0;
  let out = 0;
  lines[line] = lines[line]!
    .split(",")
    .map((segment) => {
      const [delta, rest] = readVlq(segment);
      col += delta;
      const moved = col >= from ? col + by : col;
      const encoded = writeVlq(moved - out) + segment.slice(rest);
      out = moved;
      return encoded;
    })
    .join(",");
  return lines.join(";");
}

/** The end of a `{…}` starting at `i` (balanced, with strings and template literals skipped), or -1. */
function braceEnd(code: string, i: number): number {
  let depth = 0;
  for (; i < code.length; i++) {
    const c = code[i];
    if (c === '"' || c === "'" || c === "`") {
      const quote = c;
      for (i++; i < code.length && code[i] !== quote; i++) {
        if (code[i] === "\\") i++;
        else if (quote === "`" && code[i] === "$" && code[i + 1] === "{") return -1; // a template with an expression: not worth reading here
      }
    } else if (c === "/" && (code[i + 1] === "/" || code[i + 1] === "*")) return -1; // a comment inside the tag: not worth reading here
    else if (c === "{") depth++;
    else if (c === "}" && --depth === 0) return i + 1;
  }
  return -1;
}

/** What `readAttributes` found in an opening tag. */
export interface TagAttributes {
  /** Where the `key` attribute ends, or null when the tag has none (or none before `read` stopped). */
  key: number | null;
  /** The expression of each spread attribute `{...expr}`, as [start, end) of `expr`, in order. */
  spreads: Array<[number, number]>;
  /** False when the tag could not be read to its end with confidence; what is above holds for the part before that. */
  read: boolean;
}

/** The attributes of the opening tag that continues at `i` (right after its name or an attribute). */
export function readAttributes(code: string, i: number): TagAttributes {
  const found: TagAttributes = { key: null, spreads: [], read: false };
  for (;;) {
    while (/\s/.test(code[i] ?? "")) i++;
    const c = code[i];
    if (c === undefined) return found;
    if (c === ">" || (c === "/" && code[i + 1] === ">")) return { ...found, read: true };
    if (c === "{") {
      const end = braceEnd(code, i);
      if (end < 0) return found;
      const spread = /^\{\s*\.\.\.\s*/.exec(code.slice(i, end))?.[0].length;
      if (spread !== undefined) {
        let last = end - 1;
        while (/\s/.test(code[last - 1] ?? "")) last--;
        if (last > i + spread) found.spreads.push([i + spread, last]);
      }
      i = end;
      continue;
    }
    const name = /^[A-Za-z_$][\w$.:-]*/.exec(code.slice(i, i + 200))?.[0];
    if (!name) return found;
    i += name.length;
    while (/\s/.test(code[i] ?? "")) i++;
    if (code[i] === "=") {
      i++;
      while (/\s/.test(code[i] ?? "")) i++;
      const v = code[i];
      if (v === '"' || v === "'") {
        const close = code.indexOf(v, i + 1);
        if (close < 0) return found;
        i = close + 1;
      } else if (v === "{") {
        i = braceEnd(code, i);
        if (i < 0) return found;
      } else return found;
    }
    if (name === "key" && found.key === null) found.key = i;
  }
}

/**
 * Where the `key` attribute of the opening tag that continues at `i` ends, null when the tag has none, or -1
 * when the tag cannot be read with confidence (then the caller leaves the stamp as it is).
 */
export function keyAttributeEnd(code: string, i: number): number | null {
  const { key, read } = readAttributes(code, i);
  return key ?? (read ? null : -1);
}

/**
 * Make the usage stamp of each `<Alias …>` (an alias from `fragmentAliases`) conditional on the tag's value at
 * run time: the module gets a function at its end that gives the stamp back unless `Alias` is React's Fragment,
 * and the tag calls it with a spread, `{...__inspaU(Alias,"12:7")}`.
 * - A tag with no `key`: the spread takes the place of the attribute ` data-inspa-usage="app/x.tsx:12:7"`,
 *   padded with spaces to the same length, so no column moves and `stampJsx`'s source map stays exact.
 * - A tag with a `key` (`<Row key={id}>`, the usual Fragment alias): a spread before `key` makes the compiler
 *   fall back to `createElement`, which passes the children as a plain array and makes React ask for keys
 *   on them. So the attribute becomes spaces and the spread goes right after the key's value; the mappings
 *   after it on that line are moved by the length of the spread (`shiftColumns`).
 * - Each spread on the tag, `{...rest}`, becomes `{...__inspaU(Alias,rest)}` (#1733): the same function gives
 *   `rest` back as it is unless `Alias` is React's Fragment and `rest` has a usage stamp, which it then leaves out.
 *   That stamp is the usage of the component this tag is in, which arrives in its props when the component hands
 *   them all on (`function List({ as: Tag = Fragment, ...rest }) { return <Tag {...rest}> }`, used as `<List>`).
 *   When the tag is not a Fragment the stamp goes on as before (`<List as={Link}>`: the `<a>` keeps its usage).
 *   The mappings after each insertion on its line are moved by its length (`shiftColumns`).
 * A tag this cannot read with confidence, or whose name is too long for the call to fit, keeps its plain stamp
 * (React then logs its Fragment warning if it is one, as before #1432; the place is right). Only a stamp this
 * loader's own run put there is touched: the attribute right after the name, with this file's path as its value.
 * The function sits after the last line, where no mapping points.
 */
export function guardFragments<M extends MapLike | null | undefined>(
  stamped: string,
  map: M,
  aliases: readonly string[],
  relPath: string,
): { code: string; map: M } {
  if (aliases.length === 0) return { code: stamped, map };
  const fn = guardName(stamped);
  const file = escapeForRegExp(relPath.replace(/&/g, "&amp;").replace(/"/g, "&quot;"));
  const stamp = new RegExp(`<(${aliases.map(escapeForRegExp).join("|")})( ${USAGE_ATTR}="${file}:(\\d+:\\d+)")`, "g");
  // Edits from the end of the file backwards, so the positions found first stay valid.
  const found = [...stamped.matchAll(stamp)].reverse();
  let code = stamped;
  let mappings = map?.mappings;
  let guarded = 0;
  for (const m of found) {
    const [, name, attr, place] = m as unknown as [string, string, string, string];
    const at = m.index! + 1 + name.length;
    const call = ` {...${fn}(${name},"${place}")}`;
    const attrs = readAttributes(code, at + attr.length);
    if (attrs.key === null && !attrs.read) continue;
    // Insertions after the attribute, made from the last one back so the positions found stay valid.
    const inserts: Array<[number, string]> = attrs.spreads.flatMap(([start, end]): Array<[number, string]> => [
      [start, `${fn}(${name},`],
      [end, ")"],
    ]);
    if (attrs.key === null) {
      if (call.length > attr.length) continue;
      code = code.slice(0, at) + call.padEnd(attr.length) + code.slice(at + attr.length);
    } else {
      code = code.slice(0, at) + " ".repeat(attr.length) + code.slice(at + attr.length);
      inserts.push([attrs.key, call]);
    }
    for (const [pos, text] of inserts.sort((a, b) => b[0] - a[0])) {
      code = code.slice(0, pos) + text + code.slice(pos);
      if (mappings !== undefined) {
        const line = code.slice(0, pos).split("\n").length - 1;
        const column = pos - (code.lastIndexOf("\n", pos - 1) + 1);
        mappings = shiftColumns(mappings, line, column, text.length);
      }
    }
    guarded++;
  }
  if (guarded === 0) return { code: stamped, map };
  const usage = JSON.stringify(USAGE_ATTR);
  // `p` is a place ("12:7") for the tag's own stamp, or the props a spread hands on.
  const helper =
    `function ${fn}(t,p){var f=t===${FRAGMENT_SYMBOL};` +
    `if(typeof p==="string")return f?null:{${usage}:${JSON.stringify(`${relPath}:`)}+p};` +
    `if(!f||p==null||!Object.prototype.hasOwnProperty.call(p,${usage}))return p;` +
    `var o=Object.assign({},p);delete o[${usage}];return o}`;
  return {
    code: `${code}${code.endsWith("\n") ? "" : "\n"}${helper}\n`,
    map: (map && mappings !== undefined ? { ...map, mappings } : map) as M,
  };
}

function readOptions(ctx: LoaderContext): InspaLoaderOptions {
  const fromGetter = typeof ctx.getOptions === "function" ? ctx.getOptions() : undefined;
  if (fromGetter && typeof fromGetter === "object") return fromGetter;
  return ctx.query && typeof ctx.query === "object" ? (ctx.query as InspaLoaderOptions) : {};
}

/** Project-root-relative POSIX path for a module, same convention as the Vite plugin. */
export function relativeSourcePath(resourcePath: string, root: string): string {
  const abs = path.isAbsolute(resourcePath) ? resourcePath : path.resolve(root, resourcePath);
  return path.relative(root, abs).replace(/\\/g, "/");
}

export default function inspaLoader(this: LoaderContext, source: string, inputMap?: unknown): void {
  this.cacheable?.(true);
  const file = this.resourcePath;
  const code = String(source);
  if (!shouldStamp(file) || !mayContainJsx(file, code)) {
    this.callback(null, source, inputMap);
    return;
  }
  const options = readOptions(this);
  const root = options.root ?? this.rootContext ?? process.cwd();
  const rel = relativeSourcePath(file, root);
  const fallback = path.basename(file).replace(/\.[^.]+$/, "");
  let result: ReturnType<typeof stampJsx>;
  try {
    result = stampJsx(code, rel, fallback, {
      stampComposites: options.stampComposites,
      sourceFile: file,
    });
  } catch {
    // Never break the build from here: SWC, which runs next, reports anything really wrong with the file.
    result = null;
  }
  if (!result) {
    this.callback(null, source, inputMap);
    return;
  }
  const guarded = guardFragments(result.code, result.map as unknown as MapLike, fragmentAliases(code), rel);
  // #1754 (#1767): the module records which text of its file the page runs and each stamp's mark, as the
  // Vite plugin's do, so the page proves its locations with selection tokens. One statement after the code.
  this.callback(null, guarded.code + pluginRevStatement(rel, code, result.stamped), guarded.map);
}
