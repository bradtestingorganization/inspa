/**
 * Selecting a shared section (#1413, master doc › C07-HtmlCss): in an HTML/CSS project, a press inside an included
 * partial selects the section, not the element in it. The static server stamps a partial's elements with the
 * partial's own file (`data-inspa-src="components/site-header.html:3:5"`), so the section's root is the outermost
 * element written in that file. ⌘ (deep) still reaches the element inside.
 */
import type { SharedSection } from "../doc.js";
import type { BoxTree } from "./hit.js";
import { fileOf } from "./shell.js";

const srcFile = (src: string | undefined): string => (src ? fileOf(src.trim()) : "");

/** The section the element `i` is written in and that section's root element in the tree, or null. */
export function sectionHit(tree: BoxTree, i: number, sections: readonly SharedSection[] | undefined): { i: number; section: SharedSection } | null {
  if (!sections?.length) return null;
  const file = srcFile(tree.nodes[i]?.box.src);
  const section = sections.find((s) => s.file === file);
  if (!section) return null;
  let at = i;
  // Up while the parent is written in the same file: the first one written elsewhere is the page (or an includer).
  for (let p = tree.nodes[at]!.parent; p !== null && srcFile(tree.nodes[p]!.box.src) === file; p = tree.nodes[p]!.parent) at = p;
  return { i: at, section };
}

/**
 * The root of the section's first use on a page (a Screens › Shared sections row's click, C07): the first element, in
 * page order, written in the section's file whose parent is written elsewhere. Null until the page has drawn it.
 */
export function sectionRootIn(tree: BoxTree, section: SharedSection): number | null {
  for (const n of tree.nodes) {
    if (srcFile(n.box.src) !== section.file) continue;
    const p = n.parent;
    if (p === null || srcFile(tree.nodes[p]!.box.src) !== section.file) return n.i;
  }
  return null;
}
