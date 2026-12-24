/**
 * A Figma frame in words for the agent: every layer that shows, its size, layout and look, with the names the design
 * gives its components and styles. Pure. What is typed in the file reaches the prompt only as quoted text.
 */

/** A paint, an effect and a node: what is read of Figma's REST answer. All of it may be missing. */
interface Paint {
  type?: string;
  visible?: boolean;
  opacity?: number;
  color?: { r: number; g: number; b: number; a?: number };
  imageRef?: string;
  scaleMode?: string;
  gradientStops?: Array<{ position: number; color: { r: number; g: number; b: number; a?: number } }>;
}
interface Effect {
  type?: string;
  visible?: boolean;
  color?: { r: number; g: number; b: number; a?: number };
  offset?: { x: number; y: number };
  radius?: number;
  spread?: number;
}
export interface FigmaNode {
  id: string;
  name: string;
  type: string;
  visible?: boolean;
  opacity?: number;
  children?: FigmaNode[];
  componentId?: string;
  componentProperties?: Record<string, { type?: string; value?: unknown }>;
  characters?: string;
  style?: {
    fontFamily?: string;
    fontWeight?: number;
    fontSize?: number;
    lineHeightPx?: number;
    letterSpacing?: number;
    textAlignHorizontal?: string;
    textCase?: string;
    textDecoration?: string;
    italic?: boolean;
  };
  styles?: Record<string, string>;
  layoutMode?: string;
  layoutWrap?: string;
  layoutPositioning?: string;
  layoutSizingHorizontal?: string;
  layoutSizingVertical?: string;
  primaryAxisAlignItems?: string;
  counterAxisAlignItems?: string;
  itemSpacing?: number;
  counterAxisSpacing?: number;
  paddingLeft?: number;
  paddingRight?: number;
  paddingTop?: number;
  paddingBottom?: number;
  absoluteBoundingBox?: { x: number; y: number; width: number; height: number } | null;
  cornerRadius?: number;
  rectangleCornerRadii?: number[];
  fills?: Paint[];
  strokes?: Paint[];
  strokeWeight?: number;
  individualStrokeWeights?: { top: number; right: number; bottom: number; left: number };
  effects?: Effect[];
}
/** One entry of `GET /v1/files/:key/nodes`. */
export interface FigmaEntry {
  document: FigmaNode;
  components?: Record<string, { name?: string; componentSetId?: string }>;
  componentSets?: Record<string, { name?: string }>;
  styles?: Record<string, { name?: string }>;
}

const shown = (n: FigmaNode) => n.visible !== false && n.opacity !== 0;
export const kidsOf = (n: FigmaNode): FigmaNode[] => (n.children ?? []).filter(shown);
const paints = (p: Paint[] | undefined) => (p ?? []).filter((x) => x.visible !== false && x.opacity !== 0);
/** The picture a layer is filled with. */
export const pictureOf = (n: FigmaNode): string | undefined => paints(n.fills).find((p) => p.type === "IMAGE")?.imageRef;

const SHAPES = new Set(["VECTOR", "BOOLEAN_OPERATION", "STAR", "REGULAR_POLYGON"]);
const PLAIN = new Set(["LINE", "ELLIPSE", "RECTANGLE"]);
/** Nothing in it but shapes. A layer with a look or a layout of its own (an icon button, a row of icons) is markup. */
const inkOnly = (n: FigmaNode): boolean => {
  if (pictureOf(n) || n.type === "TEXT") return false;
  if (SHAPES.has(n.type) || PLAIN.has(n.type)) return true;
  const laidOut = !!n.layoutMode && n.layoutMode !== "NONE";
  return !laidOut && !paints(n.fills).length && !paints(n.strokes).length && kidsOf(n).length > 0 && kidsOf(n).every(inkOnly);
};
const hasShape = (n: FigmaNode): boolean => SHAPES.has(n.type) || kidsOf(n).some(hasShape);
/** An icon or an illustration: only shapes, at least one of them drawn. It comes as one SVG. */
export const isDrawing = (n: FigmaNode): boolean => hasShape(n) && inkOnly(n);

const px = (n: number) => String(Math.round(n * 10) / 10);
const quoted = (s: string, max: number) => JSON.stringify(s.length > max ? `${s.slice(0, max)}…` : s);

