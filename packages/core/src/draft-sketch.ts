/**
 * Sketch to lo-fi draft, part 1 (#449, master doc › Product features › Explore without Figma, P0-12):
 * the designer selects sketch marks (OV-12) and notes (FR-16) and chooses "make this". This module
 * turns that selection into lo-fi draft takes built only from the project's library components,
 * plus the intent record that remembers the sketch. Pure apart from reading the project's styling
 * and tokens through `blankDraftSource`: no agent, no git, nothing written.
 *
 * The rules (also in `docs/drafts.md`, "Sketch to lo-fi draft"):
 * - Each box is one component. A note whose point sits inside a box labels it (the smallest box
 *   wins); other notes are notes on the whole sketch.
 * - The component is the library entry whose name matches a word of the label (`"Sign in button"`
 *   → `Button`), else the best fit for the box's shape: short and narrow → button, short and wide →
 *   input, a thin wide band → heading, anything else → card. Nothing outside the library is used.
 * - Arrows are a flow, not a component: one from a box to a box is kept in the intent as
 *   `Card → Button`. Freehand strokes are kept in the intent as a count.
 * - One take by default; up to {@link MAX_SKETCH_TAKES} when asked (×3). Take N uses each box's
 *   N-th best component, so the takes differ where the sketch is open to reading.
 * - The layout goes through `inferDraftLayout`, so every gap is a spacing token and the code has
 *   0 off-token values.
 *
 * {@link sketchLibrary} is the library "make this" builds from: the project's own components, as the
 * daemon discovers them. {@link sketchTakeFiles} is a draft's files, draft-relative, as an explore
 * draft (#446) stores them. Saving them on refs/inspa/explore and the "make this" action on the
 * canvas come next; see the ticket.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { componentCatalog, type CatalogComponent, type ComponentProp } from "./components.js";
import { type InspaConfig, loadConfig } from "./context.js";
import { DESIGN_DIR } from "./design-workspace.js";
import { blankDraftSource, blankDraftStyling, blankDraftTokens, type BlankDraftSource, type BlankDraftStyling } from "./draft-blank.js";
import type { IntentRecord } from "./draft-intent.js";
import { inferDraftLayout, type DraftLayout, type DraftPlacement } from "./draft-layout.js";

export interface SketchPoint {
  x: number;
  y: number;
}

/** One selected sketch mark or note, in canvas px (the same shapes as the canvas's draw marks). */
export type SketchMark =
  | { kind: "box"; x: number; y: number; w: number; h: number }
  | { kind: "arrow"; from: SketchPoint; to: SketchPoint }
  | { kind: "pen"; points: SketchPoint[] }
  | { kind: "note"; at: SketchPoint; text: string }
  /** A drawn text layer (#1795): written as text in the draft where it was drawn; inside a box it labels the box. */
  | { kind: "text"; x: number; y: number; w: number; h: number; text: string };

/** A library component the draft may use. */
export interface SketchLibraryComponent {
  /** The export name, e.g. `Button`. */
  name: string;
  /** Where the app imports it from, e.g. `@/components/Button`. */
  importPath: string;
  /** The prop that takes a box's label as text (`children`, `title`, `label`); none: the label is not passed. */
  textProp?: string;
}

/** The asked-for prompt of every sketch draft. */
export const SKETCH_DRAFT_ASKED = "make this";
/** "×3": the most takes one "make this" makes. */
export const MAX_SKETCH_TAKES = 3;

export interface SketchDraftOptions {
  /** The draft's name (`welcome`); names the component. Default `sketch`. */
  name?: string;
  /** How many takes, 1 to {@link MAX_SKETCH_TAKES}. Default 1. */
  takes?: number;
  /** Default: `blankDraftStyling(root)`. */
  styling?: BlankDraftStyling;
}

export interface SketchDraftTake {
  /** `A`, `B`, `C`. */
  letter: string;
  placements: DraftPlacement[];
  layout: DraftLayout;
  source: BlankDraftSource;
}

/** What the intent keeps of the sketch. */
export interface SketchSummary {
  boxes: number;
  /** Arrows between two boxes, as `Card → Button` (the take A components). */
  flows: string[];
  /** Notes that don't label a box, and labels take A has no text prop for, in reading order. */
  notes: string[];
  /** Freehand strokes. */
  strokes: number;
  /** Drawn texts (#1795). */
  texts?: number;
  /** Sticky notes: read as instructions, never drawn (#1795). */
  stickies?: number;
  /** How each mark was read, in reading order (#1795): `Box 1: a placeholder block 240×120, with Card`. */
  readings?: string[];
}

