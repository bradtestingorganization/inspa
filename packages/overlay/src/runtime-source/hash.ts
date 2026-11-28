/**
 * The identity of a source file's text (#1422): what a runtime source location was worked out
 * against, and what the server compares with the file on disk before it edits (the same function
 * is in packages/cli/src/source-rev.ts; a test there holds the two together).
 *
 * Two 32-bit FNV-1a hashes over the UTF-16 code units, as 16 hex digits. A byte order mark and
 * `\r\n` line ends are left out, so the text a dev server read and the file on disk agree.
 */
export function hashSource(text: string): string {
  let a = 0x811c9dc5;
  let b = 0x01000193;
  const start = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  for (let i = start; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c === 13 && text.charCodeAt(i + 1) === 10) continue;
    a = Math.imul(a ^ c, 0x01000193);
    b = Math.imul(b ^ c, 0x85ebca6b) + 0x9e3779b9;
  }
  return (a >>> 0).toString(16).padStart(8, "0") + (b >>> 0).toString(16).padStart(8, "0");
}

/** How much of the source, from the `<` of the element on, a mark covers. */
export const MARK_LENGTH = 64;

/** What a selection says it is, for the server to hold against the file (#1422). */
export interface SourceMark {
  /** The JSX tag name written at the location (`div`, `Tile`, `motion.div`). */
  tag: string;
  /** `hashSource` of the `MARK_LENGTH` characters of source that start at the location. */
  text: string;
}

/**
 * The mark of the JSX element written at `line`:`column` (1-based) of `text`: its tag name and the
 * identity of the source that starts there. Null when there is no `<tag` at that place.
 * The same function is in packages/cli/src/source-rev.ts; the server computes it from the file and
 * refuses an edit whose claimed location does not have the mark the page sent.
 */
export function sourceMark(text: string, line: number, column: number): SourceMark | null {
  if (!(line >= 1) || !(column >= 1)) return null;
  let at = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  for (let n = 1; n < line; n++) {
    const next = text.indexOf("\n", at);
    if (next < 0) return null;
    at = next + 1;
  }
  const end = text.indexOf("\n", at);
  if (at + column - 1 >= (end < 0 ? text.length : end)) return null;
  const slice = text.slice(at + column - 1, at + column - 1 + MARK_LENGTH * 2).replace(/\r\n/g, "\n").slice(0, MARK_LENGTH);
  const tag = /^<([A-Za-z_$][\w$.:-]*)/.exec(slice);
  return tag ? { tag: tag[1]!, text: hashSource(slice) } : null;
}
