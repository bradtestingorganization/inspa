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
 * Saving the takes as an explore draft on refs/inspa/explore (#446) and the "make this" action on
 * the canvas come next; see the ticket.
 */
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
  | { kind: "note"; at: SketchPoint; text: string };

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
  /** Notes that don't label a box, in reading order. */
  notes: string[];
  /** Freehand strokes. */
  strokes: number;
}

export interface SketchDraft {
  takes: SketchDraftTake[];
  sketch: SketchSummary;
  /** Status `sketch`; asked is "make this" plus the sketch, one take line per take. */
  intent: IntentRecord;
}

export class SketchDraftError extends Error {}

type Box = Extract<SketchMark, { kind: "box" }>;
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
  const notes: string[] = [];
  const noteMarks = marks.filter((m): m is Extract<SketchMark, { kind: "note" }> => m.kind === "note").sort((a, b) => readingOrder(a.at, b.at));
  for (const n of noteMarks) {
    const text = n.text.trim();
    if (!text) continue;
    const i = boxAt(n.at, boxes);
    const into = labels[i];
    if (into) into.push(text);
    else notes.push(text);
  }
  const label = labels.map((ls) => (ls.length ? ls.join(" ") : undefined));
  const ranked = boxes.map((b, i) => rankFor(b, label[i], library));

  const originX = Math.min(...boxes.map((b) => b.x));
  const originY = Math.min(...boxes.map((b) => b.y));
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
      };
    });
    const layout = inferDraftLayout(placements, tokens);
    takes.push({ letter, placements, layout, source: blankDraftSource(root, layout, { name, styling, take: letter }) });
  }

  const first = takes[0]?.placements ?? [];
  const flows: string[] = [];
  for (const m of marks) {
    if (m.kind !== "arrow") continue;
    const from = boxAt(m.from, boxes);
    const to = boxAt(m.to, boxes);
    const a = first[from];
    const b = first[to];
    if (a && b && from !== to) flows.push(`${a.component} → ${b.component}`);
  }
  const sketch: SketchSummary = { boxes: boxes.length, flows, notes, strokes: marks.filter((m) => m.kind === "pen").length };

  return {
    takes,
    sketch,
    intent: {
      draft: name,
      status: "sketch",
      references: [],
      asked: [SKETCH_DRAFT_ASKED, describeSketch(sketch)].join(": "),
      takes: takes.map((t) => ({ letter: t.letter, summary: `Lo-fi from the sketch: ${countNames(t.placements.map((p) => p.component))}` })),
      offSystem: [],
    },
  };
}

/** `3 boxes, 2 arrows (Card → Button), notes: "pick a plan"`, in the designer's terms. */
export function describeSketch(s: SketchSummary): string {
  const parts = [`${s.boxes} ${s.boxes === 1 ? "box" : "boxes"}`];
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
