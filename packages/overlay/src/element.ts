/** Describing a stamped element for the UI: source, label, props, styles, pin anchor (./client.ts). */
import { COMPONENT_ATTRIBUTE, OVERLAY_ATTRIBUTE, PIN_TEXT_MAX, SRC_ATTRIBUTE, STALE_ATTRIBUTE, USAGE_ATTRIBUTE, USAGE_OF_ATTRIBUTE } from "./constants.js";
import { marksOf, type ElementMarks } from "./runtime-source/marks.js";
import { browserEngine, pageUserAgent } from "./runtime-source/browser.js";
import { pluginMarkOf, renderedRevOf } from "./runtime-source/plugin-revs.js";
import { placementOf, whyNotSelectable } from "./runtime-source/placed.js";
import { revsOf } from "./runtime-source/versions.js";
import {
  type InspaUsageOf,
  type InspaElementInfo,
  type InspaProps,
  type InspaRect,
  type InspaSource,
  type InspaStyles,
  PROTOCOL_VERSION,
  type PinAnchor,
  STYLE_PROPERTIES,
  type SelectMessage,
} from "./protocol.js";

/** Parse `file:line:col`. The path itself may contain `:` (e.g. `C:/…`), so split from the right. */
export function parseSrc(src: string): InspaSource | null {
  const m = /^(.+):(\d+):(\d+)$/.exec(src);
  if (!m) return null;
  return { file: m[1]!, line: Number(m[2]), column: Number(m[3]) };
}

/** `<InvoiceTable> src/billing/InvoiceTable.tsx:42`; for a usage (#1611, `usageOf`): `Button, used in src/App.tsx:12`. */
export function labelText(src: string, component: string, usageOf?: string | null): string {
  const parsed = parseSrc(src);
  const where = parsed ? `${parsed.file}:${parsed.line}` : src;
  if (usageOf) return `${usageOf}, used in ${where}`;
  return component ? `<${component}> ${where}` : where;
}

/** The label of a stamped element, from its stamps. */
export function labelOf(el: Element): string {
  return labelText(el.getAttribute(SRC_ATTRIBUTE) ?? "", el.getAttribute(COMPONENT_ATTRIBUTE) ?? "", el.getAttribute(USAGE_OF_ATTRIBUTE));
}

/**
 * Where to put the `<Component> path:line` label for an element at `rect`
 * (viewport coordinates), given the label's size and the viewport's size.
 * Prefers just above the element's top-left corner; falls back to inside the
 * top edge when there's no room above; and always clamps so the label stays
 * fully inside the viewport (elements at the right or bottom edge, #120).
 */
export function labelPosition(
  rect: { left: number; top: number },
  label: { width: number; height: number },
  viewport: { width: number; height: number },
): { left: number; top: number } {
  const clamp = (v: number, max: number) => Math.max(0, Math.min(v, max));
  const left = clamp(rect.left, viewport.width - label.width);
  const above = rect.top - label.height - 1;
  const top = above >= 0 ? above : Math.max(0, rect.top) + 2;
  return { left, top: clamp(top, viewport.height - label.height) };
}

function elementOf(node: EventTarget | Node | null): Element | null {
  if (!node || typeof (node as Node).nodeType !== "number") return null;
  const n = node as Node;
  const el = n.nodeType === 1 ? (n as Element) : n.parentElement;
  return !el || el.closest(`[${OVERLAY_ATTRIBUTE}]`) ? null : el;
}

const FIBER_KEY_PREFIX = "__reactFiber$";
let fiberKey: string | undefined;
/** True for an element React rendered: it has a fiber, so it was written somewhere (as JSX or in code). */
function renderedByReact(el: Element): boolean {
  if (fiberKey && fiberKey in el) return true;
  for (const key of Object.keys(el)) {
    if (key.startsWith(FIBER_KEY_PREFIX)) {
      fiberKey = key;
      return true;
    }
  }
  return false;
}

type Found = { el: Element } | { el: null; why?: string };

function find(node: EventTarget | Node | null): Found {
  for (let el = elementOf(node); el; el = el.parentElement) {
    if (el.hasAttribute(SRC_ATTRIBUTE)) return { el };
    // Known to be out of date: ../features/runtime-source.ts says so.
    if (el.hasAttribute(STALE_ATTRIBUTE)) return { el: null };
    const placement = placementOf(el);
    if (placement && "root" in placement)
      return placement.root.isConnected && placement.root.hasAttribute(SRC_ATTRIBUTE) ? { el: placement.root } : { el: null };
    if (placement && "none" in placement) return { el: null, why: whyNotSelectable(placement.none) };
    // An element React rendered that has no source and no usage: it is not its container.
    if (renderedByReact(el)) return { el: null };
    // Not React's (the content of `dangerouslySetInnerHTML`, a widget's own DOM): part of the element that holds it.
  }
  return { el: null };
}

