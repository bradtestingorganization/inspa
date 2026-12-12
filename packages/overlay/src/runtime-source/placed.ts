/**
 * What the stamper knows about an element with no source of its own (#1611), beyond the stamps:
 * - the root element of a usage (it carries the usage's location as its stamp): where the element
 *   itself is defined (`usageOf`);
 * - another element of the same component instance: the root element it belongs to (`root`), which
 *   is what a click on it selects;
 * - an element for which no usage in the project can be established: why (`none`). It cannot be selected.
 * `findStamped` (../element.ts) reads this, so that a click never falls to a container that merely
 * happens to have a stamp.
 */
import { browserName, isStackReadingBrowser, pageUserAgent, PLUGIN_READS_NO_STACK } from "./browser.js";
import type { DefinedIn, MissReason } from "./types.js";

export type Placement =
  | { usageOf: { component: string; defined: DefinedIn; instance: object; reason?: MissReason } }
  | { root: Element; instance: object }
  | { none: { reason?: MissReason; defined: DefinedIn } };

const placements = new WeakMap<Element, Placement>();

/** The stamper's: remember (or, with null, forget) what `el` is. */
export function notePlacement(el: Element, placement: Placement | null): void {
  if (placement) placements.set(el, placement);
  else placements.delete(el);
}

export function placementOf(el: Element): Placement | undefined {
  return placements.get(el);
}

/** One plain sentence: why an element that has no usage in the project cannot be selected. */
export function whyNotSelectable(none: { reason?: MissReason; defined: DefinedIn }, userAgent: string = pageUserAgent()): string {
  if (none.defined.from === "outside") {
    return `This element is written in ${none.defined.path}, outside this project, and nothing in this project's own files places it, so it cannot be selected here.`;
  }
  if (none.defined.from === "package") {
    return `This element comes from the package ${none.defined.name}, and nothing in this project's own files places it, so it cannot be selected here.`;
  }
  if (none.reason === "no-stack") {
    // Only React 19.0 makes an element without a stack: a page on 19.1 or later never gets this sentence (#1688).
    return "React recorded no stack for this element, which is how Inspa finds where it is written without the build plugin. React 19.0 records none (React 19.1 and later do), so this element cannot be selected: update React, or add the Inspa build plugin (inspa init).";
  }
  if (none.reason === "unread-stack") {
    const said = `${browserName(userAgent)} does not give Inspa a stack it can read for this element, so Inspa cannot tell where it is written and it cannot be selected here.`;
    // #1713: only WebKit leaves frames out of its stacks; in Chrome or Firefox another browser of the same kind would not help.
    return isStackReadingBrowser(userAgent)
      ? `${said} ${PLUGIN_READS_NO_STACK}`
      : `${said} Open this session in Chrome or Firefox, or add the Inspa build plugin (inspa init).`;
  }
  if (none.reason === "server")
    return "This element was made by a React Server Component, which Inspa cannot trace to a source file without the build plugin yet, so it cannot be selected.";
  if (none.reason === "no-map")
    return "The development server sent no source map for this element's module, so Inspa cannot tell where it is written and it cannot be selected.";
  return "Inspa cannot tell where this element is written: it is made in code or by a library, not by JSX in this project's files, and no component in this project places it. It cannot be selected.";
}
