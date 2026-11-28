/**
 * The element bar (in-place editing, as in Claude Design): which kind of element is selected, which quick
 * options its bar offers, the change each option makes and where the bar sits over the frame. Pure, so it
 * is unit-tested without React; ElementBar.tsx draws it.
 *
 * Every change here is the Design tab's own: a token step (`stepValue`, the Inspector's −/+ and the
 * keyboard nudge) or a token pick (`tokenChange`), handed to the same `onPick` the Design tab's chips
 * use, so it applies at once as a direct edit and lands in Changes / undo.
 */
import { matchToken, stepValue, tokenChange, tokensFor, type FieldKind } from "./inspectorModel.js";
import type { IconName } from "./icons.js";
import type { StyleChange } from "./protocol.js";
import type { Token } from "./tokens.js";

export type ElementKind = "text" | "container" | "image" | "component";

/** What the bar needs to know about the selected element. */
export interface BarElement {
  tag: string;
  /** The nearest React component (`data-inspa-component`). */
  component: string;
  /** The component's call site, when the element is an instance of a shared component (`<Button>`). */
  usage?: string;
  /** The element's text, whitespace collapsed. */
  text: string;
}

const IMAGE_TAGS = new Set(["img", "image", "svg", "picture"]);
const TEXT_TAGS = new Set([
  "h1", "h2", "h3", "h4", "h5", "h6", "p", "span", "label", "a", "button", "li", "strong", "em", "b", "i", "u", "s",
  "small", "mark", "blockquote", "q", "cite", "figcaption", "caption", "td", "th", "dt", "dd", "code", "pre", "kbd",
  "legend", "summary", "time", "abbr", "sub", "sup", "del", "ins", "option",
]);
const CONTAINER_TAGS = new Set([
  "div", "section", "aside", "main", "header", "footer", "nav", "article", "form", "fieldset", "ul", "ol", "dl",
  "table", "thead", "tbody", "tfoot", "tr", "details", "dialog", "figure", "body",
]);

const isFlex = (display: string | undefined) => /(^|-)flex$/.test((display ?? "").trim());
const isGrid = (display: string | undefined) => /(^|-)grid$/.test((display ?? "").trim());

/**
 * The kind of element, for its bar. An image (an `<img>`, `<svg>`, `<picture>`, or a box painted with a
 * `url()` background) wins; then an instance of a shared component (it has a call site); then text (a text
 * tag with text, or any other element with text that is not a layout box); everything else is a container.
 */
