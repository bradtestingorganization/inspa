/**
 * Make it real from the scene (#1085; master doc › E16 › DR-9, DR-5 "Tidy", DR-7 "5 · code"; Decisions › Drafts are
 * drawn): the daemon writes code once, from a draft's drawing. Each top-level frame is one screen and becomes one
 * component file, written as TSX (or HTML plus CSS): project components as imports, layout as flex and grid, values as
 * the project's tokens (`var(--token)`). Pure: no files; the route (`cli/src/draft-scene-api.ts`) writes them.
 *
 * - **Only the screen reaches code.** Notes, pencil marks, layers flagged canvas-only and anything outside a top-level
 *   frame never do (`isCanvasOnly`); they are listed in `left`. Hidden layers are left out too.
 * - **Tidy on every Free frame.** A Free frame's children are laid out by the blank-draft layout inference
 *   (`inferDraftLayout`: bands into columns and rows, equal tiles into a grid, gaps and padding snapped to the
 *   project's spacing tokens). A frame whose children overlap can't be tidied without changing how it looks: it is
 *   listed in `untidy`, and ships as a column in reading order unless the caller says to keep absolute positions
 *   (`allowAbsolute`). Nothing ships as absolute positions unless asked.
 * - **Off-token values are counted.** Every raw value that reaches the code (a fill, radius, gap with no token) is
 *   listed in `offToken`, so "ships with 0 off-token values" is a check, not a hope.
 * - **One way.** Scene to code, once; there is no code-to-scene round trip.
 */
import { type Layer, type Layout, type Scene, type Style, type ValueRef, isCanvasOnly, isSafeHref, ROOT } from "@inspa/protocol";
import { type DraftLayoutNode, type DraftPlacement, inferDraftLayout } from "./draft-layout.js";

export type MakeRealFormat = "tsx" | "html";

export interface MakeRealOptions {
  /** TSX (the default) or HTML plus a CSS file. */
  format?: MakeRealFormat;
  /** Keep absolute positions in Free frames Tidy can't convert, instead of a column in reading order. */
  allowAbsolute?: boolean;
  /** Only this top-level frame; default every top-level frame. */
  screen?: string;
  /** The project's tokens (`discoverTokens(root).tokens`); Tidy snaps gaps and padding to its spacing tokens. */
  tokens?: ReadonlyArray<{ name: string; value: string }>;
  /** Where the files go, relative to the project root. */
  dir?: string;
}

export interface MadeRealFile {
  /** Relative to the project root, `/` separators. */
  path: string;
  content: string;
}

export interface MadeRealScreen {
  /** The top-level frame's layer id. */
  id: string;
  /** The component's name (`NewInvoice`). */
  component: string;
  /** Its main file. */
  file: string;
}

export interface OffTokenValue {
  layer: string;
  /** `fill`, `radius`, `color`, `layout.gap`, … */
  field: string;
  value: string;
}

export interface UntidyFrame {
  frame: string;
  name: string;
  reason: string;
}

export interface MakeRealResult {
  files: MadeRealFile[];
  screens: MadeRealScreen[];
  offToken: OffTokenValue[];
  untidy: UntidyFrame[];
  /** Layers that stay on the canvas and never reached code (notes, pencil marks, canvas-only, outside a frame). */
  left: string[];
}

export class MakeRealError extends Error {}

/** The kit a draft with no repo draws from (DR-6). */
export const WIREFRAME_KIT = "@inspa/kit/wireframe";
export const MADE_REAL_DIR = "inspa/drafts";

const tokenVar = (name: string): string => `var(${name.startsWith("--") ? name : `--${name}`})`;
const isNum = (s: string) => /^-?\d+(\.\d+)?$/.test(s);
const IDENT = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

