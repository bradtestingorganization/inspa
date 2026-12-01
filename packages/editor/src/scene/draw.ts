/**
 * Drawing on a draft (E16 › DR-2): the tools, and the pure parts of using them: where a point lands in the scene, which
 * layer it hits, and the scene op a drag becomes. Positions are in the draft's own px (the frame's top-left is 0, 0).
 */
import type { Layer, Scene, SceneOp } from "@inspa/protocol";
import type { DrawTool } from "../view.js";

/** The drag type the Library puts on a component card (dropping one on a draft places it). */
export const COMPONENT_DRAG_TYPE = "application/x-inspa-component";

export type Tool = DrawTool;

/** Key → tool (E16 tools table); ⇧L is the arrow. */
export const TOOL_KEYS: Readonly<Record<string, Tool>> = { v: "move", f: "frame", r: "rect", o: "ellipse", l: "line", t: "text", n: "note" };

export const TOOLS: ReadonlyArray<{ tool: Tool; label: string; key: string }> = [
  { tool: "move", label: "Move", key: "V" },
  { tool: "frame", label: "Frame", key: "F" },
  { tool: "rect", label: "Rectangle", key: "R" },
  { tool: "ellipse", label: "Ellipse", key: "O" },
  { tool: "line", label: "Line", key: "L" },
  { tool: "arrow", label: "Arrow", key: "⇧L" },
  { tool: "text", label: "Text", key: "T" },
  { tool: "note", label: "Sticky note", key: "N" },
];

/** What a prompt says of the drawn layers it is about (E16: "Make this" reads them). */
export function drawnContext(refs: readonly { name: string; kind: string; box: { x: number; y: number; w: number; h: number }; text?: string }[]): string {
  if (!refs.length) return "";
  const lines = refs.map((r) => `- ${r.name} (${r.kind}, ${r.box.w} × ${r.box.h} at ${r.box.x}, ${r.box.y})${r.text ? `: "${r.text}"` : ""}`);
  return `\n\nDrawn on the canvas, selected:\n${lines.join("\n")}`;
}

export interface Pt {
  x: number;
  y: number;
}
export interface Rect extends Pt {
  w: number;
  h: number;
}

/** A layer's top-left in the draft: its box plus every parent's. */
export function absOrigin(scene: Scene, id: string): Pt {
  let x = 0;
  let y = 0;
  for (let l: Layer | undefined = scene.layers[id]; l; l = l.parent ? scene.layers[l.parent] : undefined) {
    x += l.box.x;
    y += l.box.y;
  }
  return { x, y };
}

const contains = (r: Rect, p: Pt) => p.x >= r.x && p.y >= r.y && p.x <= r.x + r.w && p.y <= r.y + r.h;

/** The topmost layer under `p` (the last child wins; a layer's children are checked before it). Hidden layers are skipped. */
export function hitTest(scene: Scene, p: Pt, within: string | null = null, origin: Pt = { x: 0, y: 0 }): string | null {
  const kids = scene.children[within ?? ""] ?? [];
  for (let i = kids.length - 1; i >= 0; i--) {
    const l = scene.layers[kids[i]!];
    if (!l || l.hidden) continue;
    const r = { x: origin.x + l.box.x, y: origin.y + l.box.y, w: l.box.w, h: l.box.h };
    if (l.kind === "frame") {
      const inner = hitTest(scene, p, l.id, r);
      if (inner) return inner;
    }
    if (contains(r, p)) return l.id;
  }
  return null;
}

/** The frame a new layer starts in: the deepest frame under `p`, or null for the canvas. */
export function frameAt(scene: Scene, p: Pt): string | null {
  let at: string | null = null;
  let origin = { x: 0, y: 0 };
  for (;;) {
    const next: Layer | undefined = (scene.children[at ?? ""] ?? [])
      .slice()
      .reverse()
      .map((id) => scene.layers[id])
      .find((l) => l?.kind === "frame" && !l.hidden && contains({ x: origin.x + l.box.x, y: origin.y + l.box.y, w: l.box.w, h: l.box.h }, p));
    if (!next) return at;
    at = next.id;
    origin = { x: origin.x + next.box.x, y: origin.y + next.box.y };
  }
}

