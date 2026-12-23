/** Identifying a selected element across hot reloads (see "Keeping the selection" in ./protocol.ts). */
import { type AnchorCandidate, resolveThreadAnchor } from "./anchors.js";
import { visibleStamped } from "./boxes.js";
import { COMPONENT_ATTRIBUTE, MOVED_LINE_WINDOW, OVERLAY_ATTRIBUTE, PIN_TEXT_MAX, SRC_ATTRIBUTE, USAGE_ATTRIBUTE } from "./constants.js";
import { cssPath, parseSrc, textSnippet } from "./element.js";
import { type InspaSource, type InspectMessage, type ThreadAnchor } from "./protocol.js";

/**
 * The element a designer note (#299) is pinned to: the first stamped element whose
 * `data-inspa-src` is `src` (`file:line` without a column matches any column).
 */
export function findNoteElement(doc: Document, src: string): Element | null {
  const bare = !/:\d+:\d+$/.test(src);
  for (const el of stampedElements(doc)) {
    const v = el.getAttribute(SRC_ATTRIBUTE);
    if (v === src || (bare && v !== null && v.startsWith(`${src}:`))) return el;
  }
  return null;
}

/** Every distinct `data-inspa-src` on the page, in document order (#299). */
export function pageSrcs(doc: Document): string[] {
  const out = new Set<string>();
  for (const el of stampedElements(doc)) {
    const v = el.getAttribute(SRC_ATTRIBUTE);
    if (v) out.add(v);
  }
  return [...out];
}

/**
 * The page's stamped elements as anchor candidates (#941): `src` and component
 * from the stamps, CSS path and text (the same as a pin's) computed on demand,
 * so a page full of exact `src` matches never reads every element's text.
 */
export function anchorCandidates(doc: Document): Array<AnchorCandidate & { el: Element }> {
  return stampedElements(doc).map((el) => {
    let path: string | undefined;
    let text: string | undefined;
    return {
      el,
      src: el.getAttribute(SRC_ATTRIBUTE),
      component: el.getAttribute(COMPONENT_ATTRIBUTE),
      get cssPath() {
        return (path ??= cssPath(el));
      },
      get text() {
        return (text ??= textSnippet(el, PIN_TEXT_MAX));
      },
    };
  });
}

/** Each saved thread's element on this page, or null when it is not there (#941). */
export function findThreadElements(
  doc: Document,
  anchors: readonly ThreadAnchor[],
): Array<{ el: Element; by: "src" | "component" | "text"; confidence: number } | null> {
  if (!anchors.length) return [];
  const candidates = anchorCandidates(doc);
  return anchors.map((a) => {
    const m = resolveThreadAnchor(a, candidates);
    return m ? { el: m.match.el, by: m.by, confidence: m.confidence } : null;
  });
}

/** An element the UI names by its stamp (`inspa:inspect`, and `inspa:force-state`'s target, #1685). */
export type ForceTarget = Pick<InspectMessage, "src" | "usage" | "component" | "tag" | "nth">;

/** The element an `inspa:inspect` asks about: the row it names, else the exact stamp, else the same component + tag nearest its line. */
export function findForInspect(doc: Document, req: ForceTarget): Element | null {
  if (req.nth !== undefined) {
    const row = [...visibleStamped(doc)].filter(({ el }) => el.getAttribute(SRC_ATTRIBUTE) === req.src)[req.nth]?.el;
    if (row && sameStamp(row, req.src, req.usage)) return row;
  }
  const exact = stampedElements(doc).find((el) => sameStamp(el, req.src, req.usage));
  if (exact) return exact;
  if (!req.component || !req.tag) return null;
  const key: SelectionKey = {
    src: req.src,
    ...(req.usage ? { usage: req.usage } : {}),
    component: req.component,
    tag: req.tag,
    index: 0,
  };
  return refindSelection(doc, key)?.el ?? null;
}