export function elementKind(el: BarElement, computed: Readonly<Record<string, string>> | null | undefined): ElementKind {
  const tag = el.tag.toLowerCase();
  if (IMAGE_TAGS.has(tag) || /url\(/.test(computed?.["background-image"] ?? "")) return "image";
  if (el.usage) return "component";
  const text = (el.text ?? "").trim();
  if (TEXT_TAGS.has(tag) && text) return "text";
  const display = computed?.display;
  if (isFlex(display) || isGrid(display) || CONTAINER_TAGS.has(tag)) return "container";
  return text ? "text" : "container";
}

/** One option of the bar, in the order the bar shows them. */
export type BarOption =
  | "edit-text"
  | "font-size"
  | "weight"
  | "color"
  | "align"
  | "padding"
  | "gap"
  | "radius"
  | "fill"
  | "direction"
  | "replace-image"
  | "fit"
  | "props"
  | "go-to-component"
  | "edit-component";

/** Which of the editor's flows the bar can reach for this selection (absent: that option is left out). */
export interface BarCaps {
  /** Inline text editing (the server reads and writes text). */
  editText?: boolean;
  /** Replace image (the image picker). */
  replaceImage?: boolean;
  /** Instance props (the call site's props can be read and set). */
  props?: boolean;
  /** Go to the component (its isolated view). */
  goToComponent?: boolean;
  /** Edit the component (the component scope: edits go to its definition). */
  editComponent?: boolean;
}

/** The bar's options for an element of `kind`. Select parent and the ⋯ menu are always there, not options. */
export function barOptions(kind: ElementKind, computed: Readonly<Record<string, string>> | null | undefined, caps: BarCaps = {}): BarOption[] {
  const display = computed?.display;
  const out: Array<BarOption | false | undefined> = [];
  switch (kind) {
    case "text":
      out.push(caps.editText && "edit-text", "font-size", "weight", "color", "align");
      break;
    case "container":
      out.push("padding", (isFlex(display) || isGrid(display)) && "gap", "radius", "fill", isFlex(display) && "direction");
      break;
    case "image":
      out.push(caps.replaceImage && "replace-image", "fit", "radius");
      break;
    case "component":
      out.push(caps.props && "props", caps.goToComponent && "go-to-component", caps.editComponent && "edit-component");
      break;
  }
  return out.filter((o): o is BarOption => !!o);
}

/** The steppers: the property each one changes, the token scale it walks and the icon that names it on the bar. */
export const STEPPERS = {
  "font-size": { prop: "font-size", kind: "font-size", label: "Size", icon: "font-size", less: "Smaller text", more: "Larger text" },
  padding: { prop: "padding", kind: "spacing", label: "Padding", icon: "padding", less: "Less padding", more: "More padding" },
  gap: { prop: "gap", kind: "spacing", label: "Gap", icon: "gap", less: "Less gap", more: "More gap" },
  radius: { prop: "border-radius", kind: "radius", label: "Radius", icon: "radius", less: "Less rounded", more: "More rounded" },
} as const satisfies Record<string, { prop: string; kind: FieldKind; label: string; icon: IconName; less: string; more: string }>;
export type Stepper = keyof typeof STEPPERS;

/**
 * One token step on the element's current value, as the change the Design tab applies, or null at the end
 * of the scale (or with no tokens). The same step as the Inspector's −/+ and the keyboard nudge.
 */
export function stepChange(stepper: Stepper, computed: Readonly<Record<string, string>> | null | undefined, tokens: readonly Token[], dir: 1 | -1): StyleChange | null {
  const { prop, kind } = STEPPERS[stepper];
  const step = stepValue(kind, computed?.[prop] ?? "", tokens, dir);
  if (!step) return null;
  return { prop, value: step.value, ...(step.token ? { token: step.token } : {}) };
}

/** `--space-3` → `space-3`; the label a token gets on the bar. */
export const tokenLabel = (name: string) => name.replace(/^--/, "");

/** `space-3` → `3`, `font-size-lg` → `lg`: a stepper's short value (its group already says what it is). */
export const shortToken = (label: string) => label.replace(/^(space|spacing|radius|rounded|text|font-size|fs)-/, "");

/** What a stepper shows: the token the current value is on, else the value itself (`14px`), else `–`. */
export function stepperValue(stepper: Stepper, computed: Readonly<Record<string, string>> | null | undefined, tokens: readonly Token[]): string {
  const { prop, kind } = STEPPERS[stepper];
  const v = (computed?.[prop] ?? "").trim();
  if (!v || v === "normal") return "–";
  const t = matchToken(kind, v, tokens, { prop, ...(computed?.["font-size"] ? { fontSize: computed["font-size"] } : {}) });
  return t ? tokenLabel(t.name) : v;
}

/** The colour tokens a swatch menu offers (the project's own; aliases of other tokens are left out). */
export function colourChoices(tokens: readonly Token[], max = 12): Token[] {
  return tokensFor("color", tokens)
    .filter((t) => !/^var\(/.test(t.value.trim()))
    .slice(0, max);
}

/** The colour token the element's current `prop` colour is on, if any. */
export function currentColour(prop: "color" | "background-color", computed: Readonly<Record<string, string>> | null | undefined, tokens: readonly Token[]): Token | undefined {
  const v = computed?.[prop];
  return v ? matchToken("color", v, tokens, { prop }) : undefined;
}

/** Picking a colour token for `prop`: the Design tab's token change. */
export const colourChange = (prop: "color" | "background-color", token: string): StyleChange => tokenChange(prop, token);

export const WEIGHTS = [
  { value: "400", label: "Regular" },
  { value: "500", label: "Medium" },
  { value: "600", label: "Semibold" },
  { value: "700", label: "Bold" },
] as const;

/** `normal` → `400`, `bold` → `700`, else the value itself, trimmed. */
const weightNumber = (value: string | undefined) => {
  const v = (value ?? "").trim();
  return v === "normal" ? "400" : v === "bold" ? "700" : v;
};

/** The weight's name (`700` → `Bold`, `bold` → `Bold`), else the value itself. */
export function weightLabel(value: string | undefined): string {
  const v = (value ?? "").trim();
  return WEIGHTS.find((w) => w.value === weightNumber(v))?.label ?? (v || "Weight");
}

/** The weight as the bar shows it next to its icon: the number (`bold` → `700`), else `–`. */
export const weightShort = (value: string | undefined): string => weightNumber(value) || "–";

export const ALIGNS = [
  { value: "left", label: "Align left", icon: "text-align-left" },
  { value: "center", label: "Align centre", icon: "text-align-center" },
  { value: "right", label: "Align right", icon: "text-align-right" },
] as const;

/** The computed `text-align` as one of left / center / right (`start` is left in a left-to-right page). */
export function alignOf(computed: Readonly<Record<string, string>> | null | undefined): "left" | "center" | "right" | null {
  const v = (computed?.["text-align"] ?? "").trim();
  if (v === "start" || v === "left" || v === "justify" || v === "-webkit-left") return "left";
  if (v === "center" || v === "-webkit-center") return "center";
  if (v === "end" || v === "right" || v === "-webkit-right") return "right";
  return null;
}

/** The flex direction as row / column (`row-reverse` counts as row). */
export function directionOf(computed: Readonly<Record<string, string>> | null | undefined): "row" | "column" {
  return /^column/.test((computed?.["flex-direction"] ?? "").trim()) ? "column" : "row";
}

/** The leading chip's name: `<Button>` for a component instance, else the tag (`h1`). */
export function elementLabel(el: BarElement): string {
  return el.usage && el.component ? `<${el.component}>` : el.tag.toLowerCase();
}

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Room kept between the bar and the element, and between the bar and the frame's edge. */
export const BAR_GAP = 8;
export const BAR_MARGIN = 4;
/**
 * The overlay's own controls next to the selection, in the app's CSS pixels, that the bar keeps clear of so
 * it never covers them. Above: the selection chip with the component's name (the canvas kit's `.k-selchip`,
 * #63), 20px tall with its top 24px above the box (the overlay's `SELCHIP_ABOVE`,
 * `packages/vite-plugin/src/overlay/constants.ts`); 28 puts the bar's bottom (after `BAR_GAP`) 36px above
 * the box, 12px clear of the chip. Below: design mode's margin knobs (8px out, 6px thick); the chip never
 * goes below the box.
 */
export const OVERLAY_CLEARANCE = { above: 28, below: 12 } as const;

/**
 * Where the bar goes, in the frame box's pixels (the element's box already scaled by the zoom). Just above
 * the element and the overlay's controls there (`clear`, the strip kept free above and below), left-aligned
 * with it; below it when there is no room above; kept inside the visible area
 * (`area`, when known: 0 × 0 means not measured) so it never runs off the frame. When neither side has room
 * (an element taller than the frame) it takes the side with more room and is clamped into the area.
 * `null`: the element is out of view, so there is nothing to put a bar next to.
 */
export function placeBar(
  el: Box,
  bar: { width: number; height: number },
  area: { width: number; height: number },
  clear: { above: number; below: number } = { above: 0, below: 0 },
): { x: number; y: number; side: "above" | "below" } | null {
  const measured = area.width > 0 && area.height > 0;
  if (measured && (el.y + el.height < 0 || el.y > area.height || el.x + el.width < 0 || el.x > area.width)) return null;
  const above = el.y - clear.above - BAR_GAP - bar.height;
  const below = el.y + el.height + clear.below + BAR_GAP;
  let side: "above" | "below" = "above";
  let y = above;
  if (above < BAR_MARGIN) {
    const roomBelow = measured ? area.height - below - bar.height - BAR_MARGIN : Infinity;
    if (roomBelow >= 0 || roomBelow > above - BAR_MARGIN) {
      side = "below";
      y = below;
    }
  }
  let x = el.x;
  if (measured) {
    x = Math.min(x, area.width - bar.width - BAR_MARGIN);
    y = Math.min(y, area.height - bar.height - BAR_MARGIN);
  }
  x = Math.max(BAR_MARGIN, x);
  y = Math.max(BAR_MARGIN, y);
  return { x: Math.round(x), y: Math.round(y), side };
}

/** The element's box (in the app's CSS pixels) in the frame box's pixels at `zoom` percent. */
export function scaleBox(r: Box, zoom: number): Box {
  const s = zoom / 100;
  return { x: r.x * s, y: r.y * s, width: r.width * s, height: r.height * s };
}
