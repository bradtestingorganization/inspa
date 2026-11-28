/**
 * Edit marks (#272): which stamped elements an option's diff touched.
 * Pure DOM reading, no overlay state, so it is unit tested directly.
 *
 * An element is "edited" when its source stamp (`data-inspa-src`) or its
 * call site (`data-inspa-usage`) is in a mark's file on one of its changed
 * lines. When no element sits on a changed range (the agent changed the second
 * line of a multi-line opening tag, or a style object below it), the nearest
 * stamped element above the change in that file, within `NEAREST_EDIT_WINDOW`
 * lines, is used instead.
 */
import type { EditMark } from "./protocol.js";

const SRC = "data-inspa-src";
const USAGE = "data-inspa-usage";
const OVERLAY = "data-inspa-overlay";

/** How far above a change the nearest stamped element may start (a long opening tag or style block). */
export const NEAREST_EDIT_WINDOW = 30;
/** At most this many distinct stamps are outlined per option. */
export const MAX_EDIT_KEYS = 40;

export interface EditedMatch {
  el: Element;
  /** `src|usage`: every DOM instance of one stamp shares it. */
  key: string;
  outside: boolean;
}

function parse(src: string | null): { file: string; line: number } | null {
  if (!src) return null;
  const m = /^(.+):(\d+):(\d+)$/.exec(src);
  return m ? { file: m[1]!, line: Number(m[2]) } : null;
}

function norm(p: string): string {
  return p.replace(/\\/g, "/").replace(/^\.\//, "");
}

/** Same file, allowing one path to be relative to a parent folder of the other (`src/A.tsx` vs `app/src/A.tsx`). */
export function sameFile(a: string, b: string): boolean {
  const x = norm(a);
  const y = norm(b);
  return x === y || x.endsWith(`/${y}`) || y.endsWith(`/${x}`);
}

/** The stamped elements an option changed, in document order (see the module doc). */
export function findEdited(doc: Document, marks: readonly EditMark[]): EditedMatch[] {
  if (!marks.length) return [];
  const all = [...doc.querySelectorAll(`[${SRC}]`)]
    .filter((el) => !el.closest(`[${OVERLAY}]`))
    .map((el) => ({ el, src: parse(el.getAttribute(SRC)), usage: parse(el.getAttribute(USAGE)) }));
  const hit = new Map<Element, boolean>();
  const mark = (el: Element, outside: boolean) => hit.set(el, (hit.get(el) ?? false) || outside);
  for (const m of marks) {
    if (typeof m?.file !== "string" || !Array.isArray(m.lines)) continue;
    const outside = m.outside === true;
    const inFile = all.filter((x) => (x.src && sameFile(x.src.file, m.file)) || (x.usage && sameFile(x.usage.file, m.file)));
    for (const r of m.lines) {
      const [s, e] = [Number(r?.[0]), Number(r?.[1] ?? r?.[0])];
      if (!Number.isFinite(s) || !Number.isFinite(e)) continue;
      const on = (p: { file: string; line: number } | null) => !!p && sameFile(p.file, m.file) && p.line >= s && p.line <= e;
      const direct = inFile.filter((x) => on(x.src) || on(x.usage));
      if (direct.length) {
        for (const x of direct) mark(x.el, outside);
        continue;
      }
      // Nothing starts on the changed lines: the nearest element opened above them.
      let best = -Infinity;
      for (const x of inFile) {
        if (x.src && sameFile(x.src.file, m.file) && x.src.line < s && s - x.src.line <= NEAREST_EDIT_WINDOW) best = Math.max(best, x.src.line);
      }
      if (best > -Infinity) for (const x of inFile) if (x.src && sameFile(x.src.file, m.file) && x.src.line === best) mark(x.el, outside);
    }
  }
  const keys = new Set<string>();
  const out: EditedMatch[] = [];
  for (const x of all) {
    if (!hit.has(x.el)) continue;
    const key = `${x.el.getAttribute(SRC) ?? ""}|${x.el.getAttribute(USAGE) ?? ""}`;
    if (!keys.has(key)) {
      if (keys.size >= MAX_EDIT_KEYS) continue;
      keys.add(key);
    }
    out.push({ el: x.el, key, outside: hit.get(x.el)! });
  }
  return out;
}