export interface SketchDraft {
  takes: SketchDraftTake[];
  sketch: SketchSummary;
  /** Status `sketch`; asked is "make this" plus the sketch, one take line per take. */
  intent: IntentRecord;
}

export class SketchDraftError extends Error {}

type Box = Extract<SketchMark, { kind: "box" }>;
type Text = Extract<SketchMark, { kind: "text" }>;
type Role = "button" | "input" | "heading" | "card";

/** Words in a component name that say which role it fills, most specific first. */
const ROLE_WORDS: Record<Role, readonly string[]> = {
  button: ["button", "btn", "cta", "link", "action"],
  input: ["input", "field", "search", "select", "textarea", "text"],
  heading: ["heading", "title", "header", "headline", "hero"],
  card: ["card", "tile", "panel", "box", "section", "stat", "list", "table", "image"],
};
const ROLES: readonly Role[] = ["button", "input", "heading", "card"];

const words = (text: string): string[] =>
  text
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);

const inside = (p: SketchPoint, b: Box): boolean => p.x >= b.x && p.x <= b.x + b.w && p.y >= b.y && p.y <= b.y + b.h;

/** The index of the smallest box containing `p`, or -1. */
function boxAt(p: SketchPoint, boxes: readonly Box[]): number {
  let best = -1;
  let bestArea = Infinity;
  boxes.forEach((b, i) => {
    if (inside(p, b) && b.w * b.h < bestArea) {
      best = i;
      bestArea = b.w * b.h;
    }
  });
  return best;
}

/** The role a box's shape suggests. */
function shapeRole(b: Box): Role {
  if (b.h <= 56 && b.w <= 200) return "button";
  if (b.h <= 56) return "input";
  if (b.h <= 80 && b.w >= b.h * 6) return "heading";
  return "card";
}

function roleOf(component: SketchLibraryComponent): Role | undefined {
  const ws = words(component.name);
  return ROLES.find((r) => ROLE_WORDS[r].some((w) => ws.includes(w)));
}

/**
 * The library ranked for one box: components named by the label first, then those whose role is
 * the box's shape, then the rest of the library; ties in library order.
 */
function rankFor(box: Box, label: string | undefined, library: readonly SketchLibraryComponent[]): SketchLibraryComponent[] {
  const labelWords = new Set(label ? words(label) : []);
  const shape = shapeRole(box);
  const labelRoles = new Set(ROLES.filter((r) => ROLE_WORDS[r].some((w) => labelWords.has(w))));
  const score = (c: SketchLibraryComponent): number => {
    const ws = words(c.name);
    const role = roleOf(c);
    if (ws.length > 0 && ws.every((w) => labelWords.has(w))) return 0;
    if (role && labelRoles.has(role)) return 1;
    if (role === shape) return 2;
    return 3;
  };
  return library
    .map((c, i) => ({ c, i, s: score(c) }))
    .sort((a, b) => a.s - b.s || a.i - b.i)
    .map((x) => x.c);
}

const readingOrder = (a: SketchPoint, b: SketchPoint): number => a.y - b.y || a.x - b.x;

/**
 * The lo-fi draft takes and intent for a selection of sketch marks and notes. Throws
 * {@link SketchDraftError} when the selection has no box or the library is empty.
 */
