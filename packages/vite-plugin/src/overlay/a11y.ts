/**
 * Accessibility facts about an element (#281), read in the app by the overlay:
 * the colours behind it, its text size, accessible name, role and whether Tab
 * reaches it; plus the page's tab order for the Focus order view. Raw facts
 * only: the contrast math lives in `@inspa/core/contrast` (the UI runs it).
 *
 * The accessible name is a simplified accname computation (aria-labelledby,
 * aria-label, `<label>`, alt, contents, title, placeholder), good enough to
 * tell "has a name" from "missing label"; it is not a full screen-reader model.
 */
import type { A11yFacts } from "./protocol.js";

/** Elements are never numbered or inspected inside the overlay's own layer. */
const OVERLAY_SELECTOR = "[data-inspa-overlay]";

/** At most this many ancestors are walked for the background. */
const MAX_BACKGROUND_DEPTH = 40;

const collapse = (s: string | null | undefined) => (s ?? "").replace(/\s+/g, " ").trim();

function alphaZero(color: string): boolean {
  const v = color.trim().toLowerCase();
  if (v === "transparent") return true;
  const m = /^rgba?\(([^()]*)\)$/.exec(v);
  if (!m) return false;
  const parts = m[1]!.split(/[\s,/]+/).filter(Boolean);
  if (parts.length < 4) return false;
  const a = parts[3]!.endsWith("%") ? parseFloat(parts[3]!) / 100 : parseFloat(parts[3]!);
  return a === 0;
}