/** What identifies a selected element across hot reloads. JSON-safe (it goes to sessionStorage). */
export interface SelectionKey {
  src: string;
  usage?: string;
  component: string;
  tag: string;
  /** Position among the document's elements with the same `src` + `usage`. */
  index: number;
  /** `location.pathname` when it was selected. */
  path?: string;
  /** What the element itself looks like, so a neighbour that lands on its line isn't mistaken for it. */
  fp?: Fingerprint;
  /** How many elements share its component + tag + call-site file; fewer after an edit means one was removed. */
  peers?: number;
}

/**
 * Identity beyond the source location (#128 QA): own text (direct text nodes),
 * identifying attributes, class, and child tags. Edits like "more padding"
 * keep these; a different sibling almost never has the same ones.
 */
export interface Fingerprint {
  text: string;
  attrs: string;
  cls: string;
  kids: string;
}

export const IDENTITY_ATTRIBUTES = ["id", "name", "type", "role", "scope", "href", "src", "alt", "title", "placeholder", "aria-label", "for", "value"];

export function fingerprint(el: Element): Fingerprint {
  let text = "";
  for (const n of el.childNodes) if (n.nodeType === 3) text += n.textContent ?? "";
  text = text.replace(/\s+/g, " ").trim().slice(0, 80);
  const attrs = IDENTITY_ATTRIBUTES.map((a) => (el.hasAttribute(a) ? `${a}=${el.getAttribute(a)}` : ""))
    .filter(Boolean)
    .join(" ");
  const cls = (el.getAttribute("class") ?? "").trim().split(/\s+/).sort().join(" ");
  const kids = [...el.children].map((c) => c.tagName.toLowerCase()).join(",");
  return { text, attrs, cls, kids };
}

/**
 * Same element? Own text and identifying attributes must match; when it has
 * no own text, its class or its child tags must match too. A key without a
 * fingerprint (stored by an older overlay) accepts anything.
 */
export function sameFingerprint(el: Element, fp: Fingerprint | undefined): boolean {
  if (!fp) return true;
  const now = fingerprint(el);
  if (now.text !== fp.text || now.attrs !== fp.attrs) return false;
  return fp.text !== "" || now.cls === fp.cls || now.kids === fp.kids;
}

export function peerCount(doc: Document, component: string, tag: string, src: string, usage: string | undefined): number {
  const file = anchorOf(src, usage)?.file;
  return stampedElements(doc).filter(
    (el) =>
      el.tagName.toLowerCase() === tag &&
      (el.getAttribute(COMPONENT_ATTRIBUTE) ?? "") === component &&
      anchorOf(el.getAttribute(SRC_ATTRIBUTE) ?? "", el.getAttribute(USAGE_ATTRIBUTE) ?? undefined)?.file === file,
  ).length;
}

/** Peers of the key's kind in `doc` now (see `SelectionKey.peers`). */
export function currentPeers(doc: Document, key: SelectionKey): number {
  return peerCount(doc, key.component, key.tag, key.src, key.usage);
}

export function sameStamp(el: Element, src: string, usage: string | undefined): boolean {
  return el.getAttribute(SRC_ATTRIBUTE) === src && (el.getAttribute(USAGE_ATTRIBUTE) ?? undefined) === usage;
}

/**
 * The first element whose call-site stamp (`data-inspa-usage`), else source stamp
 * (`data-inspa-src`), is `src`. `file:line` without a column matches any column.
 */
export function findBySrc(doc: Document, src: string): Element | null {
  const matches = (v: string | null) => v !== null && (v === src || (/:\d+$/.test(src) && !/:\d+:\d+$/.test(src) && v.startsWith(`${src}:`)));
  const all = stampedElements(doc);
  return all.find((el) => matches(el.getAttribute(USAGE_ATTRIBUTE))) ?? all.find((el) => matches(el.getAttribute(SRC_ATTRIBUTE))) ?? null;
}

