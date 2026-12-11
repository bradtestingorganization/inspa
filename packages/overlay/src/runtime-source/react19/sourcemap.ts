/**
 * A small source map (v3) decoder (#1422): enough to turn the line and column of a stack frame
 * into the place in the source file. Regular maps and sectioned (index) maps; names are ignored.
 * Anything malformed gives null, never a wrong position.
 */

import { hashSource, sourceMark, type SourceMark } from "../hash.js";

/** One mapping of a generated line: [generated column, index into `sources`, source line, source column], all 0-based. */
type Segment = [number, number, number, number];

export interface DecodedSourceMap {
  /** Segments per generated line (0-based), sorted by generated column. Lines without mappings are holes. */
  lines: Segment[][];
  /** Source names as URLs: resolved against `sourceRoot` and the script's URL when that is possible. */
  sources: string[];
  /** `hashSource` of each source's text as the map carries it (`sourcesContent`), null where it carries none. */
  contentHashes: (string | null)[];
  /** Each source's text as the map carries it, null where it carries none. */
  contents: (string | null)[];
}

/** A place in an original source. `line` and `column` are 1-based. */
export interface OriginalPosition {
  source: string;
  line: number;
  column: number;
  /** The identity of the source text these numbers are about (../hash.ts), or null when the map does not carry the text. */
  contentHash: string | null;
  /** What is written at that place in that text (../hash.ts), or null when the map does not carry it or no `<tag` is there. */
  mark: SourceMark | null;
}

const BASE64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const DIGIT = new Int8Array(128).fill(-1);
for (let i = 0; i < 64; i++) DIGIT[BASE64.charCodeAt(i)] = i;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;

function resolveSource(source: string, sourceRoot: string, scriptUrl: string | undefined): string {
  const joined = sourceRoot ? sourceRoot.replace(/\/?$/, "/") + source : source;
  if (!scriptUrl) return joined;
  try {
    // Sources are relative to the map, which sits inside or next to the script.
    return new URL(joined, scriptUrl).href;
  } catch {
    return joined;
  }
}

/** What to decode: `mappings: false` for a map read only for its sources' texts (no `lines`, #1614). */
export interface DecodeOptions {
  mappings?: boolean;
}

/** Decode one regular map into `out`, shifted by a section's offset. Throws on a malformed map. */
function decodeInto(
  map: Record<string, unknown>,
  lineOffset: number,
  columnOffset: number,
  out: DecodedSourceMap,
  scriptUrl: string | undefined,
  options: DecodeOptions = {},
): void {
  if (typeof map.mappings !== "string" || !Array.isArray(map.sources)) throw new Error("not a source map");
  const sourceRoot = typeof map.sourceRoot === "string" ? map.sourceRoot : "";
  const firstSource = out.sources.length;
  // Read once into a local: `<map>.sourcesContent : […]` in the published (minified) file reads like an
  // embedded map to the release gate (#1734).
  const carried: unknown = map.sourcesContent;
  const contents = Array.isArray(carried) ? (carried as unknown[]) : [];
  map.sources.forEach((source: unknown, i: number) => {
    out.sources.push(typeof source === "string" ? resolveSource(source, sourceRoot, scriptUrl) : "");
    const text = contents[i];
    out.contentHashes.push(typeof text === "string" ? hashSource(text) : null);
    out.contents.push(typeof text === "string" ? text : null);
  });
  const count = map.sources.length;
  if (options.mappings === false) return;

  const text = map.mappings;
  const n = text.length;
  const field = [0, 0, 0, 0, 0];
  let line = lineOffset;
  let generated = 0;
  let source = 0;
  let sourceLine = 0;
  let sourceColumn = 0;
  let i = 0;
  while (i < n) {
    const c = text.charCodeAt(i);
    if (c === 59 /* ; */) {
      line++;
      generated = 0;
      i++;
      continue;
    }
    if (c === 44 /* , */) {
      i++;
      continue;
    }
    let k = 0;
    while (i < n) {
      const ch = text.charCodeAt(i);
      if (ch === 44 || ch === 59) break;
      let value = 0;
      let shift = 0;
      let digit: number;
      do {
        const code = text.charCodeAt(i++);
        digit = code < 128 ? DIGIT[code]! : -1;
        if (digit < 0 || shift > 30) throw new Error("bad mappings");
        value |= (digit & 31) << shift;
        shift += 5;
      } while (digit & 32);
      if (k < 5) field[k] = value & 1 ? -(value >>> 1) : value >>> 1;
      k++;
    }
    generated += field[0]!;
    if (k >= 4) {
      source += field[1]!;
      sourceLine += field[2]!;
      sourceColumn += field[3]!;
      if (source < 0 || source >= count || sourceLine < 0 || sourceColumn < 0 || generated < 0) throw new Error("bad mappings");
      const at = line === lineOffset ? generated + columnOffset : generated;
      (out.lines[line] ??= []).push([at, firstSource + source, sourceLine, sourceColumn]);
    }
  }
}

/**
 * @param json      the parsed map (or its JSON text)
 * @param scriptUrl URL of the script the map belongs to; relative `sources` are resolved against it
 * @param options   `mappings: false`: only the sources and their texts
 */
export function decodeSourceMap(json: unknown, scriptUrl?: string, options: DecodeOptions = {}): DecodedSourceMap | null {
  try {
    const map: unknown = typeof json === "string" ? JSON.parse(json) : json;
    if (!isObject(map)) return null;
    const out: DecodedSourceMap = { lines: [], sources: [], contentHashes: [], contents: [] };
    if (Array.isArray(map.sections)) {
      for (const section of map.sections as unknown[]) {
        if (!isObject(section) || !isObject(section.map) || !isObject(section.offset)) return null;
        const { line, column } = section.offset;
        if (typeof line !== "number" || typeof column !== "number" || line < 0 || column < 0) return null;
        decodeInto(section.map, line, column, out, scriptUrl, options);
      }
    } else {
      decodeInto(map, 0, 0, out, scriptUrl, options);
    }
    // Generators write a line's segments in order; one that does not would break the binary search.
    for (const segments of out.lines) {
      if (!segments) continue;
      for (let i = 1; i < segments.length; i++) {
        if (segments[i]![0] < segments[i - 1]![0]) {
          segments.sort((a, b) => a[0] - b[0]);
          break;
        }
      }
    }
    return out;
  } catch {
    return null;
  }
}

/**
 * The original position of generated `line`:`column` (1-based, as in a stack frame): the last
 * mapping on that line that starts at or before the column. Null when the line has none.
 */
export function originalPosition(map: DecodedSourceMap, line: number, column: number): OriginalPosition | null {
  const segments = map.lines[line - 1];
  if (!segments || !(column >= 1)) return null;
  let low = 0;
  let high = segments.length - 1;
  let hit = -1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if (segments[mid]![0] <= column - 1) {
      hit = mid;
      low = mid + 1;
    } else high = mid - 1;
  }
  if (hit < 0) return null;
  const segment = segments[hit]!;
  const source = map.sources[segment[1]];
  if (!source) return null;
  const text = map.contents[segment[1]] ?? null;
  return {
    source,
    line: segment[2] + 1,
    column: segment[3] + 1,
    contentHash: map.contentHashes[segment[1]] ?? null,
    mark: text === null ? null : sourceMark(text, segment[2] + 1, segment[3] + 1),
  };
}