export function sketchDraft(
  root: string,
  marks: readonly SketchMark[],
  library: readonly SketchLibraryComponent[],
  options: SketchDraftOptions = {},
): SketchDraft {
  const boxes = marks.filter((m): m is Box => m.kind === "box").sort((a, b) => readingOrder(a, b));
  if (boxes.length === 0) throw new SketchDraftError("Draw at least one box to make a draft from.");
  if (library.length === 0) throw new SketchDraftError("This project has no components to build the draft from.");
  const count = Math.max(1, Math.min(MAX_SKETCH_TAKES, Math.floor(options.takes ?? 1)));
  const name = options.name ?? "sketch";
  const styling = options.styling ?? blankDraftStyling(root);
  const tokens = blankDraftTokens(root, styling);

  const labels: Array<string[]> = boxes.map(() => []);
  // Sticky notes are instructions to the draft, listed on it and never drawn (#1795, E16 DR-13).
  const loose: Array<{ at: SketchPoint; text: string }> = [];
  const noteMarks = marks.filter((m): m is Extract<SketchMark, { kind: "note" }> => m.kind === "note").sort((a, b) => readingOrder(a.at, b.at));
  const stickies = noteMarks.filter((n) => n.text.trim()).map((n) => ({ at: n.at, text: n.text.trim() }));
  loose.push(...stickies);
  // A drawn text labels the box its centre sits in; any other is text in the draft, where it was drawn.
  const texts: Text[] = [];
  const textMarks = marks.filter((m): m is Text => m.kind === "text" && !!m.text.trim()).sort((a, b) => readingOrder(a, b));
  for (const t of textMarks) {
    const into = labels[boxAt({ x: t.x + t.w / 2, y: t.y + t.h / 2 }, boxes)];
    if (into) into.push(t.text.trim());
    else texts.push(t);
  }
  const label = labels.map((ls) => (ls.length ? ls.join(" ") : undefined));
  const ranked = boxes.map((b, i) => rankFor(b, label[i], library));

  const originX = Math.min(...boxes.map((b) => b.x), ...texts.map((t) => t.x));
  const originY = Math.min(...boxes.map((b) => b.y), ...texts.map((t) => t.y));
  const takes: SketchDraftTake[] = [];
  for (let t = 0; t < count; t++) {
    const letter = String.fromCharCode(65 + t);
    const placements = boxes.map((b, i): DraftPlacement => {
      const rank = ranked[i] ?? library;
      const c = rank[t % rank.length] ?? (library[0] as SketchLibraryComponent);
      const text = label[i];
      return {
        id: `box${i + 1}`,
        component: c.name,
        importPath: c.importPath,
        ...(text && c.textProp ? { props: { [c.textProp]: text } } : {}),
        x: b.x - originX,
        y: b.y - originY,
        width: b.w,
        height: b.h,
        sketch: { kind: "box", ...(text && !c.textProp ? { label: text } : {}) },
      };
    });
    texts.forEach((m, i) =>
      placements.push({
        id: `text${i + 1}`,
        component: "Text",
        importPath: "",
        props: { children: m.text.trim() },
        x: m.x - originX,
        y: m.y - originY,
        width: m.w,
        height: m.h,
        sketch: { kind: "text" },
      }),
    );
    const layout = inferDraftLayout(placements, tokens);
    takes.push({ letter, placements, layout, source: blankDraftSource(root, layout, { name, styling, take: letter }) });
  }

  const first = takes[0]?.placements ?? [];
  // A label take A has no prop for is drawn in its box's placeholder and stays a note on the sketch, so the designer's
  // words are never dropped.
  boxes.forEach((b, i) => {
    const text = label[i];
    if (text && !first[i]?.props) loose.push({ at: { x: b.x, y: b.y }, text });
  });
  const notes = loose.sort((a, b) => readingOrder(a.at, b.at)).map((n) => n.text);
  const flows: string[] = [];
  for (const m of marks) {
    if (m.kind !== "arrow") continue;
    const from = boxAt(m.from, boxes);
    const to = boxAt(m.to, boxes);
    const a = first[from];
    const b = first[to];
    if (a && b && from !== to) flows.push(`${a.component} → ${b.component}`);
  }
  const strokes = marks.filter((m) => m.kind === "pen").length;
  const readings = [
    ...boxes.map((b, i) => {
      const p = first[i];
      const said = label[i] ? `, labelled "${oneLine(label[i]!)}"` : "";
      return `Box ${i + 1}: a placeholder block ${Math.round(b.w)}×${Math.round(b.h)}${p ? ` with ${p.component}` : ""}${said}`;
    }),
    ...texts.map((t) => `Text: "${oneLine(t.text)}", drawn as text`),
    ...stickies.map((n) => `Note: "${oneLine(n.text)}", an instruction (not drawn)`),
    ...flows.map((f) => `Arrow: ${f}, a flow (not drawn)`),
    ...(strokes ? [`${strokes} pencil ${strokes === 1 ? "stroke" : "strokes"}: kept as a reference (not drawn)`] : []),
  ];
  const sketch: SketchSummary = { boxes: boxes.length, flows, notes, strokes, texts: texts.length, stickies: stickies.length, readings };

  return {
    takes,
    sketch,
    intent: {
      draft: name,
      status: "sketch",
      references: [sketchHeadline(sketch), ...readings],
      asked: [SKETCH_DRAFT_ASKED, describeSketch(sketch)].join(": "),
      takes: takes.map((t) => ({ letter: t.letter, summary: `Lo-fi from the sketch: ${countNames(t.placements.map((p) => p.component))}` })),
      offSystem: [],
    },
  };
}