/** The rectangle between two corners, whichever way the drag went. */
export const rectBetween = (a: Pt, b: Pt): Rect => ({ x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) });

/** A click without a drag draws this size (E16: any size, by drag). */
export const CLICK_SIZE: Readonly<Record<Tool, { w: number; h: number }>> = {
  move: { w: 0, h: 0 },
  frame: { w: 390, h: 300 },
  rect: { w: 120, h: 80 },
  ellipse: { w: 100, h: 100 },
  line: { w: 120, h: 0 },
  arrow: { w: 120, h: 0 },
  text: { w: 120, h: 24 },
  note: { w: 200, h: 150 },
};

const NAMES: Record<Tool, string> = {
  move: "",
  frame: "Frame",
  rect: "Rectangle",
  ellipse: "Ellipse",
  line: "Line",
  arrow: "Arrow",
  text: "Text",
  note: "Note",
};

let counter = 0;
/** A layer id no other layer (or person) has: time, a counter and a random tail. */
export const newLayerId = (): string => `l${Date.now().toString(36)}${(counter++).toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/**
 * The create op for a tool dragged from `a` to `b` (a click is `a === b`), in `parent`'s coordinates: `origin` is the
 * parent's top-left in the draft. Colours are the editor's tokens, which the host page carries, so a draft follows the
 * theme; the project's own tokens are picked in the inspector (DR-6).
 */
export function createFor(tool: Exclude<Tool, "move">, a: Pt, b: Pt, parent: string | null, origin: Pt, id = newLayerId()): SceneOp {
  const drag = Math.abs(a.x - b.x) > 3 || Math.abs(a.y - b.y) > 3;
  const r = drag ? rectBetween(a, b) : { x: a.x, y: a.y, ...CLICK_SIZE[tool] };
  const box = { x: Math.round(r.x - origin.x), y: Math.round(r.y - origin.y), w: Math.round(r.w), h: Math.round(r.h) };
  const base = { id, name: NAMES[tool], parent, box };
  switch (tool) {
    case "frame":
      return {
        op: "create",
        layer: { ...base, kind: "frame", layout: { mode: "free" }, style: { fill: { token: "--paper" }, stroke: { token: "--line" }, strokeWidth: 1 } },
      };
    case "rect":
      return {
        op: "create",
        layer: { ...base, kind: "rect", style: { fill: { token: "--fill" }, stroke: { token: "--line-strong" }, strokeWidth: 1, radius: { value: "4" } } },
      };
    case "ellipse":
      return { op: "create", layer: { ...base, kind: "ellipse", style: { fill: { token: "--fill" }, stroke: { token: "--line-strong" }, strokeWidth: 1 } } };
    case "line":
    case "arrow": {
      // The line runs corner to corner of its box in the direction it was dragged.
      const down = (b.y - a.y) * (b.x - a.x) >= 0;
      const w = Math.max(box.w, 1);
      const h = Math.max(box.h, 1);
      const points: [[number, number], [number, number]] = drag
        ? down
          ? [
              [0, 0],
              [w, h],
            ]
          : [
              [0, h],
              [w, 0],
            ]
        : [
            [0, 0],
            [w, 0],
          ];
      return {
        op: "create",
        layer: { ...base, kind: tool, box: { ...box, w, h: drag ? h : 1 }, points, style: { stroke: { token: "--ink" }, strokeWidth: 1.5 } },
      };
    }
    case "text":
      return { op: "create", layer: { ...base, kind: "text", text: "Text", color: { token: "--ink" } } };
    case "note":
      return { op: "create", layer: { ...base, kind: "note", text: "", color: "yellow", at: new Date().toISOString() } };
  }
}