/**
 * The stamped element a pointer event on `node` is about, skipping the overlay (#1611):
 * - `node`'s element when it has a stamp (its own source, or the usage that rendered it);
 * - the root element of its component instance when it is an inner element of a component with
 *   no source in the project (the runtime source lookup says which, ./runtime-source/placed.ts);
 * - for a node React did not render, the element that holds it;
 * - null otherwise. It is never "the nearest ancestor that happens to have a stamp": an element
 *   React rendered without a source or a usage is not selectable, and `whyNotStamped` says why.
 */
export function findStamped(node: EventTarget | Node | null): Element | null {
  return find(node).el;
}

/** Why `findStamped(node)` is null, in one plain sentence, when the page knows; else null. */
export function whyNotStamped(node: EventTarget | Node | null): string | null {
  const found = find(node);
  return found.el ? null : (found.why ?? null);
}

/** The nearest stamped element around `el`, itself not included: its parent in the page, for moving up from a selection. */
export function stampedAncestor(el: Element): Element | null {
  const parent = el.parentElement;
  if (!parent || parent.closest(`[${OVERLAY_ATTRIBUTE}]`)) return null;
  return parent.closest(`[${SRC_ATTRIBUTE}]`);
}

/** #1611: what `el`'s stamp is a usage of, when it is one (its `data-inspa-usage-of`). */
export function usageOfElement(el: Element, userAgent: string = pageUserAgent()): InspaUsageOf | undefined {
  const component = el.getAttribute(USAGE_OF_ATTRIBUTE);
  if (!component) return undefined;
  const placement = placementOf(el);
  const defined = placement && "usageOf" in placement ? placement.usageOf.defined : { from: "unknown" as const };
  const reason = placement && "usageOf" in placement ? placement.usageOf.reason : undefined;
  return {
    component,
    from: defined.from,
    ...(defined.from === "outside" ? { definedIn: defined.path } : {}),
    ...(defined.from === "package" ? { package: defined.name } : {}),
    // #1704: written in the project, but the browser gave no stack frame for it (WebKit, a tail call).
    // The engine says which: WebKit gives no frame; Chrome and Firefox give one that could not be proven.
    ...(defined.from === "unknown" && reason === "unread-stack" ? { reason, engine: browserEngine(userAgent) } : {}),
  };
}

export function toRect(el: Element): InspaRect {
  const r = el.getBoundingClientRect();
  return { x: r.left, y: r.top, width: r.width, height: r.height };
}

/**
 * A short CSS path to `el`: at most `maxDepth` steps, stopping early at an
 * ancestor with an id. Each step is `tag`, `tag#id`, or `tag:nth-of-type(n)`
 * when it has same-tag siblings.
 */
export function cssPath(el: Element, maxDepth = 5): string {
  const steps: string[] = [];
  let node: Element | null = el;
  while (node && steps.length < maxDepth) {
    const tag = node.tagName.toLowerCase();
    if (tag === "html" || tag === "body") break;
    const id = node.getAttribute("id");
    if (id && /^[A-Za-z][\w-]*$/.test(id)) {
      steps.unshift(`${tag}#${id}`);
      break;
    }
    const parent: Element | null = node.parentElement;
    const same = parent ? Array.from(parent.children).filter((c) => c.tagName === node!.tagName) : [];
    steps.unshift(same.length > 1 ? `${tag}:nth-of-type(${same.indexOf(node) + 1})` : tag);
    node = parent;
  }
  return steps.join(" > ");
}

/** Anchor data for a pin dropped at viewport point (`clientX`, `clientY`) on stamped element `el`. */
export function pinAnchor(el: Element, clientX: number, clientY: number): PinAnchor {
  const src = el.getAttribute(SRC_ATTRIBUTE) ?? "";
  const usage = el.getAttribute(USAGE_ATTRIBUTE) ?? undefined;
  const r = el.getBoundingClientRect();
  const frac = (v: number, start: number, size: number) =>
    size > 0 && Number.isFinite(v) ? Math.round(Math.max(0, Math.min(1, (v - start) / size)) * 1000) / 1000 : 0.5;
  return {
    src,
    source: parseSrc(src),
    component: el.getAttribute(COMPONENT_ATTRIBUTE) ?? "",
    ...(usage ? { usage } : {}),
    tag: el.tagName.toLowerCase(),
    path: cssPath(el),
    text: textSnippet(el, PIN_TEXT_MAX),
    offset: { x: frac(clientX, r.left, r.width), y: frac(clientY, r.top, r.height) },
  };
}