/** What "make this" over a real screen asks the agent for (FR-19 / OV-12, #775). */
export interface ScreenSketchAsk {
  /** What the intent keeps of the sketch; flows name boxes by number (`box 1 → box 2`). */
  sketch: SketchSummary;
  /** `make this: 2 boxes, notes: "filters here"`: the intent's asked line. */
  asked: string;
  /** The change to make to the screen, one line per mark, for the agent. */
  prompt: string;
}

/**
 * "Make this" with the marks drawn over a real screen (FR-19, OV-12 / FR-16, #775): no library layout, the take is the
 * screen itself, changed by the agent as the marks ask. Boxes are numbered in reading order and placed relative to
 * the sketch's top-left corner (where on the screen the sketch sits is not sent yet, #560); a note inside a box labels it, other notes are notes on the whole sketch; arrows
 * between two boxes are a flow. Throws {@link SketchDraftError} when the selection has no box.
 */
export function screenSketchAsk(marks: readonly SketchMark[]): ScreenSketchAsk {
  const boxes = marks.filter((m): m is Box => m.kind === "box").sort((a, b) => readingOrder(a, b));
  if (boxes.length === 0) throw new SketchDraftError("Draw at least one box to make a draft from.");
  const labels: Array<string[]> = boxes.map(() => []);
  const loose: string[] = [];
  const noteMarks = marks.filter((m): m is Extract<SketchMark, { kind: "note" }> => m.kind === "note").sort((a, b) => readingOrder(a.at, b.at));
  for (const n of noteMarks) {
    const text = n.text.trim().replace(/\s+/g, " ");
    if (!text) continue;
    const into = labels[boxAt(n.at, boxes)];
    if (into) into.push(text);
    else loose.push(text);
  }
  // A drawn text (#1795) labels the box its centre sits in, else it is text to show where it was drawn.
  const shown: Text[] = [];
  for (const t of marks.filter((m): m is Text => m.kind === "text").sort((a, b) => readingOrder(a, b))) {
    const text = oneLine(t.text);
    if (!text) continue;
    const into = labels[boxAt({ x: t.x + t.w / 2, y: t.y + t.h / 2 }, boxes)];
    if (into) into.push(text);
    else shown.push({ ...t, text });
  }
  const flows: string[] = [];
  for (const m of marks) {
    if (m.kind !== "arrow") continue;
    const from = boxAt(m.from, boxes);
    const to = boxAt(m.to, boxes);
    if (from >= 0 && to >= 0 && from !== to) flows.push(`box ${from + 1} → box ${to + 1}`);
  }
  const strokes = marks.filter((m) => m.kind === "pen").length;
  const labelled = labels.flatMap((ls, i) => (ls.length ? [`box ${i + 1}: ${ls.join(" ")}`] : []));
  const sketch: SketchSummary = { boxes: boxes.length, flows, notes: [...labelled, ...loose], strokes, ...(shown.length ? { texts: shown.length } : {}) };
  const originX = Math.min(...boxes.map((b) => b.x), ...shown.map((t) => t.x));
  const originY = Math.min(...boxes.map((b) => b.y), ...shown.map((t) => t.y));
  const round = (v: number): number => Math.round(v);
  const lines = [
    `The designer sketched over this screen and asked to make it. Change the screen so it has what the sketch shows, built from the app's own components and tokens, and keep the rest of the screen as it is.`,
    ...boxes.map((b, i) => {
      const label = labels[i]?.length ? `, labelled "${labels[i]!.join(" ")}"` : "";
      return `- Box ${i + 1}: ${round(b.w)}×${round(b.h)} px at ${round(b.x - originX)}, ${round(b.y - originY)} from the sketch's top-left${label}.`;
    }),
    ...shown.map((t) => `- Text "${t.text}" at ${round(t.x - originX)}, ${round(t.y - originY)} from the sketch's top-left.`),
    ...flows.map((f) => `- Arrow: ${f}.`),
    ...loose.map((n) => `- Note: "${n}".`),
    ...(strokes ? [`- ${strokes} freehand ${strokes === 1 ? "stroke" : "strokes"}.`] : []),
  ];
  return { sketch, asked: [SKETCH_DRAFT_ASKED, describeSketch(sketch)].join(": "), prompt: lines.join("\n") };
}

