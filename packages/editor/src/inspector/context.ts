/**
 * What the inspector shows (master doc › E09 Inspector, IN-15 "Ten contexts"): one panel, and what is selected decides
 * what it shows. Pure, so the choice is unit tested without a DOM.
 *
 * This slice (#545, #312 slice 3 part 1) has five of the ten: nothing (the inspector closes), an element, a component
 * instance, several things, and a frame.
 * TODO(#312 slice 4): Text (type first, then the string and where it lives).
 * TODO(#312 slice 6): Connector (source element and file, target route, Go to source, Play from here).
 * TODO(#312 slice 7): Run (the plan, the leash, agent and cost, Stop).
 * TODO(#312 slice 8): History step and Comment.
 */
import type { Frame } from "../doc.js";
import type { ElementRef } from "../overlay/selection.js";

export type Inspected =
  | { kind: "none" }
  | { kind: "element"; el: ElementRef; frame: Frame | null }
  | { kind: "component"; el: ElementRef; frame: Frame | null }
  | { kind: "multi"; els: readonly ElementRef[]; frame: Frame | null }
  | { kind: "frame"; frame: Frame }
  /** Drawn layers on the canvas scene (E16 › DR-6, #1696): the Draw section. They sit in no app frame. */
  | { kind: "drawn"; ids: readonly string[]; frame: null };

/**
 * The context for a selection: the overlay's elements first (several, one component instance, or one element), then
 * the picked drawn layers, then the view's selected frame, else nothing. A selected frame that is no longer in the document is nothing.
 */
export function inspected(
  selection: readonly ElementRef[],
  selectedFrame: string | null,
  frames: readonly Frame[],
  drawn: readonly { id: string }[] = [],
): Inspected {
  const first = selection[0];
  if (first) {
    const frame = frames.find((f) => f.id === first.frameId) ?? null;
    if (selection.length > 1) return { kind: "multi", els: selection, frame };
    return { kind: first.isComponent ? "component" : "element", el: first, frame };
  }
  if (drawn.length) return { kind: "drawn", ids: drawn.map((r) => r.id), frame: null };
  const frame = selectedFrame ? frames.find((f) => f.id === selectedFrame) : undefined;
  return frame ? { kind: "frame", frame } : { kind: "none" };
}

/** The frame an edit of this selection lands in (the scope chip's size and theme are that frame's). */
export function frameOf(what: Inspected): Frame | null {
  return what.kind === "none" ? null : what.frame;
}

/** IN-15 "Several things": "3 elements". */
export function multiTitle(n: number): string {
  return n === 1 ? "1 element" : `${n} elements`;
}

/** IN-15 "Several things": what's selected, by name in the order first selected: "StatusPill ×2 · Badge". */
export function multiSummary(els: readonly ElementRef[], simple = false): string {
  const counts = new Map<string, number>();
  for (const e of els) {
    const name = simple ? (e.label ?? plainName(e.name, e.isComponent)) : e.name;
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return [...counts].map(([name, n]) => (n > 1 ? `${name} ×${n}` : name)).join(" · ");
}

/** Plain words for the tags a Simple header names ("Status pill", "Button", "Text"). Others keep the tag. */
const TAG_WORDS: Readonly<Record<string, string>> = {
  a: "Link",
  article: "Article",
  aside: "Sidebar",
  b: "Bold text",
  button: "Button",
  div: "Box",
  em: "Italic text",
  footer: "Footer",
  form: "Form",
  h1: "Heading",
  h2: "Heading",
  h3: "Heading",
  h4: "Heading",
  h5: "Heading",
  h6: "Heading",
  header: "Header",
  img: "Image",
  input: "Field",
  label: "Label",
  li: "List item",
  main: "Main area",
  nav: "Navigation",
  ol: "List",
  p: "Paragraph",
  section: "Section",
  select: "Menu",
  span: "Text",
  strong: "Bold text",
  svg: "Icon",
  table: "Table",
  tbody: "Table body",
  td: "Table cell",
  textarea: "Text box",
  th: "Column heading",
  thead: "Table header",
  tr: "Table row",
  ul: "List",
};

/**
 * IN-2 in Simple: a plain name. A component's name in words ("StatusPill" → "Status pill", "InvoiceTable" → "Invoice
 * table"); an element's tag as what it is ("td" → "Table cell").
 */
export function plainName(name: string, isComponent: boolean): string {
  if (!isComponent) return TAG_WORDS[name.toLowerCase()] ?? name;
  const words = name
    .replace(/[_-]+/g, " ")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (!words.length) return name;
  return words.map((w, i) => (i === 0 ? w[0]!.toUpperCase() + w.slice(1) : /^[A-Z0-9]+$/.test(w) && w.length > 1 ? w : w.toLowerCase())).join(" ");
}

/** What the panel, the tab on the page and the edits list call an element: "Button", "Heading", "Link". */
export const calledOf = (e: Pick<ElementRef, "name" | "isComponent" | "label">): string => e.label ?? (e.isComponent ? e.name : plainName(e.name, false));

/** IN-2: the source as the header shows it, the path and line ("src/components/StatusPill.tsx:7"); the column is dropped. */
export function sourceLabel(src: string): string {
  const m = /^(.+?):(\d+)(?::\d+)?$/.exec(src.trim());
  return m ? `${m[1]}:${m[2]}` : src.trim();
}

/**
 * The file a page is written in: of the files only this page draws from, the one named like its route or name. Null
 * when nothing on the page says so.
 */
export function pageFile(frame: Pick<Frame, "id" | "name" | "route">, srcs: Readonly<Record<string, readonly string[]>>): string | null {
  const filesOf = (id: string) => [...new Set((srcs[id] ?? []).map((s) => s.replace(/:\d+(:\d+)?$/, "")))];
  const others = new Set(Object.keys(srcs).flatMap((id) => (id === frame.id ? [] : filesOf(id))));
  const own = filesOf(frame.id).filter((f) => !others.has(f));
  const words = `${frame.route ?? ""} ${frame.name}`
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 2);
  const score = (f: string) => words.filter((w) => f.toLowerCase().includes(w)).length + (/page|route|screen|view|index/i.test(f) ? 1 : 0);
  return own.sort((a, b) => score(b) - score(a) || a.length - b.length)[0] ?? null;
}