export function textSnippet(el: Element, max = 80): string {
  const t = (el.textContent ?? "").replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

/** JSON-safe copy of a props object: no functions, no React elements, bounded depth and size. */
export function serializeProps(props: unknown, depth = 0): InspaProps {
  const out: InspaProps = {};
  if (!props || typeof props !== "object") return out;
  for (const [key, value] of Object.entries(props as Record<string, unknown>)) {
    if (key === "children" || key === "key" || key === "ref" || key.startsWith("data-inspa-")) continue;
    out[key] = serializeValue(value, depth);
  }
  return out;
}

export function serializeValue(value: unknown, depth: number): unknown {
  if (value === null || typeof value === "boolean" || typeof value === "number") return value;
  if (typeof value === "string") return value.length > 200 ? `${value.slice(0, 199)}…` : value;
  if (value === undefined) return null;
  if (typeof value === "function") return "[function]";
  if (typeof value !== "object") return String(value);
  // A page's `params` and `searchParams` are promises in Next, which reports an error in the app when their keys are read.
  if (typeof (value as { then?: unknown }).then === "function") return "[object]";
  if ("$$typeof" in (value as object)) return "[element]";
  if (typeof Node !== "undefined" && value instanceof Node) return "[node]";
  if (depth >= 2) return "[object]";
  if (Array.isArray(value)) return value.slice(0, 10).map((v) => serializeValue(v, depth + 1));
  return serializeProps(value, depth + 1);
}

interface Fiber {
  type: unknown;
  memoizedProps?: unknown;
  return: Fiber | null;
}

export function fiberName(type: unknown): string | undefined {
  if (typeof type === "function") return (type as { displayName?: string; name?: string }).displayName ?? type.name;
  if (type && typeof type === "object") {
    // memo / forwardRef wrappers
    const t = type as { displayName?: string; type?: unknown; render?: unknown };
    return t.displayName ?? fiberName(t.type) ?? fiberName(t.render);
  }
  return undefined;
}

/**
 * Props of the React component instance that rendered `el` (best effort).
 * Prefers the instance named `component`; falls back to the nearest composite.
 * Returns `{}` when React internals aren't available (non-React app, or a
 * future React that renames them).
 */
export function readComponentProps(el: Element, component?: string): InspaProps {
  const key = Object.keys(el).find((k) => k.startsWith("__reactFiber$"));
  if (!key) return {};
  let fiber = (el as unknown as Record<string, Fiber | undefined>)[key] ?? null;
  let firstComposite: Fiber | null = null;
  for (let hops = 0; fiber && hops < 50; hops++, fiber = fiber.return) {
    if (typeof fiber.type === "string" || fiber.type == null) continue;
    const name = fiberName(fiber.type);
    if (!name) continue;
    firstComposite ??= fiber;
    if (!component || name === component) return serializeProps(fiber.memoizedProps);
  }
  return firstComposite ? serializeProps(firstComposite.memoizedProps) : {};
}

/** An element's locations and what the page can say proves them: the text of each file it runs, the marks, the tokens. */
export interface LocationProof {
  src: string;
  usage?: string;
  rev?: Record<string, string>;
  marks?: ReturnType<typeof marksOf>;
  tokens: Record<string, string>;
}

/**
 * A page of the build plugin (#1754): for `src` and `usage`, the text of each one's file the element's
 * stamps were rendered from (./runtime-source/plugin-revs.ts `renderedRevOf`) and the mark the module
 * recorded for that place in that text. A stamp is never paired with another text's marks.
 */
function pluginProof(win: Window, el: Element, src: string, usage: string | undefined): { rev?: Record<string, string>; marks?: ElementMarks } {
  const rev: Record<string, string> = {};
  const at = (location: string | undefined) => {
    const parsed = location ? parseSrc(location) : null;
    if (!parsed?.column) return undefined;
    const text = renderedRevOf(win, el, parsed.file);
    if (!text) return undefined;
    rev[parsed.file] = text;
    return pluginMarkOf(win, parsed.file, text, parsed.line, parsed.column);
  };
  const mark = at(src);
  const usageMark = at(usage);
  return {
    ...(Object.keys(rev).length ? { rev } : {}),
    ...(mark || usageMark ? { marks: { ...(mark ? { mark } : {}), ...(usageMark ? { usageMark } : {}) } } : {}),
  };
}

/** The locations of a stamped element as the page can prove them now (#1422, #1586, #1754). */
export function locationProof(el: Element): LocationProof {
  const src = el.getAttribute(SRC_ATTRIBUTE) ?? "";
  const usage = el.getAttribute(USAGE_ATTRIBUTE) ?? undefined;
  const source = parseSrc(src);
  const win = el.ownerDocument?.defaultView;
  // The text of each file the stamps are true of, and what is written at each stamp in it: the runtime
  // lookup's (#1422), or on a page of the build plugin what its modules recorded (#1754).
  const runtime = win ? revsOf(win, [source?.file, usage ? parseSrc(usage)?.file : undefined]) : undefined;
  const plugin = !runtime && win ? pluginProof(win, el, src, usage) : undefined;
  const rev = runtime ?? plugin?.rev;
  const marks = runtime ? marksOf(el) : plugin?.marks;
  // One token per location: the location, its file's text and what is written there, bound together now.
  const tokens: Record<string, string> = {};
  const bind = (location: string | undefined, file: string | undefined, mark: { text: string } | undefined) => {
    if (location && file && mark && rev?.[file]) tokens[location] = `${location}#${rev[file]}.${mark.text}`;
  };
  bind(src, source?.file, marks?.mark);
  bind(usage, usage ? parseSrc(usage)?.file : undefined, marks?.usageMark);
  // Words handed to a component (`<PageHeader title="Invoices">`) are written where it is used, which its root says.
  if (!usage) {
    const up = el.parentElement?.closest(`[${SRC_ATTRIBUTE}]`);
    if (up && up.getAttribute(COMPONENT_ATTRIBUTE) === el.getAttribute(COMPONENT_ATTRIBUTE)) {
      const above = locationProof(up);
      for (const [location, token] of Object.entries(above.tokens)) if (location !== above.src) tokens[location] ??= token;
    }
  }
  return { src, ...(usage ? { usage } : {}), ...(rev ? { rev } : {}), ...(marks ? { marks } : {}), tokens };
}

/** Everything the UI needs about a stamped element. */
export function describeElement(el: Element): InspaElementInfo {
  const { src, usage, rev, marks, tokens } = locationProof(el);
  const component = el.getAttribute(COMPONENT_ATTRIBUTE) ?? "";
  const source = parseSrc(src);
  const usageOf = usageOfElement(el);
  return {
    src,
    source,
    component,
    ...(usage ? { usage } : {}),
    ...(usageOf ? { usageOf } : {}),
    ...(rev ? { rev } : {}),
    ...(marks?.mark ? { mark: marks.mark } : {}),
    ...(usage && marks?.usageMark ? { usageMark: marks.usageMark } : {}),
    ...(Object.keys(tokens).length ? { tokens } : {}),
    tag: el.tagName.toLowerCase(),
    props: readComponentProps(el, component || undefined),
    rect: toRect(el),
    label: labelText(src, component, usageOf?.component),
    text: textSnippet(el),
  };
}

/** The `inspa:select` message for an element, with its computed styles (#188). */
export function selectMessage(el: Element): SelectMessage {
  const styles = readStyles(el);
  return { type: "inspa:select", version: PROTOCOL_VERSION, ...describeElement(el), ...(styles ? { styles } : {}) };
}

/** `STYLE_PROPERTIES` of `el` as computed now; width/height from its box, rounded. Undefined when unavailable. */
export function readStyles(el: Element): InspaStyles | undefined {
  const view = el.ownerDocument?.defaultView;
  if (!view || typeof view.getComputedStyle !== "function") return undefined;
  let cs: CSSStyleDeclaration;
  try {
    cs = view.getComputedStyle(el);
  } catch {
    return undefined;
  }
  const rect = el.getBoundingClientRect();
  const out: InspaStyles = {};
  for (const prop of STYLE_PROPERTIES) {
    if (prop === "width" || prop === "height") {
      const v = prop === "width" ? rect.width : rect.height;
      if (v > 0) out[prop] = `${Math.round(v)}px`;
      continue;
    }
    const v = cs.getPropertyValue(prop).trim();
    if (v) out[prop] = v;
  }
  return out;
}