const oneLine = (t: string): string => t.trim().replace(/\s+/g, " ");

/**
 * What the draft's card says it was made from (#1795, PF-Explore OV-12 / FR-16): `From your sketch: 1 box, 1 text,
 * 1 note`. Counts what was drawn: boxes, drawn texts outside a box, sticky notes, arrows and pencil strokes.
 */
export function sketchHeadline(s: SketchSummary): string {
  const n = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;
  const parts = [n(s.boxes, "box", "boxes")];
  if (s.texts) parts.push(n(s.texts, "text", "texts"));
  if (s.stickies) parts.push(n(s.stickies, "note", "notes"));
  if (s.flows.length) parts.push(n(s.flows.length, "arrow", "arrows"));
  if (s.strokes) parts.push(n(s.strokes, "stroke", "strokes"));
  return `From your sketch: ${parts.join(", ")}`;
}

/** `3 boxes, 2 arrows (Card → Button), notes: "pick a plan"`, in the designer's terms. */
export function describeSketch(s: SketchSummary): string {
  const parts = [`${s.boxes} ${s.boxes === 1 ? "box" : "boxes"}`];
  if (s.texts) parts.push(`${s.texts} ${s.texts === 1 ? "text" : "texts"}`);
  if (s.flows.length) parts.push(`${s.flows.length} ${s.flows.length === 1 ? "arrow" : "arrows"} (${s.flows.join(", ")})`);
  if (s.strokes) parts.push(`${s.strokes} ${s.strokes === 1 ? "stroke" : "strokes"}`);
  if (s.notes.length) parts.push(`notes: ${s.notes.map((n) => `"${n.replace(/\s+/g, " ")}"`).join(", ")}`);
  return parts.join(", ");
}

/** `Heading, 3 Card, Button`: component names with counts, in first-seen order. */
function countNames(names: readonly string[]): string {
  const counts = new Map<string, number>();
  for (const n of names) counts.set(n, (counts.get(n) ?? 0) + 1);
  return [...counts].map(([n, c]) => (c > 1 ? `${c} ${n}` : n)).join(", ");
}

// ---- the library ---------------------------------------------------------

/** Most components one sketch library holds. */
export const MAX_SKETCH_LIBRARY = 60;

/** Props that take a box's label as text, most preferred first. */
const TEXT_PROPS = ["children", "label", "title", "text", "heading", "placeholder", "name", "value"] as const;

/** True when a prop's type takes a plain string: `string`, a node, or not written down (inherited). */
function takesText(p: ComponentProp): boolean {
  if (p.slot === "render" || p.values?.length) return false;
  const type = p.type.replace(/\s+/g, "");
  if (!type) return true;
  if (/=>/.test(type)) return false;
  return type.split("|").some((t) => t === "string" || /^(React\.)?ReactNode$/.test(t));
}

/** Elements that can't hold children: React throws when one is given text between its tags. */
const VOID_TAGS = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"]);
/** Elements whose text is a placeholder, not children. */
const FIELD_TAGS = new Set(["input", "textarea"]);
/** Elements a lo-fi label can't go into at all: the void ones and `select` (its children are options). */
const NO_TEXT_TAGS = new Set([...VOID_TAGS, "select"]);

/**
 * The text prop an extended type gives, when the component's own props don't list one: `children` for an element's
 * attributes (`ButtonHTMLAttributes<HTMLButtonElement>`, `HTMLAttributes<HTMLElement>`, `ComponentProps<"button">`,
 * `PropsWithChildren<...>`, `DOMAttributes<...>`), `placeholder` for a text field's (`InputHTMLAttributes`,
 * `ComponentProps<"textarea">`), none for other elements that can't hold text (`img`, `select`) and for any type it
 * can't read (`ComponentProps<typeof X>`, `Omit<...>`, a project's own imported type).
 */