type Rgba = NonNullable<Paint["color"]>;
function colour({ r, g, b, a = 1 }: Rgba, opacity = 1): string {
  const two = (v: number) =>
    Math.round(Math.min(1, Math.max(0, v)) * 255)
      .toString(16)
      .padStart(2, "0");
  const alpha = a * opacity;
  return `#${two(r)}${two(g)}${two(b)}${alpha < 0.995 ? two(alpha) : ""}`;
}
function paint(p: Paint): string | undefined {
  if (p.type === "SOLID" && p.color) return colour(p.color, p.opacity);
  if (p.type?.startsWith("GRADIENT_") && p.gradientStops?.length) {
    const kind = p.type.slice("GRADIENT_".length).toLowerCase();
    return `${kind} gradient ${p.gradientStops.map((s) => `${colour(s.color, p.opacity)} ${Math.round(s.position * 100)}%`).join(", ")}`;
  }
  return undefined;
}
const ALIGN: Record<string, string> = { MIN: "start", CENTER: "center", MAX: "end", SPACE_BETWEEN: "space-between", BASELINE: "baseline" };

function layout(n: FigmaNode): string[] {
  const out: string[] = [];
  if (n.layoutMode === "GRID") out.push("grid");
  else if (n.layoutMode === "HORIZONTAL" || n.layoutMode === "VERTICAL") {
    out.push(n.layoutMode === "HORIZONTAL" ? (n.layoutWrap === "WRAP" ? "row that wraps" : "row") : "column");
    if (n.itemSpacing && n.primaryAxisAlignItems !== "SPACE_BETWEEN") out.push(`gap ${px(n.itemSpacing)}`);
    if (n.layoutWrap === "WRAP" && n.counterAxisSpacing) out.push(`row gap ${px(n.counterAxisSpacing)}`);
    const main = ALIGN[n.primaryAxisAlignItems ?? "MIN"];
    const cross = ALIGN[n.counterAxisAlignItems ?? "MIN"];
    if (main && main !== "start") out.push(`justify ${main}`);
    if (cross && cross !== "start") out.push(`align ${cross}`);
  }
  const pad = [n.paddingTop ?? 0, n.paddingRight ?? 0, n.paddingBottom ?? 0, n.paddingLeft ?? 0];
  if (pad.some(Boolean)) {
    const [t, r, b, l] = pad.map(px);
    out.push(`padding ${t === b && r === l ? (t === r ? t : `${t} ${r}`) : `${t} ${r} ${b} ${l}`}`);
  }
  return out;
}

/** What one layer looks like, after its name. `file`: the picture or drawing it is. */
function facts(n: FigmaNode, entry: FigmaEntry, file: string | undefined): string[] {
  const styled = (...keys: string[]) => {
    const name = keys.map((k) => entry.styles?.[n.styles?.[k] ?? ""]?.name).find(Boolean);
    return name ? ` (style ${quoted(name, 60)})` : "";
  };
  const out: string[] = [];
  if (n.layoutSizingHorizontal === "FILL") out.push("fills the width");
  if (n.layoutSizingVertical === "FILL") out.push("fills the height");
  out.push(...layout(n));
  if (file) out.push(`file ${file}`);
  if (isDrawing(n)) return out;
  const fill = paints(n.fills).map(paint).filter(Boolean);
  if (n.type === "TEXT") {
    const s = n.style ?? {};
    const font = [s.fontFamily, s.fontSize && `${px(s.fontSize)}${s.lineHeightPx ? `/${px(s.lineHeightPx)}` : ""}`, s.fontWeight, s.italic && "italic"];
    out.push(`${font.filter(Boolean).join(" ")}${styled("text")}`);
    if (s.letterSpacing) out.push(`letter spacing ${px(s.letterSpacing)}`);
    if (s.textAlignHorizontal && s.textAlignHorizontal !== "LEFT") out.push(s.textAlignHorizontal.toLowerCase());
    if (s.textCase === "UPPER") out.push("uppercase");
    if (s.textDecoration && s.textDecoration !== "NONE") out.push(s.textDecoration.toLowerCase());
    if (fill.length) out.push(`color ${fill.at(-1)}${styled("fill", "fills")}`);
  } else if (fill.length) out.push(`fill ${fill.join(" over ")}${styled("fill", "fills")}`);
  const line = paints(n.strokes).map(paint).find(Boolean);
  if (line && n.strokeWeight !== 0) {
    const w = n.individualStrokeWeights;
    const sides = w ? (["top", "right", "bottom", "left"] as const).filter((k) => w[k]).map((k) => `${k} ${px(w[k])}`) : [px(n.strokeWeight ?? 1)];
    if (sides.length) out.push(`border ${sides.join(", ")} ${line}${styled("stroke", "strokes")}`);
  }
  const corners = n.rectangleCornerRadii;
  if (corners?.some((c) => c !== corners[0])) out.push(`radius ${corners.map(px).join(" ")}`);
  else if (corners?.[0] || n.cornerRadius) out.push(`radius ${px(corners?.[0] ?? n.cornerRadius!)}`);
  for (const e of n.effects ?? []) {
    if (e.visible === false) continue;
    if ((e.type === "DROP_SHADOW" || e.type === "INNER_SHADOW") && e.color)
      out.push(
        `${e.type === "INNER_SHADOW" ? "inner shadow" : "shadow"} ${px(e.offset?.x ?? 0)} ${px(e.offset?.y ?? 0)} ${px(e.radius ?? 0)} ${px(e.spread ?? 0)} ${colour(e.color)}`,
      );
    else if (e.type?.endsWith("_BLUR") && e.radius) out.push(`${e.type === "BACKGROUND_BLUR" ? "background blur" : "blur"} ${px(e.radius)}`);
  }
  if (n.opacity !== undefined && n.opacity < 0.995) out.push(`opacity ${Math.round(n.opacity * 100)}%`);
  return out;
}