function opaqueColor(color: string): boolean {
  const v = color.trim().toLowerCase();
  if (/^#([0-9a-f]{3}|[0-9a-f]{6})$/.test(v)) return true;
  const m = /^rgba?\(([^()]*)\)$/.exec(v);
  if (!m) return false;
  const parts = m[1]!.split(/[\s,/]+/).filter(Boolean);
  if (parts.length < 4) return true;
  const a = parts[3]!.endsWith("%") ? parseFloat(parts[3]!) / 100 : parseFloat(parts[3]!);
  return a >= 1;
}

/** `background-color` of `el` and its ancestors, innermost first, up to (and including) the first opaque one. */
export function backgroundLayers(el: Element, win: Window): { layers: string[]; image: boolean } {
  const layers: string[] = [];
  let image = false;
  let node: Element | null = el;
  for (let depth = 0; node && depth < MAX_BACKGROUND_DEPTH; depth++, node = node.parentElement) {
    const cs = win.getComputedStyle(node);
    const bg = cs.getPropertyValue("background-color").trim();
    const img = cs.getPropertyValue("background-image").trim();
    if (img && img !== "none") image = true;
    if (bg && !alphaZero(bg)) {
      layers.push(bg);
      if (opaqueColor(bg)) break;
    }
  }
  return { layers, image };
}

const INPUT_ROLES: Record<string, string> = {
  button: "button",
  submit: "button",
  reset: "button",
  image: "button",
  checkbox: "checkbox",
  radio: "radio",
  range: "slider",
  number: "spinbutton",
  search: "searchbox",
  email: "textbox",
  tel: "textbox",
  text: "textbox",
  url: "textbox",
  password: "textbox",
};

const TAG_ROLES: Record<string, string> = {
  button: "button",
  select: "combobox",
  textarea: "textbox",
  img: "img",
  nav: "navigation",
  main: "main",
  aside: "complementary",
  header: "banner",
  footer: "contentinfo",
  form: "form",
  ul: "list",
  ol: "list",
  li: "listitem",
  table: "table",
  thead: "rowgroup",
  tbody: "rowgroup",
  tr: "row",
  th: "columnheader",
  td: "cell",
  h1: "heading",
  h2: "heading",
  h3: "heading",
  h4: "heading",
  h5: "heading",
  h6: "heading",
  dialog: "dialog",
  p: "paragraph",
  hr: "separator",
  progress: "progressbar",
  label: "generic",
};

/** The element's ARIA role: its `role` attribute (first token), else the one its tag implies, else `generic`. */
export function roleOf(el: Element): string {
  const explicit = collapse(el.getAttribute("role")).split(" ")[0];
  if (explicit) return explicit;
  const tag = el.tagName.toLowerCase();
  if (tag === "a" || tag === "area") return el.hasAttribute("href") ? "link" : "generic";
  if (tag === "input") {
    const type = (el.getAttribute("type") ?? "text").toLowerCase();
    if (type === "hidden") return "none";
    return INPUT_ROLES[type] ?? "textbox";
  }
  if (tag === "img") return el.getAttribute("alt") === "" ? "presentation" : "img";
  if (tag === "section") return el.hasAttribute("aria-label") || el.hasAttribute("aria-labelledby") ? "region" : "generic";
  return TAG_ROLES[tag] ?? "generic";
}

/** Roles whose name comes from their contents (accname "name from content"). */
const NAME_FROM_CONTENT = new Set([
  "button",
  "link",
  "heading",
  "cell",
  "columnheader",
  "rowheader",
  "row",
  "listitem",
  "menuitem",
  "option",
  "tab",
  "checkbox",
  "radio",
  "switch",
  "tooltip",
  "treeitem",
]);

/** Roles (or tags) that need a name: interactive controls and images. */
const NEEDS_NAME = new Set([
  "button",
  "link",
  "textbox",
  "searchbox",
  "combobox",
  "checkbox",
  "radio",
  "slider",
  "spinbutton",
  "switch",
  "img",
  "menuitem",
  "tab",
]);

/** Text of `el` as a name: text nodes plus `alt` of images inside, hidden subtrees skipped. */
function contentText(el: Element, win: Window, depth = 0): string {
  if (depth > 20) return "";
  let out = "";
  for (const child of Array.from(el.childNodes)) {
    if (child.nodeType === 3) out += child.textContent ?? "";
    else if (child.nodeType === 1) {
      const c = child as Element;
      if (c.matches(OVERLAY_SELECTOR) || c.getAttribute("aria-hidden") === "true") continue;
      if (c.tagName.toLowerCase() === "img") {
        out += ` ${c.getAttribute("alt") ?? ""} `;
        continue;
      }
      const label = c.getAttribute("aria-label");
      out += ` ${label !== null && collapse(label) ? label : contentText(c, win, depth + 1)} `;
    }
  }
  return out;
}

function labelsOf(el: Element): string {
  const doc = el.ownerDocument;
  const parts: string[] = [];
  const id = el.getAttribute("id");
  if (id && doc) {
    for (const l of Array.from(doc.querySelectorAll("label"))) if (l.getAttribute("for") === id) parts.push(l.textContent ?? "");
  }
  const wrap = el.closest("label");
  if (wrap) parts.push(wrap.textContent ?? "");
  return collapse(parts.join(" "));
}

/** The element's accessible name and where it came from (simplified accname). */
export function accessibleName(el: Element, win: Window): { name: string; from: string } {
  const doc = el.ownerDocument;
  const labelledby = collapse(el.getAttribute("aria-labelledby"));
  if (labelledby && doc) {
    const text = collapse(
      labelledby
        .split(" ")
        .map((id) => doc.getElementById(id)?.textContent ?? "")
        .join(" "),
    );
    if (text) return { name: text, from: "aria-labelledby" };
  }
  const aria = collapse(el.getAttribute("aria-label"));
  if (aria) return { name: aria, from: "aria-label" };
  const tag = el.tagName.toLowerCase();
  const type = (el.getAttribute("type") ?? "").toLowerCase();
  if (tag === "input" && ["button", "submit", "reset"].includes(type)) {
    const v = collapse(el.getAttribute("value")) || (type === "submit" ? "Submit" : type === "reset" ? "Reset" : "");
    if (v) return { name: v, from: "contents" };
  }
  if (tag === "input" || tag === "select" || tag === "textarea") {
    const l = labelsOf(el);
    if (l) return { name: l, from: "label" };
  }
  if (tag === "img" || (tag === "input" && type === "image")) {
    const alt = collapse(el.getAttribute("alt"));
    if (alt) return { name: alt, from: "alt" };
  }
  if (NAME_FROM_CONTENT.has(roleOf(el))) {
    const text = collapse(contentText(el, win));
    if (text) return { name: text.slice(0, 200), from: "contents" };
  }
  const title = collapse(el.getAttribute("title"));
  if (title) return { name: title, from: "title" };
  const placeholder = collapse(el.getAttribute("placeholder"));
  if (placeholder && (tag === "input" || tag === "textarea")) return { name: placeholder, from: "placeholder" };
  return { name: "", from: "none" };
}

/** Rendered: not `display: none` / `visibility: hidden` and has a box (jsdom/happy-dom have no layout: skipped there). */
function rendered(el: Element, win: Window): boolean {
  for (let n: Element | null = el; n; n = n.parentElement) {
    const cs = win.getComputedStyle(n);
    if (cs.display === "none") return false;
    if (n === el && (cs.visibility === "hidden" || cs.visibility === "collapse")) return false;
    if (n.hasAttribute("hidden")) return false;
  }
  return true;
}

const NATIVE_FOCUSABLE = /^(button|input|select|textarea|iframe|summary)$/;

function tabIndexOf(el: Element): number {
  const raw = el.getAttribute("tabindex");
  if (raw !== null && /^-?\d+$/.test(raw.trim())) return parseInt(raw, 10);
  const tag = el.tagName.toLowerCase();
  if ((tag === "a" || tag === "area") && el.hasAttribute("href")) return 0;
  if (NATIVE_FOCUSABLE.test(tag)) return tag === "input" && (el.getAttribute("type") ?? "").toLowerCase() === "hidden" ? -1 : 0;
  if ((el as HTMLElement).isContentEditable || el.getAttribute("contenteditable") === "true") return 0;
  return -1;
}

/** Reachable with Tab: a non-negative tab index, not disabled, not inert, rendered. */
export function isTabbable(el: Element, win: Window): boolean {
  if (tabIndexOf(el) < 0) return false;
  if ((el as HTMLButtonElement).disabled === true || el.hasAttribute("disabled")) return false;
  if (el.closest("[inert]")) return false;
  if (el.closest(OVERLAY_SELECTOR)) return false;
  return rendered(el, win);
}

const CANDIDATES = "a[href], area[href], button, input, select, textarea, iframe, summary, [tabindex], [contenteditable]";

/**
 * The page's keyboard-focusable elements in Tab order: positive `tabindex`
 * first (ascending, document order among equals), then everything else in
 * document order. The overlay's own controls are skipped.
 */
export function tabOrder(doc: Document, win: Window): Element[] {
  const all = Array.from(doc.querySelectorAll(CANDIDATES)).filter((el) => isTabbable(el, win));
  const positive = all
    .map((el, i) => ({ el, i, t: tabIndexOf(el) }))
    .filter((x) => x.t > 0)
    .sort((a, b) => a.t - b.t || a.i - b.i)
    .map((x) => x.el);
  return [...positive, ...all.filter((el) => tabIndexOf(el) === 0)];
}

/** Everything `inspa:a11y` reports about one element. */
export function readA11yFacts(el: Element, win: Window): A11yFacts {
  const cs = win.getComputedStyle(el);
  const { layers, image } = backgroundLayers(el, win);
  const role = roleOf(el);
  const { name, from } = accessibleName(el, win);
  const tag = el.tagName.toLowerCase();
  const needsName = NEEDS_NAME.has(role) || tag === "button" || tag === "input" || tag === "select" || tag === "textarea";
  return {
    color: cs.getPropertyValue("color").trim(),
    backgrounds: layers,
    ...(image ? { backgroundImage: true } : {}),
    fontSize: cs.getPropertyValue("font-size").trim(),
    fontWeight: cs.getPropertyValue("font-weight").trim(),
    name,
    nameFrom: from,
    role,
    missingLabel: needsName && role !== "none" && role !== "presentation" && !name,
    focusable: isTabbable(el, win),
    tabIndex: tabIndexOf(el),
  };
}