function extendedTextProp(ext: string): string | undefined {
  const t = ext.replace(/\s+/g, "").replace(/^React\./, "");
  if (/^PropsWithChildren(<.*>)?$/.test(t)) return "children";
  if (/^DOMAttributes<.*>$/.test(t)) return "children";
  const attrs = /^(\w*?)HTMLAttributes<.*>$/.exec(t);
  const tag = attrs ? (attrs[1] ?? "").toLowerCase() : /^ComponentProps(?:WithoutRef|WithRef)?<["']([a-z][a-z0-9]*)["']>$/.exec(t)?.[1];
  if (tag === undefined) return undefined;
  if (FIELD_TAGS.has(tag)) return "placeholder";
  return NO_TEXT_TAGS.has(tag) ? undefined : "children";
}

function textPropOf(c: CatalogComponent): string | undefined {
  for (const name of TEXT_PROPS) {
    const p = c.props.find((x) => x.name === name);
    if (p && takesText(p)) return name;
  }
  // Nothing listed takes text: it may come from an element's attributes the props extend (`...rest`).
  for (const ext of c.extends) {
    const name = extendedTextProp(ext);
    if (name && !c.props.some((p) => p.name === name)) return name;
  }
  return undefined;
}

/** `export default function Name` / `export default Name`: a draft imports by name, so a default-only export is left out. */
function defaultOnly(root: string, c: CatalogComponent): boolean {
  let text: string;
  try {
    text = readFileSync(path.join(root, c.file), "utf8");
  } catch {
    return true;
  }
  const n = c.name.replace(/[$]/g, "\\$");
  return new RegExp(`export\\s+default\\s+(?:async\\s+)?(?:function|class)\\s+${n}\\b`).test(text);
}

/**
 * The library "make this" builds a sketch from: the project's components, as the daemon discovers
 * them (`componentCatalog`), each imported from its own file (`src/components/Button.tsx`; the draft
 * imports it through the nearest components index that exports it).
 *
 * - The shared components (`inspa.config.json` `components`, default `src/components`) when there
 *   are any; else every component the app declares.
 * - Left out: drafts and anything else under `inspa/`, default-only exports (a draft imports by
 *   name), and components with a required prop the draft can't fill (any but the label's), since a
 *   lo-fi take renders each component with nothing but its label.
 * - `textProp` is the first of `children`, `label`, `title`, `text`, `heading`, `placeholder`,
 *   `name`, `value` that takes a plain string; else what the element attributes the props extend
 *   give (`children`, or `placeholder` for a text field; see `extendedTextProp`).
 * - Most used first, then in the catalog's order; at most {@link MAX_SKETCH_LIBRARY}.
 *
 * Empty when the project has no component it could use: `sketchDraft` then says so.
 */
export function sketchLibrary(root: string, config: InspaConfig = loadConfig(root)): SketchLibraryComponent[] {
  const top = path.resolve(root);
  const all = componentCatalog(top, config).filter((c) => c.file !== DESIGN_DIR && !c.file.startsWith(`${DESIGN_DIR}/`));
  const pool = all.some((c) => c.shared) ? all.filter((c) => c.shared) : all;
  const seen = new Set<string>();
  const out: Array<SketchLibraryComponent & { uses: number; at: number }> = [];
  pool.forEach((c, at) => {
    if (seen.has(c.name)) return; // two components with one name: the first (shared, by folder) wins
    const textProp = textPropOf(c);
    if (c.props.some((p) => !p.optional && !p.inherited && p.name !== textProp)) return;
    if (defaultOnly(top, c)) return;
    seen.add(c.name);
    out.push({ name: c.name, importPath: c.file, ...(textProp ? { textProp } : {}), uses: c.uses, at });
  });
  return out
    .sort((a, b) => b.uses - a.uses || a.at - b.at)
    .slice(0, MAX_SKETCH_LIBRARY)
    .map(({ name, importPath, textProp }) => ({ name, importPath, ...(textProp ? { textProp } : {}) }));
}

/**
 * A sketch draft's files, relative to its folder: each take's `A.tsx` and, when the project's
 * styling has one, its `A.module.css` or `A.css`. What an explore draft (#446) keeps for it.
 */
export function sketchTakeFiles(draft: Pick<SketchDraft, "takes">): Record<string, string> {
  const files: Record<string, string> = {};
  for (const t of draft.takes) {
    files[`${t.letter}.tsx`] = t.source.code;
    if (t.source.cssFile && t.source.css !== undefined) files[t.source.cssFile] = t.source.css;
  }
  return files;
}