/** A screen's component name from its layer name: `New invoice` → `NewInvoice`; never empty, never a digit first. */
export function componentName(name: string | undefined, fallback: string): string {
  const words = (name ?? "")
    .replace(/[^A-Za-z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  let out = words.map((w) => w[0]!.toUpperCase() + w.slice(1)).join("");
  if (!out) out = fallback;
  if (!/^[A-Za-z]/.test(out)) out = `Screen${out}`;
  return out;
}

type Css = Record<string, string | number>;

interface Ctx {
  scene: Scene;
  opts: MakeRealOptions;
  offToken: OffTokenValue[];
  untidy: UntidyFrame[];
  /** component name → import source */
  imports: Map<string, string>;
}

/** A value as CSS; a raw one is counted as off-token. Bare numbers are px where `px` says so. */
function val(ctx: Ctx, layer: string, field: string, v: ValueRef | undefined, px = false): string | undefined {
  if (!v) return undefined;
  if ("token" in v) return tokenVar(v.token);
  ctx.offToken.push({ layer, field, value: v.value });
  return px && isNum(v.value) ? `${v.value}px` : v.value;
}

function paint(ctx: Ctx, l: Layer, s: Style | undefined): Css {
  if (!s) return {};
  const out: Css = {};
  const fill = val(ctx, l.id, "fill", s.fill);
  if (fill) out.background = fill;
  const radius = val(ctx, l.id, "radius", s.radius, true);
  if (radius) out.borderRadius = radius;
  const shadow = val(ctx, l.id, "shadow", s.shadow);
  if (shadow) out.boxShadow = shadow;
  if (s.opacity !== undefined && s.opacity !== 1) out.opacity = s.opacity;
  if (s.stroke) out.border = `${s.strokeWidth ?? 1}px solid ${val(ctx, l.id, "stroke", s.stroke)}`;
  return out;
}

/** A layer's size inside its parent's flow (flex or grid), or its place in a Free frame kept absolute. */
function size(l: Layer, absolute: boolean): Css {
  const out: Css = {};
  if (absolute) Object.assign(out, { position: "absolute", left: `${l.box.x}px`, top: `${l.box.y}px` });
  const w = l.sizing?.w ?? (l.kind === "text" ? "hug" : "fixed");
  const h = l.sizing?.h ?? (l.kind === "text" ? "hug" : "fixed");
  if (w === "fixed") out.width = `${l.box.w}px`;
  else if (w === "fill") Object.assign(out, absolute ? { width: `${l.box.w}px` } : { alignSelf: "stretch", flex: "1 1 0", minWidth: 0 });
  if (h === "fixed") out.height = `${l.box.h}px`;
  if (l.box.rotation) out.transform = `rotate(${l.box.rotation}deg)`;
  out.boxSizing = "border-box";
  return out;
}

/** A node in the output tree: an element with a style and children, or text. */
type Node =
  | { tag: string; css: Css; attrs: Record<string, string | number | boolean | undefined>; children: Node[]; component?: false }
  | { tag: string; css: Css; attrs: Record<string, unknown>; children: Node[]; component: true }
  | { text: string };

const el = (tag: string, css: Css, children: Node[] = [], attrs: Record<string, string | number | boolean | undefined> = {}): Node => ({
  tag,
  css,
  attrs,
  children,
});

const ALIGN: Record<string, string> = { start: "flex-start", center: "center", end: "flex-end", stretch: "stretch" };

/** The layout CSS for a Stack or Grid frame, with its tokens. */
function layoutCss(ctx: Ctx, l: Layer, layout: Exclude<Layout, { mode: "free" }>): Css {
  if (layout.mode === "stack") {
    const out: Css = { display: "flex", flexDirection: layout.direction };
    if (layout.wrap) out.flexWrap = "wrap";
    if (layout.align) out.alignItems = ALIGN[layout.align]!;
    const gap = val(ctx, l.id, "layout.gap", layout.gap, true);
    if (gap) out.gap = gap;
    const padding = val(ctx, l.id, "layout.padding", layout.padding, true);
    if (padding) out.padding = padding;
    return out;
  }
  const out: Css = { display: "grid", gridTemplateColumns: layout.columns };
  if (layout.rows) out.gridTemplateRows = layout.rows;
  const gap = val(ctx, l.id, "layout.gap", layout.gap, true);
  if (gap) out.gap = gap;
  return out;
}

const overlaps = (a: Layer, b: Layer): boolean =>
  a.box.x < b.box.x + b.box.w && b.box.x < a.box.x + a.box.w && a.box.y < b.box.y + b.box.h && b.box.y < a.box.y + a.box.h;

/** Tidy (DR-5): a Free frame's children as a flex and grid tree, or `untidy` when they overlap. */
function tidy(ctx: Ctx, frame: Layer, kids: Layer[]): Node[] | { css: Css; nodes: Node[] } {
  const clash = kids.some((a, i) => kids.slice(i + 1).some((b) => overlaps(a, b)));
  if (clash) {
    ctx.untidy.push({ frame: frame.id, name: frame.name ?? frame.id, reason: "Some layers overlap, so no stack or grid keeps it looking the same." });
    if (ctx.opts.allowAbsolute) return { css: { position: "relative" }, nodes: kids.map((k) => layerNode(ctx, k, true)) };
  }
  const placements: DraftPlacement[] = kids.map((k) => ({
    id: k.id,
    component: k.id,
    importPath: "",
    x: k.box.x,
    y: k.box.y,
    width: k.box.w,
    height: k.box.h,
  }));
  const { root, offToken } = inferDraftLayout(placements, ctx.opts.tokens ?? []);
  // A space with no spacing token is left out of the tree: say so, as a raw gap the designer can fix.
  for (const o of offToken) ctx.offToken.push({ layer: frame.id, field: `layout.${o.property}`, value: `${o.px}px` });
  const byId = new Map(kids.map((k) => [k.id, k]));
  const walk = (n: DraftLayoutNode): Node => {
    if (n.kind === "item") return layerNode(ctx, byId.get(n.placement.id)!, false);
    const css: Css =
      n.kind === "grid"
        ? { display: "grid", gridTemplateColumns: `repeat(${n.columns}, minmax(0, 1fr))` }
        : { display: "flex", flexDirection: n.direction, alignItems: ALIGN[n.align]! };
    if (n.gap) css.gap = tokenVar(n.gap);
    if (n.padding) css.padding = tokenVar(n.padding);
    return el("div", css, n.children.map(walk));
  };
  const top = walk(root);
  if ("tag" in top && top.tag === "div" && !("component" in top && top.component) && root.kind !== "item") return { css: top.css, nodes: top.children };
  return [top];
}

/** The code-bound children of a layer, back to front. */
const kidsOf = (ctx: Ctx, id: string): Layer[] =>
  (ctx.scene.children[id] ?? []).map((c) => ctx.scene.layers[c]!).filter((l) => l && !l.hidden && !isCanvasOnly(ctx.scene, l.id));

function frameNode(ctx: Ctx, l: Extract<Layer, { kind: "frame" }>, absolute: boolean, top: boolean): Node {
  const css: Css = { ...size(l, absolute), ...paint(ctx, l, l.style) };
  if (top) {
    // A screen fills its route's width up to the size it was drawn at.
    delete css.width;
    delete css.height;
    Object.assign(css, { width: "100%", maxWidth: `${l.box.w}px`, minHeight: `${l.box.h}px` });
  }
  if (l.clip) css.overflow = "hidden";
  const kids = kidsOf(ctx, l.id);
  if (l.layout && l.layout.mode !== "free") {
    return el(
      "div",
      { ...css, ...layoutCss(ctx, l, l.layout) },
      kids.map((k) => layerNode(ctx, k, false)),
      { "data-layer": l.name },
    );
  }
  const t = tidy(ctx, l, kids);
  if (Array.isArray(t)) return el("div", { ...css, display: "flex", flexDirection: "column" }, t, { "data-layer": l.name });
  return el("div", { ...css, ...t.css }, t.nodes, { "data-layer": l.name });
}

function textNode(ctx: Ctx, l: Extract<Layer, { kind: "text" }>, absolute: boolean): Node {
  const css: Css = { ...size(l, absolute), ...paint(ctx, l, l.style), margin: 0 };
  const color = val(ctx, l.id, "color", l.color);
  if (color) css.color = color;
  const font = val(ctx, l.id, "typeStyle", l.typeStyle);
  if (font) css.font = font;
  if (l.bold) css.fontWeight = 700;
  if (l.italic) css.fontStyle = "italic";
  if (l.underline) css.textDecoration = "underline";
  if (l.align) css.textAlign = l.align;
  const List = l.listStyle === "number" ? "ol" : l.listStyle === "bullet" ? "ul" : null;
  const words: Node[] = List
    ? [
        el(
          List,
          { margin: 0, paddingLeft: "1.25em" },
          l.text.split("\n").map((t) => el("li", {}, [{ text: t }])),
        ),
      ]
    : [{ text: l.text }];
  const href = l.href && isSafeHref(l.href) ? l.href : undefined;
  const body = href ? [el("a", { color: "inherit", textDecoration: "inherit" }, words, { href })] : words;
  return el(List ? "div" : "p", css, body);
}

const SAFE_SRC = /^(https?:\/\/|\.{0,2}\/(?!\/)|data:image\/(png|jpe?g|gif|webp);)/i;

function layerNode(ctx: Ctx, l: Layer, absolute: boolean): Node {
  switch (l.kind) {
    case "frame":
      return frameNode(ctx, l, absolute, false);
    case "text":
      return textNode(ctx, l, absolute);
    case "rect":
      return el("div", { ...size(l, absolute), ...paint(ctx, l, l.style) }, [], { "data-layer": l.name });
    case "ellipse":
      return el("div", { ...size(l, absolute), ...paint(ctx, l, l.style), borderRadius: "50%" }, [], { "data-layer": l.name });
    case "image":
      return el("img", { ...size(l, absolute), ...paint(ctx, l, l.style), objectFit: "cover" }, [], {
        src: SAFE_SRC.test(l.src) ? l.src : undefined,
        alt: l.alt ?? "",
      });
    case "path":
    case "line":
    case "arrow": {
      const stroke = val(ctx, l.id, "stroke", l.style?.stroke) ?? "currentColor";
      const fill = l.kind === "path" ? (val(ctx, l.id, "fill", l.style?.fill) ?? "none") : "none";
      const width = l.style?.strokeWidth ?? 1.5;
      const d = l.kind === "path" ? l.d : `M${l.points[0][0]} ${l.points[0][1]}L${l.points[1][0]} ${l.points[1][1]}`;
      const shape = el("path", {}, [], { d, fill, stroke, strokeWidth: width, strokeLinecap: "round" });
      return el("svg", size(l, absolute), [shape], { viewBox: `0 0 ${l.box.w} ${l.box.h}`, "aria-hidden": "true" });
    }
    case "component": {
      if (!IDENT.test(l.component)) throw new MakeRealError(`${JSON.stringify(l.component)} isn't a component name.`);
      ctx.imports.set(l.component, l.from ?? WIREFRAME_KIT);
      const sized = l.sizing && (l.sizing.w !== "hug" || l.sizing.h !== "hug");
      return {
        tag: l.component,
        css: sized ? size(l, absolute) : absolute ? { position: "absolute", left: `${l.box.x}px`, top: `${l.box.y}px` } : {},
        attrs: l.props ?? {},
        children: [],
        component: true,
      };
    }
    default:
      // Notes and pencil marks are canvas-only; kidsOf never hands them here.
      return { text: "" };
  }
}

// ── Writers ──────────────────────────────────────────────────────────────────────────────────────────────────────

const kebab = (k: string) => k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

const jsxValue = (v: unknown): string => (typeof v === "string" ? `{${JSON.stringify(v)}}` : `{${JSON.stringify(v)}}`);

function jsxStyle(css: Css): string {
  const entries = Object.entries(css);
  if (!entries.length) return "";
  return ` style={{ ${entries.map(([k, v]) => `${k}: ${typeof v === "number" ? v : JSON.stringify(v)}`).join(", ")} }}`;
}

const ATTR_NAME = /^[A-Za-z_][A-Za-z0-9_-]*$/;

function toJsx(n: Node, depth: number): string {
  const pad = "  ".repeat(depth);
  if ("text" in n) return n.text ? `${pad}{${JSON.stringify(n.text)}}` : "";
  const attrs = Object.entries(n.attrs)
    .filter(([k, v]) => v !== undefined && ATTR_NAME.test(k))
    .map(([k, v]) => (v === true ? ` ${k}` : ` ${k}=${jsxValue(v)}`))
    .join("");
  const open = `${pad}<${n.tag}${attrs}${jsxStyle(n.css)}`;
  const kids = n.children.map((c) => toJsx(c, depth + 1)).filter(Boolean);
  if (!kids.length) return `${open} />`;
  return `${open}>\n${kids.join("\n")}\n${pad}</${n.tag}>`;
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function cssText(css: Css): string {
  return Object.entries(css)
    .map(([k, v]) => `${kebab(k)}: ${typeof v === "number" && !["opacity", "fontWeight", "flex"].includes(k) ? `${v}px` : v};`)
    .join(" ");
}

function toHtml(n: Node, depth: number, rules: string[], cls: string): string {
  const pad = "  ".repeat(depth);
  if ("text" in n) return n.text ? `${pad}${esc(n.text)}` : "";
  const name = `${cls}-${rules.length}`;
  const css = cssText(n.css);
  if (css) rules.push(`.${name} { ${css} }`);
  const tag = n.component ? "div" : n.tag;
  const attrs = n.component
    ? ` data-component="${esc(n.tag)}"`
    : Object.entries(n.attrs)
        .filter(([k, v]) => v !== undefined && ATTR_NAME.test(k))
        .map(([k, v]) => ` ${kebab(k)}="${esc(String(v))}"`)
        .join("");
  const label = n.component ? String((n.attrs as Record<string, unknown>).label ?? (n.attrs as Record<string, unknown>).children ?? n.tag) : "";
  const open = `${pad}<${tag}${css ? ` class="${name}"` : ""}${attrs}>`;
  if (["img"].includes(tag)) return open;
  const kids = n.children.map((c) => toHtml(c, depth + 1, rules, cls)).filter(Boolean);
  if (label) kids.push(`${pad}  ${esc(label)}`);
  if (!kids.length) return `${open}</${tag}>`;
  return `${open}\n${kids.join("\n")}\n${pad}</${tag}>`;
}

/** An import path from the made-real file to a component's source (`src/components/Button.tsx` → `../../src/components/Button`). */
function importFrom(dir: string, from: string): string {
  if (!from.startsWith(".") && !from.startsWith("/") && !/\.(tsx?|jsx?)$/.test(from)) return from; // a package or alias
  const target = from.replace(/^\.?\//, "").replace(/\.(tsx?|jsx?)$/, "");
  const up = dir
    .split("/")
    .filter(Boolean)
    .map(() => "..");
  return [...up, target].join("/");
}

/**
 * The code for a draft's drawing: one file per top-level frame (or the one `screen`), with what Tidy couldn't
 * convert, every off-token value, and the layers that stayed on the canvas. Throws {@link MakeRealError} when there is
 * no screen to make real.
 */
export function makeRealFromScene(scene: Scene, opts: MakeRealOptions = {}): MakeRealResult {
  const format = opts.format ?? "tsx";
  const dir = (opts.dir ?? MADE_REAL_DIR).replace(/\/+$/, "");
  const left = Object.keys(scene.layers).filter((id) => isCanvasOnly(scene, id));
  let tops = (scene.children[ROOT] ?? [])
    .map((id) => scene.layers[id]!)
    .filter((l): l is Extract<Layer, { kind: "frame" }> => l?.kind === "frame" && !l.hidden && !isCanvasOnly(scene, l.id));
  if (opts.screen !== undefined) tops = tops.filter((l) => l.id === opts.screen);
  if (!tops.length) throw new MakeRealError(opts.screen ? "That frame isn't a screen on this drawing." : "Nothing to make real yet: draw a frame first.");

  const result: MakeRealResult = { files: [], screens: [], offToken: [], untidy: [], left };
  const used = new Set<string>();
  for (const frame of tops) {
    let name = componentName(frame.name, "Screen");
    for (let i = 2; used.has(name); i++) name = `${componentName(frame.name, "Screen")}${i}`;
    used.add(name);
    const ctx: Ctx = { scene, opts, offToken: result.offToken, untidy: result.untidy, imports: new Map() };
    const tree = frameNode(ctx, frame, false, true);
    const header = `Made real by inspa from the drawn frame "${frame.name ?? frame.id}" (E16 › DR-9). From here it is code: edit it as code.`;
    if (format === "tsx") {
      const bySource = new Map<string, string[]>();
      for (const [c, from] of [...ctx.imports].sort(([a], [b]) => (a < b ? -1 : 1))) {
        const src = importFrom(dir, from);
        bySource.set(src, [...(bySource.get(src) ?? []), c]);
      }
      const imports = [...bySource].map(([src, names]) => `import { ${names.join(", ")} } from ${JSON.stringify(src)};`);
      const file = `${dir}/${name}.tsx`;
      const content = [
        `// ${header}`,
        ...imports,
        ...(imports.length ? [""] : []),
        `export default function ${name}() {`,
        "  return (",
        toJsx(tree, 2),
        "  );",
        "}",
        "",
      ].join("\n");
      result.files.push({ path: file, content });
      result.screens.push({ id: frame.id, component: name, file });
    } else {
      const rules: string[] = [];
      const cls = kebab(name).replace(/^-/, "");
      const body = toHtml(tree, 1, rules, cls);
      const file = `${dir}/${name}.html`;
      result.files.push({
        path: file,
        content: `<!-- ${esc(header)} -->\n<link rel="stylesheet" href="./${name}.css">\n<template data-screen="${esc(name)}">\n${body}\n</template>\n`,
      });
      result.files.push({ path: `${dir}/${name}.css`, content: `/* ${header} */\n${rules.join("\n")}\n` });
      result.screens.push({ id: frame.id, component: name, file });
    }
  }
  return result;
}
