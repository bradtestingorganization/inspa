/**
 * Inline styles after hot reload (#1363). React Fast Refresh re-renders a changed component in
 * place, and React patches an element's inline style one property at a time: a property that left
 * the `style` object is cleared, one whose value changed is set, and an unchanged one is not
 * touched. That is not the same as rendering the new source when a shorthand and one of its
 * longhands meet. From `style={{ marginTop: 12, margin: 0 }}` back to `style={{ marginTop: 12 }}`
 * (dropping or undoing a Tidy up of siblings with their own margins), React clears `margin`,
 * which clears `margin-top` too, and never sets `marginTop` again because its value did not
 * change. The files are right and the screen is not, until the frame reloads.
 *
 * After each hot update, {@link syncInlineStyles} compares every source element's inline style
 * with the `style` React holds for it and, where one of React's own properties reads differently,
 * applies React's style again in order, as a fresh render would. Properties React doesn't know
 * (set by the app's own code) are left alone. An empty `style=""` that React left behind after
 * its last property went away is removed, so the element is as it was before the edit.
 */
import { OVERLAY_ATTRIBUTE, SRC_ATTRIBUTE } from "./constants.js";

/** The window event the injected client module fires after a Vite hot update (see `clientModuleSource`). */
export const HOT_UPDATE_EVENT = "inspa:hot-update";

/** CSS properties React writes a bare number for (everything else gets `px`). */
const UNITLESS = new Set([
  "animationIterationCount", "aspectRatio", "borderImageOutset", "borderImageSlice", "borderImageWidth", "boxFlex",
  "boxFlexGroup", "boxOrdinalGroup", "columnCount", "columns", "flex", "flexGrow", "flexPositive", "flexShrink",
  "flexNegative", "flexOrder", "gridArea", "gridRow", "gridRowEnd", "gridRowSpan", "gridRowStart", "gridColumn",
  "gridColumnEnd", "gridColumnSpan", "gridColumnStart", "fontWeight", "lineClamp", "lineHeight", "opacity", "order",
  "orphans", "scale", "tabSize", "widows", "zIndex", "zoom", "fillOpacity", "floodOpacity", "stopOpacity",
  "strokeDasharray", "strokeDashoffset", "strokeMiterlimit", "strokeOpacity", "strokeWidth",
]);

function unitless(name: string): boolean {
  const bare = name.replace(/^(?:Webkit|WebKit|Moz|ms|O)(?=[A-Z])/, "");
  return UNITLESS.has(bare === name ? name : bare.charAt(0).toLowerCase() + bare.slice(1));
}

type StyleProps = Record<string, unknown>;

/**
 * The `style` React rendered `el` with: an object, null when it has none, or undefined when React
 * doesn't own the element. React DOM keeps an element's current props on the node itself.
 */
export function reactStyle(el: Element): StyleProps | null | undefined {
  for (const k of Object.keys(el)) {
    if (!k.startsWith("__reactProps$") && !k.startsWith("__reactEventHandlers$")) continue;
    const props = (el as unknown as Record<string, unknown>)[k];
    if (!props || typeof props !== "object") return undefined;
    const style = (props as { style?: unknown }).style;
    return style && typeof style === "object" ? (style as StyleProps) : null;
  }
  return undefined;
}

/** One entry of a React style object as CSS text, or null when React writes nothing for it. */
function cssValue(name: string, value: unknown): string | null {
  if (value === null || value === undefined || typeof value === "boolean" || value === "") return null;
  if (typeof value === "number" && value !== 0 && !name.startsWith("--") && !unitless(name)) return `${value}px`;
  return String(value).trim();
}

type Decl = CSSStyleDeclaration & Record<string, string>;

function read(style: CSSStyleDeclaration, name: string): string {
  return name.startsWith("--") ? style.getPropertyValue(name) : ((style as Decl)[name === "float" ? "cssFloat" : name] ?? "");
}

/** Write a React style object the way React's first render does: every property, in order. */
function apply(style: CSSStyleDeclaration, want: StyleProps): void {
  for (const [name, raw] of Object.entries(want)) {
    const value = cssValue(name, raw);
    if (value === null) continue;
    if (name.startsWith("--")) style.setProperty(name, value);
    else (style as Decl)[name === "float" ? "cssFloat" : name] = value;
  }
}

/**
 * Make `el`'s inline style what a fresh render of its React `style` gives. True when it changed.
 * Only reads and writes the properties React's style names.
 */
export function syncElementStyle(doc: Document, el: Element): boolean {
  const style = (el as HTMLElement).style as CSSStyleDeclaration | undefined;
  if (!style) return false;
  const want = reactStyle(el);
  if (want === undefined) return false;
  const names = want ? Object.keys(want).filter((n) => cssValue(n, want[n]) !== null) : [];
  if (!want || names.length === 0) {
    if (el.getAttribute("style") !== "") return false;
    el.removeAttribute("style");
    return true;
  }
  const probe = (el.namespaceURI ? doc.createElementNS(el.namespaceURI, el.localName) : doc.createElement(el.localName)) as HTMLElement;
  if (!probe.style) return false;
  apply(probe.style, want);
  if (names.every((n) => read(style, n) === read(probe.style, n))) return false;
  apply(style, want);
  return true;
}

/** Sync every source element that has an inline style. Returns the elements it changed. */
export function syncInlineStyles(doc: Document): Element[] {
  const fixed: Element[] = [];
  for (const el of Array.from(doc.querySelectorAll(`[style][${SRC_ATTRIBUTE}]`))) {
    if (el.closest(`[${OVERLAY_ATTRIBUTE}]`)) continue;
    try {
      if (syncElementStyle(doc, el)) fixed.push(el);
    } catch {
      /* an element this can't read is left as React left it */
    }
  }
  return fixed;
}

/**
 * After every hot update, sync once React Refresh has committed (it runs ~16 ms after the modules
 * load) and once more later, for a slow machine. `onFixed` runs when anything changed.
 */
export function installStyleSync(win: Window, onFixed: (els: Element[]) => void = () => {}): () => void {
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const run = () => {
    const fixed = syncInlineStyles(win.document);
    if (fixed.length) onFixed(fixed);
  };
  const onUpdate = () => {
    for (const ms of [40, 400]) {
      const t = setTimeout(() => {
        timers.delete(t);
        run();
      }, ms);
      timers.add(t);
    }
  };
  win.addEventListener(HOT_UPDATE_EVENT, onUpdate);
  return () => {
    win.removeEventListener(HOT_UPDATE_EVENT, onUpdate);
    for (const t of timers) clearTimeout(t);
    timers.clear();
  };
}