function kindOf(n: FigmaNode, entry: FigmaEntry, file: string | undefined): string {
  if (n.type === "INSTANCE") {
    const main = entry.components?.[n.componentId ?? ""];
    const name = entry.componentSets?.[main?.componentSetId ?? ""]?.name ?? main?.name;
    // "Label#12:3" is how Figma keeps two properties of one name apart.
    const props = Object.entries(n.componentProperties ?? {}).flatMap(([k, v]) =>
      v.type !== "INSTANCE_SWAP" && ["string", "boolean"].includes(typeof v.value) ? [`${k.split("#")[0]}=${String(v.value)}`] : [],
    );
    return `component${name ? ` ${quoted(name, 80)}` : ""}${props.length ? ` ${quoted(props.join(", "), 200)}` : ""}`;
  }
  if (n.type === "TEXT") return "text";
  if (file) return isDrawing(n) ? "drawing" : "picture";
  if (n.type === "ELLIPSE") return "circle";
  return kidsOf(n).length ? "group" : "box";
}

/** At most this many characters: a big screen loses its innermost layers first. */
export const OUTLINE_MAX = 30_000;

/** The frame, one line a layer, inner layers under theirs. `files`: the picture or drawing a layer is, by its id. */
export function figmaOutline(entry: FigmaEntry, files: ReadonlyMap<string, string>, max = OUTLINE_MAX): string {
  const lines: Array<{ depth: number; text: string }> = [];
  const walk = (n: FigmaNode, depth: number, parent?: FigmaNode) => {
    const box = n.absoluteBoundingBox;
    const file = files.get(n.id);
    // Where a layer is matters only when no layout puts it there.
    const free = parent && (!parent.layoutMode || parent.layoutMode === "NONE" || n.layoutPositioning === "ABSOLUTE");
    const from = parent?.absoluteBoundingBox;
    const size = box ? `, ${px(box.width)} × ${px(box.height)}${free && from ? ` at ${px(box.x - from.x)}, ${px(box.y - from.y)}` : ""}` : "";
    const said = n.type === "TEXT" && n.characters ? ` ${quoted(n.characters, 600)}` : "";
    // A text layer is named after its words unless someone renamed it.
    const name = said && n.characters!.startsWith(n.name.slice(0, 20)) ? "" : `${quoted(n.name, 80)} `;
    const look = facts(n, entry, file);
    lines.push({ depth, text: `${"  ".repeat(depth)}- ${name}(${kindOf(n, entry, file)}${size})${look.length ? `: ${look.join("; ")}` : ""}${said}` });
    if (!isDrawing(n)) for (const k of kidsOf(n)) walk(k, depth + 1, n);
  };
  walk(entry.document, 0);
  const deepest = Math.max(...lines.map((l) => l.depth));
  for (let keep = deepest; ; keep--) {
    const kept = lines.filter((l) => l.depth <= keep).map((l) => l.text);
    const text = kept.join("\n");
    if (text.length <= max || keep === 0) {
      if (text.length > max) return `${text.slice(0, max)}…`;
      return keep < deepest ? `${text}\n(The innermost layers are left out: ${lines.length - kept.length} of ${lines.length}. The picture shows them.)` : text;
    }
  }
}
