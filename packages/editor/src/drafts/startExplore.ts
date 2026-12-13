/**
 * Start exploring (#1794; master doc › PF-Explore, P0-12): draws the explore draft (`exploreSeedOps`) into the canvas
 * scene as one undo step, to the right of every frame and drawing, and fits the camera to it. The canvas scene is kept
 * in the design's canvas document (the explore ref in a repo design), so the project's files stay as they were.
 */
import { type DocStore, fitCamera } from "../doc.js";
import type { ViewStore } from "../view.js";
import { CANVAS_ORIGIN, canvasScene } from "../scene/canvasScene.js";
import { newLayerId } from "../scene/draw.js";
import { applyOp, readScene } from "../scene/yscene.js";
import type { LibComponent } from "../panels/commands.js";
import { cellProps } from "../system/model.js";
import { type ExploreSeedInput, exploreSeedOps } from "./exploreSeed.js";

/**
 * Each component at its default variant: the Library's Default cell props (required props filled, as the Design system
 * sheet renders it), matched by file and name; a component the Library doesn't list renders with none.
 */
export function withDefaultProps(
  components: ExploreSeedInput["components"],
  library: readonly Pick<LibComponent, "name" | "file" | "props">[],
): ExploreSeedInput["components"] {
  return components.map((c) => {
    const lib = library.find((l) => l.name === c.name && l.file === c.file) ?? library.find((l) => l.name === c.name);
    const props = lib ? cellProps(lib, { prop: null, value: null, label: "Default" }) : {};
    return Object.keys(props).length ? { ...c, props } : c;
  });
}

/** Start exploring with the Library's list (`loadComponents`) for default props; a list that fails or is slow is skipped. */
export async function startExploreFromLibrary(
  input: ExploreSeedInput,
  loadComponents: (() => Promise<{ components: LibComponent[] }>) | undefined,
  doc: Pick<DocStore, "getState">,
  view: Pick<ViewStore, "getState">,
): Promise<string> {
  const library = loadComponents
    ? await Promise.race([
        loadComponents().then(
          (r) => r.components,
          () => [],
        ),
        new Promise<LibComponent[]>((r) => setTimeout(() => r([]), 4000)),
      ])
    : [];
  return startExplore({ ...input, components: withDefaultProps(input.components, library) }, doc, view);
}

const GAP = 160;

/** Where the explore draft goes: right of every live frame and every top-level drawing. */
export function explorePlace(
  frames: ReadonlyArray<{ x: number; y: number; w: number }>,
  drawn: ReadonlyArray<{ x: number; y: number; w: number }>,
): { x: number; y: number } {
  const all = [...frames, ...drawn];
  if (!all.length) return { x: 0, y: 0 };
  return { x: Math.max(...all.map((b) => b.x + b.w)) + GAP, y: Math.min(...all.map((b) => b.y)) };
}

/** Draws the seeded explore draft and shows it; returns the new frame's layer id. */
export function startExplore(input: ExploreSeedInput, doc: Pick<DocStore, "getState">, view: Pick<ViewStore, "getState">): string {
  const { doc: ydoc } = canvasScene();
  const scene = readScene(ydoc);
  const drawn = (scene.children[""] ?? []).map((id) => scene.layers[id]!.box);
  const at = explorePlace(doc.getState().frames, drawn);
  const { frame, ops } = exploreSeedOps(input, at, newLayerId);
  ydoc.transact(() => {
    for (const op of ops) applyOp(ydoc, op, CANVAS_ORIGIN);
  }, CANVAS_ORIGIN);
  const box = ops[0]!.op === "create" ? ops[0]!.layer.box : null;
  if (box && typeof window !== "undefined") view.getState().setCamera(fitCamera([box], window.innerWidth, window.innerHeight), "fit");
  return frame;
}
