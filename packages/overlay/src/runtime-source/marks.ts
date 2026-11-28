/**
 * What the runtime lookup knows about each element it stamped, beyond the stamps (#1422): the mark
 * of its location and of its call site (./hash.ts). `describeElement` (../element.ts) sends them with
 * the selection, and the server refuses an edit whose claimed location does not have that mark.
 */
import type { SourceMark } from "./hash.js";

export interface ElementMarks {
  mark?: SourceMark;
  usageMark?: SourceMark;
}

const marks = new WeakMap<Element, ElementMarks>();

/** The stamper's: remember (or, with null, forget) the marks of the stamps now on `el`. */
export function noteMarks(el: Element, found: ElementMarks | null): void {
  if (found && (found.mark || found.usageMark)) marks.set(el, found);
  else marks.delete(el);
}

export function marksOf(el: Element): ElementMarks | undefined {
  return marks.get(el);
}