/** Every element rendered from one of these call sites (`data-inspa-usage`), in page order (#338). */
export function findAllByUsage(doc: Document, srcs: readonly string[]): Element[] {
  const want = new Set(srcs);
  return stampedElements(doc).filter((el) => want.has(el.getAttribute(USAGE_ATTRIBUTE) ?? ""));
}

export function stampedElements(doc: Document): Element[] {
  return [...doc.querySelectorAll(`[${SRC_ATTRIBUTE}]`)].filter((el) => !el.closest(`[${OVERLAY_ATTRIBUTE}]`));
}

export function selectionKey(el: Element, path?: string): SelectionKey {
  const src = el.getAttribute(SRC_ATTRIBUTE) ?? "";
  const usage = el.getAttribute(USAGE_ATTRIBUTE) ?? undefined;
  const doc = el.ownerDocument;
  const same = stampedElements(doc).filter((e) => sameStamp(e, src, usage));
  const component = el.getAttribute(COMPONENT_ATTRIBUTE) ?? "";
  const tag = el.tagName.toLowerCase();
  return {
    src,
    ...(usage ? { usage } : {}),
    component,
    tag,
    index: Math.max(0, same.indexOf(el)),
    ...(path !== undefined ? { path } : {}),
    fp: fingerprint(el),
    peers: peerCount(doc, component, tag, src, usage),
  };
}

/** The call site that moves when the edited file changes: `usage` for composites, else `src`. */
export function anchorOf(src: string, usage: string | undefined): InspaSource | null {
  return parseSrc(usage ?? src);
}

/**
 * Re-find a selection in `doc` (see the protocol doc): exact `src` + `usage`
 * (by instance index), else same component + tag with its call site in the
 * same file at the nearest line within `MOVED_LINE_WINDOW`. Every candidate
 * must also match the key's fingerprint, so a removed element is reported
 * lost instead of re-pointing at a neighbour. Null when lost.
 */
export function refindSelection(doc: Document, key: SelectionKey): { el: Element; how: "kept" | "moved" } | null {
  const all = stampedElements(doc).filter((el) => sameFingerprint(el, key.fp));
  const exact = all.filter((el) => sameStamp(el, key.src, key.usage));
  if (exact.length) return { el: exact[Math.min(key.index, exact.length - 1)]!, how: "kept" };

  const anchor = anchorOf(key.src, key.usage);
  if (!anchor) return null;
  let best: Element[] = [];
  let bestDist = Infinity;
  for (const el of all) {
    if (el.tagName.toLowerCase() !== key.tag || (el.getAttribute(COMPONENT_ATTRIBUTE) ?? "") !== key.component) continue;
    const usage = el.getAttribute(USAGE_ATTRIBUTE) ?? undefined;
    if (Boolean(usage) !== Boolean(key.usage)) continue;
    // For a composite the definition (`src`) must be the same; only the call site moved.
    if (key.usage && el.getAttribute(SRC_ATTRIBUTE) !== key.src) continue;
    const a = anchorOf(el.getAttribute(SRC_ATTRIBUTE) ?? "", usage);
    if (!a || a.file !== anchor.file) continue;
    const dist = Math.abs(a.line - anchor.line);
    if (dist > MOVED_LINE_WINDOW || dist > bestDist) continue;
    if (dist < bestDist) {
      bestDist = dist;
      best = [];
    }
    best.push(el);
  }
  if (!best.length) return null;
  // Several instances at the same new location: keep the instance index among them.
  const atLine = best.filter((el) => sameStamp(el, best[0]!.getAttribute(SRC_ATTRIBUTE)!, el.getAttribute(USAGE_ATTRIBUTE) ?? undefined));
  return { el: atLine[Math.min(key.index, atLine.length - 1)] ?? best[0]!, how: "moved" };
}

/** Where code that renders `el` is called: its `usage` (composites) or its `src`. */
export function callSite(el: Element): string | null {
  return el.getAttribute(USAGE_ATTRIBUTE) ?? el.getAttribute(SRC_ATTRIBUTE);
}
