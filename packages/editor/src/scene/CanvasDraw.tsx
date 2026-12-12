/**
 * Draw anywhere (master doc › E16): draw mode on the whole canvas, no frame needed. One scene for the canvas
 * (`canvasScene`), drawn in canvas coordinates inside the world layer (so it pans and zooms with the frames, above them),
 * with the drawing and the picking done here on the canvas element.
 *
 * - The first drag on empty canvas makes a top-level layer. F draws a frame of any size, and the top-level layers
 *   inside it move into it. A shape started inside a drawn frame becomes its child. Over an app frame a drawing is a
 *   canvas-only annotation on top: it never edits the app.
 * - The tools are V (move: pick, ⇧ adds, drag), F, R, O, L, ⇧L, T, N. A tool key out of draw mode enters it; Esc leaves it.
 *   Delete removes the picked layers; ⌘Z / ⇧⌘Z undo and redo the drawing (one step per draw).
 * - The picked layers ride to the composer as chips (`view.drawSelection`).
 *
 * - WF-2 (DR-3): the picked layers get eight resize handles (⇧ keeps the aspect, ⌥ from the centre) and a rotate knob
 *   (⇧ 15° steps); a move or resize snaps through `snapBox` with pink guides (⌘/Ctrl held: no snap); a drop into a drawn
 *   frame reparents through the scene's `move`; arrows nudge 1 px, ⇧ 10. Each gesture is one transaction, one undo step.
 *
 * Not here yet (DR-4…DR-6, DR-8, DR-9): Stack and Grid, the inspector's Draw section, pen and image, the project's own
 * components, and Make this from a drawing into code. A rotated layer's handles stay axis-aligned.
 */
import {
  type RefObject,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { OverlayContext } from "../overlay/selection.js";
import type { Layer, Scene, SceneOp } from "@inspa/protocol";
import { draftMotionPreviewCss } from "@inspa/protocol";
import { toCanvas } from "../camera.js";
import { isTextField } from "../keys.js";
import { can } from "../people/roles.js";
import { useRole } from "../people/useRole.js";
import { useCommands, useView, useViewApi } from "../stores.js";
import type { DrawnRef } from "../view.js";
import { CANVAS_ORIGIN, bindSceneStorage, canvasScene } from "./canvasScene.js";
import {
  HANDLES,
  TOOL_KEYS,
  absOrigin,
  angleAt,
  createFor,
  dropTarget,
  frameAt,
  handleAxes,
  hitTest,
  moveOps,
  newLayerId,
  pencilOp,
  pickInScope,
  rectBetween,
  resizeBox,
  resizeOps,
  rotateBy,
  rotateOps,
  type Handle,
  type Pt,
  type Rect,
  type Tool,
} from "./draw.js";
import { onScreen, snapBox, viewRect } from "../frames/guides-geometry.js";
import { showGuides } from "../frames/Guides.js";
import {
  alignOps,
  copyClip,
  distributeOps,
  duplicateOps,
  groupOps,
  pasteOps,
  toggleFlagOps,
  ungroupOps,
  zOrderOps,
  type AlignEdge,
  type Axis,
  type Clip,
  type ZMove,
} from "./arrange.js";
import { registerCommand } from "../composer/commands.js";
import { escStep, pressTarget } from "./mode.js";
import { COMPONENT_DROP_SIZE, registerSceneDrop } from "./sceneDrop.js";
import { createHostStore } from "./hostStore.js";
import { SceneView } from "./SceneView.js";
import { TextEdit } from "./TextEdit.js";
import { applyOp, readScene } from "./yscene.js";
import "./draw-layer.css";

/**
 * A move carries what it snaps against, read once at the press (WF-2): the picked layers' union box, their siblings on
 * screen and their parent frame, all in canvas px; `into` is the frame the drop goes into (null: the canvas).
 */
type MoveDrag = {
  kind: "move";
  ids: string[];
  a: Pt;
  d: Pt;
  base: Rect;
  others: Rect[];
  parent?: Rect;
  into: string | null;
  from: string | null;
  dup?: boolean;
};
/** A resize by one of the selection's handles: `base` is the union box at the press, `cur` where it is now. */
type ResizeDrag = {
  kind: "resize";
  ids: string[];
  handle: Handle;
  a: Pt;
  base: Rect;
  cur: Rect;
  others: Rect[];
  parent?: Rect;
};
/** A turn by the rotate handle, about the union box's centre `c`: `a0` the pointer's angle at the press, `deg` the turn so far. */
type RotateDrag = {
  kind: "rotate";
  ids: string[];
  c: Pt;
  a0: number;
  deg: number;
  base: Rect;
};
type Drag =
  | { kind: "draw"; tool: Tool; a: Pt; b: Pt; path?: Pt[] }
  | MoveDrag
  | ResizeDrag
  | RotateDrag;

/** The union box of `ids` on the canvas. */
function unionBox(scene: Scene, ids: readonly string[]): Rect {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const id of ids) {
    const l = scene.layers[id];
    if (!l) continue;
    const o = absOrigin(scene, id);
    x0 = Math.min(x0, o.x);
    y0 = Math.min(y0, o.y);
    x1 = Math.max(x1, o.x + l.box.w);
    y1 = Math.max(y1, o.y + l.box.h);
  }
  return Number.isFinite(x0)
    ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }
    : { x: 0, y: 0, w: 0, h: 0 };
}

const unionOf = (scene: Scene, ids: readonly string[]): Rect =>
  unionBox(scene, ids);

/** A move of `ids` starting at `a`: the snap targets are the first layer's siblings on screen and its parent frame. */
function startMove(scene: Scene, ids: string[], a: Pt, view: Rect): MoveDrag {
  const parentId = scene.layers[ids[0]!]?.parent ?? null;
  const picked = new Set(ids);
  const sibs = (scene.children[parentId ?? ""] ?? []).flatMap((id) => {
    const l = scene.layers[id];
    if (!l || l.hidden || picked.has(id)) return [];
    const o = absOrigin(scene, id);
    return [{ x: o.x, y: o.y, w: l.box.w, h: l.box.h }];
  });
  const p = parentId ? scene.layers[parentId] : undefined;
  const po = parentId ? absOrigin(scene, parentId) : null;
  return {
    kind: "move",
    ids,
    a,
    d: { x: 0, y: 0 },
    base: unionBox(scene, ids),
    others: onScreen(sibs, view),
    ...(p && po
      ? { parent: { x: po.x, y: po.y, w: p.box.w, h: p.box.h } }
      : {}),
    into: parentId,
    from: parentId,
  };
}

/** The ops of drawing a layer: the layer, and for a frame drawn on the canvas the top-level layers it covers move into it. */
export function drawOps(
  scene: Scene,
  tool: Tool,
  a: Pt,
  b: Pt,
  id?: string,
  path?: readonly Pt[],
): SceneOp[] {
  // A note is always top level, a note on the canvas, never part of a frame; everything else starts in the frame under it.
  const parent = tool === "note" ? null : frameAt(scene, a);
  if (tool === "pencil") {
    // Freehand: the stroke the pointer made, a path layer in the scene (canvas-only like the rest of a drawing).
    const op = pencilOp(
      path ?? [a, b],
      parent,
      parent ? absOrigin(scene, parent) : { x: 0, y: 0 },
      id,
    );
    return op ? [op] : [];
  }
  const create = createFor(
    tool,
    a,
    b,
    parent,
    parent ? absOrigin(scene, parent) : { x: 0, y: 0 },
    id,
  );
  if (create.op !== "create") return [];
  const ops: SceneOp[] = [create];
  const f = create.layer;
  if (f.kind === "frame" && parent === null) {
    // A frame wraps what was drawn under it: every top-level layer wholly inside moves in, keeping its place on the canvas.
    for (const kid of scene.children[""] ?? []) {
      const l = scene.layers[kid];
      if (!l || l.hidden || l.kind === "note") continue; // a frame never takes a note in
      const inside =
        l.box.x >= f.box.x &&
        l.box.y >= f.box.y &&
        l.box.x + l.box.w <= f.box.x + f.box.w &&
        l.box.y + l.box.h <= f.box.y + f.box.h;
      if (!inside) continue;
      ops.push({ op: "move", id: kid, parent: f.id });
      ops.push({
        op: "update",
        id: kid,
        patch: {
          box: { ...l.box, x: l.box.x - f.box.x, y: l.box.y - f.box.y },
        },
      });
    }
  }
  return ops;
}

export type ArrangeKey =
  | "duplicate"
  | "group"
  | "ungroup"
  | { align: AlignEdge }
  | { distribute: Axis }
  | { z: ZMove }
  | { flag: "hidden" | "locked" };

/**
 * The arrange commands in ⌘K (the composer's `/` list), each with the key `arrangeFor` reads, shown on its row (WF-3:
 * every command in ⌘K with its shortcut). Named by what they do to layers, so none takes the name of another command.
 */
export const ARRANGE_COMMANDS: ReadonlyArray<{
  name: string;
  description: string;
  key: string;
  does: ArrangeKey | "copy" | "paste";
}> = [
  {
    name: "align-left",
    description: "the picked layers' left edges",
    key: "⌥A",
    does: { align: "left" },
  },
  {
    name: "align-center",
    description: "the picked layers' centres, across",
    key: "⌥H",
    does: { align: "hcenter" },
  },
  {
    name: "align-right",
    description: "the picked layers' right edges",
    key: "⌥D",
    does: { align: "right" },
  },
  {
    name: "align-top",
    description: "the picked layers' top edges",
    key: "⌥W",
    does: { align: "top" },
  },
  {
    name: "align-middle",
    description: "the picked layers' middles, down",
    key: "⌥V",
    does: { align: "vcenter" },
  },
  {
    name: "align-bottom",
    description: "the picked layers' bottom edges",
    key: "⌥S",
    does: { align: "bottom" },
  },
  {
    name: "distribute-across",
    description: "even gaps between the picked layers, left to right",
    key: "⌃⌥H",
    does: { distribute: "h" },
  },
  {
    name: "distribute-down",
    description: "even gaps between the picked layers, top to bottom",
    key: "⌃⌥V",
    does: { distribute: "v" },
  },
  {
    name: "bring-to-front",
    description: "the picked layers above everything",
    key: "⌥⌘]",
    does: { z: "front" },
  },
  {
    name: "bring-forward",
    description: "the picked layers up one",
    key: "⌘]",
    does: { z: "forward" },
  },
  {
    name: "send-backward",
    description: "the picked layers down one",
    key: "⌘[",
    does: { z: "backward" },
  },
  {
    name: "send-to-back",
    description: "the picked layers below everything",
    key: "⌥⌘[",
    does: { z: "back" },
  },
  {
    name: "group-layers",
    description: "the picked layers into a group",
    key: "⌘G",
    does: "group",
  },
  {
    name: "ungroup-layers",
    description: "take the picked group apart",
    key: "⇧⌘G",
    does: "ungroup",
  },
  {
    name: "duplicate-layers",
    description: "a copy of the picked layers",
    key: "⌘D",
    does: "duplicate",
  },
  {
    name: "copy-layers",
    description: "the picked layers, to paste in another frame",
    key: "⌘C",
    does: "copy",
  },
  {
    name: "paste-layers",
    description: "the copied layers into the picked frame",
    key: "⌘V",
    does: "paste",
  },
  {
    name: "hide-layers",
    description: "hide or show the picked layers",
    key: "⇧⌘H",
    does: { flag: "hidden" },
  },
  {
    name: "lock-layers",
    description: "lock or unlock the picked layers",
    key: "⇧⌘L",
    does: { flag: "locked" },
  },
];

/** What ⌘C on drawn layers holds, for ⌘V in this frame or another (module-wide: one canvas at a time). */
let clip: Clip | null = null;

const ALIGN_CODES: Readonly<Record<string, AlignEdge>> = {
  KeyA: "left",
  KeyD: "right",
  KeyH: "hcenter",
  KeyW: "top",
  KeyS: "bottom",
  KeyV: "vcenter",
};

/**
 * The arrange command a key press names, as in Figma: ⌘D duplicate, ⌘G group, ⇧⌘G ungroup, ⌘] and ⌘[ forward and
 * backward, ⌥⌘] and ⌥⌘[ front and back, ⌥A ⌥D ⌥H ⌥W ⌥S ⌥V align, ⌃⌥H and ⌃⌥V distribute. By `code`, since ⌥ changes `key`.
 */
export function arrangeFor(
  e: Pick<
    KeyboardEvent,
    "code" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey"
  >,
): ArrangeKey | null {
  const cmd = e.metaKey || (e.ctrlKey && !e.altKey);
  if (cmd && !e.altKey && !e.shiftKey && e.code === "KeyD") return "duplicate";
  if (cmd && !e.altKey && e.code === "KeyG")
    return e.shiftKey ? "ungroup" : "group";
  // E16 › DR-3: ⇧⌘H hides, ⇧⌘L locks (with drawn layers picked; otherwise ⇧⌘H stays Home).
  if (
    cmd &&
    !e.altKey &&
    e.shiftKey &&
    (e.code === "KeyH" || e.code === "KeyL")
  )
    return { flag: e.code === "KeyH" ? "hidden" : "locked" };
  if (
    cmd &&
    !e.shiftKey &&
    (e.code === "BracketRight" || e.code === "BracketLeft")
  ) {
    const up = e.code === "BracketRight";
    return {
      z: e.altKey ? (up ? "front" : "back") : up ? "forward" : "backward",
    };
  }
  if (
    e.altKey &&
    e.ctrlKey &&
    !e.metaKey &&
    !e.shiftKey &&
    (e.code === "KeyH" || e.code === "KeyV")
  )
    return { distribute: e.code === "KeyH" ? "h" : "v" };
  if (
    e.altKey &&
    !e.metaKey &&
    !e.ctrlKey &&
    !e.shiftKey &&
    ALIGN_CODES[e.code]
  )
    return { align: ALIGN_CODES[e.code]! };
  return null;
}

export const refOf = (l: Layer): DrawnRef => ({
  id: l.id,
  name: l.name || l.kind,
  kind: l.kind,
  box: { x: l.box.x, y: l.box.y, w: l.box.w, h: l.box.h },
  ...("text" in l && l.text ? { text: l.text } : {}),
});

export function CanvasDraw({
  root,
  world,
}: {
  root: RefObject<HTMLDivElement | null>;
  world: RefObject<HTMLDivElement | null>;
}) {
  const view = useViewApi();
  const commands = useCommands();
  const role = useRole();
  const editable = can(role, "edit");
  const tool = useView((s) => s.draw);
  const selection = useView((s) => s.drawSelection);
  const { doc, undo } = canvasScene();
  const store = useMemo(() => {
    const s = createHostStore();
    s.load(readScene(doc));
    return s;
  }, [doc]);
  const [worldEl, setWorldEl] = useState<HTMLElement | null>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [layers, setLayers] = useState(() => readScene(doc));
  const dragRef = useRef<Drag | null>(null);
  const wasOn = useRef(false);
  const [scope, setScope] = useState<string | null>(null);
  const scopeRef = useRef(scope);
  scopeRef.current = scope;
  const toolRef = useRef(tool);
  toolRef.current = tool;
  const selRef = useRef(selection);
  selRef.current = selection;

  useEffect(() => setWorldEl(world.current), [world]);

  // The scene lives in the canvas document (the host's workspace write); a reload loads it back.
  const { loadScene, saveScene } = commands;
  useEffect(
    () =>
      bindSceneStorage(canvasScene(), {
        ...(loadScene ? { load: loadScene } : {}),
        ...(saveScene ? { save: saveScene } : {}),
      }),
    [loadScene, saveScene],
  );

  useEffect(() => {
    const sync = () => {
      const scene = readScene(doc);
      store.load(scene);
      setLayers(scene);
    };
    doc.on("afterTransaction", sync);
    sync();
    return () => doc.off("afterTransaction", sync);
  }, [doc, store]);

  // The picked layers outlined in the renderer, and kept to what is still there after an undo.
  useEffect(() => {
    store.select(selection.map((r) => r.id));
  }, [store, selection]);
  useEffect(() => {
    const live = selRef.current.filter((r) => layers.layers[r.id]);
    if (live.length !== selRef.current.length)
      view
        .getState()
        .setDrawSelection(live.map((r) => refOf(layers.layers[r.id]!)));
  }, [layers, view]);

  // The motion on the drawn elements (#1600, DX-13), previewed live: hovering or pressing a draft element plays its state.
  const { loadDraftMotion } = commands;
  useEffect(() => {
    let live = true;
    loadDraftMotion?.().then(
      (m) =>
        live &&
        store.setMotionCss(
          draftMotionPreviewCss(
            m as Parameters<typeof draftMotionPreviewCss>[0],
          ),
        ),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [loadDraftMotion, store]);

  // The project's tokens as CSS custom properties, so a drawing follows the project's own colours.
  useEffect(() => {
    let live = true;
    commands.getTokens?.().then(
      (ts) =>
        live &&
        store.setTokens(
          Object.fromEntries(
            ts
              .filter((t) => t.name.startsWith("--"))
              .map((t) => [t.name, t.value]),
          ),
        ),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [commands, store]);

  // The canvas shows the crosshair, and takes the keys, while a tool is in hand.
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const entering = tool !== null && !wasOn.current;
    wasOn.current = tool !== null;
    if (tool === null) delete el.dataset.draw;
    else {
      el.dataset.draw = tool;
      // Only on entering the mode: a tool change after a draw (a note or text box just opened) keeps the caret where it is.
      if (entering) {
        (document.activeElement as HTMLElement | null)?.blur?.();
        el.tabIndex = -1;
        el.focus({ preventScroll: true });
      }
    }
  }, [root, tool]);

  // One selection at a time: picking frames or elements lets go of the drawn layers (and the other way round, in the dispatcher).
  const overlayStore = useContext(OverlayContext);
  // The view store keeps frames, notes, connectors and layers exclusive in its own setters. The picked elements live in the
  // overlay's store, so they are kept apart from the layers here, from both sides.
  useEffect(() => {
    if (selection.length) overlayStore?.getState().setSelection([]);
  }, [selection, overlayStore]);
  useEffect(
    () =>
      overlayStore?.subscribe((s, p) => {
        if (
          s.selection !== p.selection &&
          s.selection.length &&
          view.getState().drawSelection.length
        )
          view.getState().setDrawSelection([]);
      }),
    [overlayStore, view],
  );
  // The scope goes when the layer entered does.
  useEffect(() => {
    if (scope && !layers.layers[scope]) setScope(null);
  }, [layers, scope]);

  const setDragBoth = useCallback((d: Drag | null) => {
    dragRef.current = d;
    setDrag(d);
  }, []);

  const select = useCallback(
    (ids: readonly string[]) => {
      const scene = readScene(doc);
      view
        .getState()
        .setDrawSelection(
          ids.flatMap((id) =>
            scene.layers[id] ? [refOf(scene.layers[id]!)] : [],
          ),
        );
    },
    [doc, view],
  );

  const run = useCallback(
    (ops: SceneOp[]) =>
      doc.transact(
        () => ops.forEach((op) => applyOp(doc, op, CANVAS_ORIGIN)),
        CANVAS_ORIGIN,
      ),
    [doc],
  );

  // Arrange (WF-3, DR-4) on the picked drawn layers, from a key or from ⌘K: each command is one transaction, so one undo
  // step. Copy takes the picked layers; paste puts them in the picked frame (or where they came from). False: nothing to do.
  const arrange = useCallback(
    (a: ArrangeKey | "copy" | "paste"): boolean => {
      const scene = readScene(doc);
      const ids = view
        .getState()
        .drawSelection.map((r) => r.id)
        .filter((id) => scene.layers[id]);
      if (a === "paste") {
        if (!clip) return false;
        const one = ids.length === 1 ? scene.layers[ids[0]!] : undefined;
        // Into the picked frame; with another layer picked, beside it in its frame; with nothing picked, where it came from.
        const into = one
          ? one.kind === "frame"
            ? one.id
            : one.parent
          : undefined;
        const { ops, ids: made } = pasteOps(scene, clip, into);
        if (!ops.length) return false;
        run(ops);
        select(made);
        return true;
      }
      if (!ids.length) return false;
      if (a === "copy") {
        clip = copyClip(scene, ids);
        return !!clip;
      }
      if (a === "duplicate") {
        const { ops, ids: made } = duplicateOps(scene, ids);
        if (!ops.length) return false;
        run(ops);
        select(made);
        return true;
      }
      if (a === "group") {
        const gid = newLayerId();
        const ops = groupOps(scene, ids, gid);
        if (!ops.length) return true;
        run(ops);
        select([gid]);
        return true;
      }
      if (a === "ungroup") {
        const ops = ungroupOps(scene, ids);
        if (!ops.length) return true;
        const kids = ids.flatMap((id) => scene.children[id] ?? []);
        run(ops);
        select(kids);
        return true;
      }
      const ops =
        "flag" in a
          ? toggleFlagOps(scene, ids, a.flag)
          : "align" in a
            ? alignOps(scene, ids, a.align)
            : "distribute" in a
              ? distributeOps(scene, ids, a.distribute)
              : zOrderOps(scene, ids, a.z);
      if (ops.length) run(ops);
      return true;
    },
    [doc, view, run, select],
  );

  // Every arrange command in ⌘K, its key on its row.
  useEffect(() => {
    if (!editable) return;
    const off = ARRANGE_COMMANDS.map((c) =>
      registerCommand({
        name: c.name,
        description: c.description,
        key: c.key,
        run: () => void arrange(c.does),
      }),
    );
    return () => off.forEach((f) => f());
  }, [editable, arrange]);

  // The Library drops a component card here when no live screen is under it (or a drawn frame is): a component layer, centred
  // on the pointer, in the frame under it.
  useEffect(
    () =>
      registerSceneDrop({
        frameUnder: (x, y) => {
          const r = root.current?.getBoundingClientRect();
          return (
            !!r &&
            frameAt(
              readScene(doc),
              toCanvas(view.getState().camera, x - r.left, y - r.top),
            ) !== null
          );
        },
        put: (c, x, y) => {
          const r = root.current?.getBoundingClientRect();
          if (!r || !editable) return;
          const scene = readScene(doc);
          const p = toCanvas(view.getState().camera, x - r.left, y - r.top);
          const parent = frameAt(scene, p);
          const o = parent ? absOrigin(scene, parent) : { x: 0, y: 0 };
          const id = newLayerId();
          const box = {
            x: Math.round(p.x - COMPONENT_DROP_SIZE.w / 2 - o.x),
            y: Math.round(p.y - COMPONENT_DROP_SIZE.h / 2 - o.y),
            ...COMPONENT_DROP_SIZE,
          };
          run([
            {
              op: "create",
              layer: {
                id,
                kind: "component",
                name: c.name,
                parent,
                box,
                component: c.name,
                ...(c.props ? { props: c.props } : {}),
              },
            },
          ]);
          select([id]);
        },
      }),
    [root, view, doc, editable, run, select],
  );

  // Select mode and draw mode share one dispatcher on the canvas root, in the capture phase, so the canvas's own press (pan,
  // marquee, a frame, an element) only ever sees what this left. Priority: chrome > the draw tool in hand > a scene layer >
  // (the overlay's element, then the frame: the canvas's own) > the empty canvas.
  useEffect(() => {
    const el = root.current;
    if (!el || !editable) return;
    const at = (e: { clientX: number; clientY: number }): Pt => {
      const r = el.getBoundingClientRect();
      return toCanvas(
        view.getState().camera,
        e.clientX - r.left,
        e.clientY - r.top,
      );
    };
    const stop = () => {
      showGuides([]);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
    const onMove = (e: PointerEvent) => {
      const d = dragRef.current;
      if (!d) return;
      const p = at(e);
      if (d.kind === "draw")
        return setDragBoth({
          ...d,
          b: p,
          ...(d.path ? { path: [...d.path, p] } : {}),
        });
      if (d.kind === "rotate")
        return setDragBoth({
          ...d,
          deg: rotateBy(d.a0, angleAt(d.c, p), e.shiftKey),
        });
      if (d.kind === "resize") {
        // ⇧ keeps the aspect, ⌥ resizes from the centre; a plain resize snaps the edges in hand (⌘ or Ctrl: no snap).
        const raw = resizeBox(
          d.base,
          d.handle,
          { x: p.x - d.a.x, y: p.y - d.a.y },
          { aspect: e.shiftKey, centre: e.altKey },
        );
        const ax = handleAxes(d.handle);
        const edge = (v: number) =>
          (v < 0 ? "lo" : v > 0 ? "hi" : "fixed") as "lo" | "hi" | "fixed";
        const s =
          e.shiftKey || e.altKey
            ? { box: raw, guides: [] }
            : snapBox(raw, d.others, {
                zoom: view.getState().camera.zoom,
                off: e.metaKey || e.ctrlKey,
                edges: { x: edge(ax.x), y: edge(ax.y) },
                ...(d.parent ? { parent: d.parent } : {}),
              });
        showGuides(s.guides);
        return setDragBoth({
          ...d,
          cur: { ...s.box, w: Math.max(1, s.box.w), h: Math.max(1, s.box.h) },
        });
      }
      // Snap the union box (⌘ or Ctrl held: no snap), and find the frame the drop would go into.
      const raw = { x: p.x - d.a.x, y: p.y - d.a.y };
      const s = snapBox(
        { ...d.base, x: d.base.x + raw.x, y: d.base.y + raw.y },
        d.others,
        {
          zoom: view.getState().camera.zoom,
          off: e.metaKey || e.ctrlKey,
          ...(d.parent ? { parent: d.parent } : {}),
        },
      );
      showGuides(s.guides);
      setDragBoth({
        ...d,
        d: { x: s.box.x - d.base.x, y: s.box.y - d.base.y },
        into: dropTarget(readScene(doc), d.ids, p),
      });
    };
    const onUp = (e: PointerEvent) => {
      stop();
      // The click that ends this press is ours too: it must not select the frame or element under it.
      const eat = (ev: Event) => ev.stopPropagation();
      window.addEventListener("click", eat, true);
      setTimeout(() => window.removeEventListener("click", eat, true), 0);
      const d = dragRef.current;
      setDragBoth(null);
      if (!d) return; // Esc ended the gesture
      if (d.kind === "draw") {
        const ops = drawOps(
          readScene(doc),
          d.tool,
          d.a,
          d.b,
          undefined,
          d.path,
        );
        if (!ops.length) return;
        run(ops); // one transaction: one undo step
        const first = ops[0]!;
        const made = first.op === "create" ? first.layer : null;
        if (made) {
          select([made.id]);
          if (made.kind === "text" || made.kind === "note") setEditing(made.id);
        }
        // A one-shot tool is done and the new layer is selected; Pencil and locked tools stay; ⇧ held keeps the tool.
        view.getState().endGesture(e.shiftKey);
        return;
      }
      if (d.kind === "rotate") {
        if (d.deg) run(rotateOps(readScene(doc), d.ids, d.c, d.deg));
        return;
      }
      if (d.kind === "resize") {
        const c = d.cur;
        if (
          c.x !== d.base.x ||
          c.y !== d.base.y ||
          c.w !== d.base.w ||
          c.h !== d.base.h
        )
          run(resizeOps(readScene(doc), d.ids, d.base, c));
        return;
      }
      if (Math.abs(d.d.x) < 2 && Math.abs(d.d.y) < 2 && d.into === d.from)
        return;
      if (d.dup) {
        // The copy is made in place and moved, in one transaction: one undo step takes the copy away again.
        const { ops, ids: made } = duplicateOps(readScene(doc), d.ids, {
          x: 0,
          y: 0,
        });
        if (!ops.length) return;
        doc.transact(() => {
          ops.forEach((op) => applyOp(doc, op, CANVAS_ORIGIN));
          moveOps(readScene(doc), made, d.d, d.into).forEach((op) =>
            applyOp(doc, op, CANVAS_ORIGIN),
          );
        }, CANVAS_ORIGIN);
        select(made);
        return;
      }
      // Moved, and into or out of a frame if the drop changed it: one transaction, one undo step.
      run(moveOps(readScene(doc), d.ids, d.d, d.into));
    };
    // By geometry, not by what is under the pointer: a drawn layer wins over a live app frame under it.
    const layerAt = (e: {
      clientX: number;
      clientY: number;
    }): string | undefined =>
      hitTest(
        readScene(doc),
        at(e),
        null,
        { x: 0, y: 0 },
        8 / view.getState().camera.zoom,
        true,
      ) ?? undefined;
    const onDown = (e: PointerEvent) => {
      if (!el.contains(e.target as Node)) return;
      if (
        e.button !== 0 ||
        el.dataset.space !== undefined ||
        editing ||
        dragRef.current
      )
        return;
      const target = e.target as Element | null;
      if (!target) return;
      const chrome = !!target.closest(
        "button, input, textarea, select, a, [role=menu], [role=dialog], .ed-isl, .ed-minimap, .ed-pages, .ed-dc-edit, .ed-icom",
      );
      // A selection handle: resize the picked layers (their union box) from it.
      const handle = (
        target.closest("[data-draw-handle]") as HTMLElement | null
      )?.dataset.drawHandle as Handle | "rotate" | undefined;
      if (handle && toolRef.current === null && selRef.current.length) {
        e.stopPropagation();
        e.preventDefault();
        const scene = readScene(doc);
        const ids = selRef.current
          .map((r) => r.id)
          .filter((id) => scene.layers[id] && !scene.layers[id]!.locked);
        if (!ids.length) return;
        const m = startMove(
          scene,
          ids,
          at(e),
          viewRect(view.getState().camera, el.clientWidth, el.clientHeight),
        );
        if (handle === "rotate") {
          const c = { x: m.base.x + m.base.w / 2, y: m.base.y + m.base.h / 2 };
          setDragBoth({
            kind: "rotate",
            ids,
            c,
            a0: angleAt(c, m.a),
            deg: 0,
            base: m.base,
          });
        } else
          setDragBoth({
            kind: "resize",
            ids,
            handle,
            a: m.a,
            base: m.base,
            cur: m.base,
            others: m.others,
            ...(m.parent ? { parent: m.parent } : {}),
          });
        window.addEventListener("pointermove", onMove);
        window.addEventListener("pointerup", onUp);
        window.addEventListener("pointercancel", onUp);
        return;
      }
      const hit = chrome ? undefined : layerAt(e);
      const t = toolRef.current;
      const press = pressTarget({
        chrome,
        tool: t !== null,
        layer: !!hit,
        element: false,
        frame: false,
      });
      if (press === "chrome") return;
      if (press === "tool") {
        e.stopPropagation();
        e.preventDefault();
        const p = at(e);
        setDragBoth({
          kind: "draw",
          tool: t!,
          a: p,
          b: p,
          ...(t === "pencil" ? { path: [p] } : {}),
        });
      } else if (press === "layer") {
        // Scene layers win over what is under them (an app frame, its elements). A click picks the top layer in the current
        // scope (⌘-click the deepest); ⇧ adds; dragging a picked layer moves it.
        e.stopPropagation();
        e.preventDefault(); // no mousedown after it: the frame under the layer is not picked
        const scene = readScene(doc);
        const id = pickInScope(
          scene,
          hit!,
          scopeRef.current,
          e.metaKey || e.ctrlKey,
        );
        const cur = selRef.current.map((r) => r.id);
        const next = e.shiftKey
          ? cur.includes(id)
            ? cur.filter((i) => i !== id)
            : [...cur, id]
          : cur.includes(id)
            ? cur
            : [id];
        select(next);
        if (!scene.layers[id]?.locked) {
          const c = view.getState().camera;
          // ⌥-drag moves a copy and leaves the originals where they are (WF-3).
          setDragBoth({
            ...startMove(
              scene,
              next,
              at(e),
              viewRect(c, el.clientWidth, el.clientHeight),
            ),
            ...(e.altKey ? { dup: true } : {}),
          });
        }
      } else {
        // The empty canvas: the person's click clears the drawn selection (and the canvas's own press goes on).
        if (
          !e.shiftKey &&
          !target.closest("[data-frame], .ed-note, [data-connector]") &&
          selRef.current.length
        )
          select([]);
        return;
      }
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onUp);
    };
    // Double-click: a frame is entered (its children are picked from then on), text and notes are edited; Esc goes back up.
    const onDbl = (e: MouseEvent) => {
      if (!el.contains(e.target as Node)) return;
      const hit = layerAt(e);
      if (!hit || toolRef.current !== null || editing) return;
      e.stopPropagation();
      e.preventDefault();
      const scene = readScene(doc);
      const top = pickInScope(scene, hit, scopeRef.current, false);
      const l = scene.layers[top];
      if (l?.kind === "text" || l?.kind === "note") return void setEditing(top);
      if (l?.kind === "frame") {
        setScope(top);
        select([pickInScope(scene, hit, top, false)]);
      }
    };
    // On the window, capturing: ahead of every listener of the canvas and the overlay (which also take presses in the capture phase).
    window.addEventListener("pointerdown", onDown, true);
    window.addEventListener("dblclick", onDbl, true);
    return () => {
      window.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("dblclick", onDbl, true);
      stop();
    };
  }, [root, view, doc, editable, editing, run, select, setDragBoth]);

  // The keys. A tool key (F N R O L ⇧L ⇧P T) enters draw mode with that tool (F keeps flying to a selected frame); V leaves it;
  // Q locks the tool; Esc is a ladder. Tool keys are ignored in a text field (the composer's too), while editing text and mid-gesture.
  useEffect(() => {
    if (!editable) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing) return;
      const v = view.getState();
      if (v.sheet || v.historyViewing) return;
      const k = e.key.toLowerCase();
      const mod = e.metaKey || e.ctrlKey;
      const eat = () => {
        e.preventDefault();
        e.stopPropagation();
      };
      const inUi =
        isTextField(e.target) ||
        editing ||
        !!document.querySelector("[role=menu]") ||
        (e.target instanceof Element &&
          !!e.target.closest(
            '[role="listbox"], [role="tree"], [role="dialog"], [role="alertdialog"], .ed-insp, .ed-isl, .ed-pop, .e-sheet',
          ));
      // Esc: the composer's own first (a text field has it), then a menu, then the ladder.
      if (e.key === "Escape") {
        if (inUi || v.popover) return;
        const step = escStep(v, {
          gesture: !!dragRef.current,
          scope: scopeRef.current,
          selection: v.drawSelection.length,
        });
        if (step === "none") return;
        eat();
        if (step === "gesture") {
          setDragBoth(null);
          showGuides([]);
        } else if (step === "end-tool") v.leaveDraw();
        else if (step === "up-scope") {
          const up = layers.layers[scopeRef.current!]?.parent ?? null;
          setScope(up);
          select(up ? [up] : []);
        } else if (step === "clear-selection") select([]);
        return;
      }
      // An open menu or panel/inspector control takes the keys (typing filters it; F on a Screens row focuses the screen).
      if (inUi) return;
      // ⌘Z and ⇧⌘Z undo and redo the drawing whenever it has something to undo (one stroke, one step; the selection is left as it is).
      if (mod && (k === "z" || k === "y")) {
        const redo = k === "y" || e.shiftKey;
        if (!(redo ? undo.redoStack.length : undo.undoStack.length)) return;
        eat();
        if (redo) undo.redo();
        else undo.undo();
        return;
      }
      if (
        (e.key === "Delete" || e.key === "Backspace") &&
        !mod &&
        v.drawSelection.length
      ) {
        eat();
        const scene = readScene(doc);
        run(
          v.drawSelection
            .filter((r) => scene.layers[r.id])
            .map((r) => ({ op: "delete" as const, id: r.id })),
        );
        select([]);
        return;
      }
      // Arrange (WF-3, DR-4): each command is one transaction, so one undo step.
      const a =
        v.drawSelection.length && !dragRef.current ? arrangeFor(e) : null;
      if (a) {
        if (arrange(a) || a !== "duplicate") eat();
        return;
      }
      // ⌘C and ⌘V: drawn layers between frames (only with drawn layers picked, or layers copied and no element picked).
      if (
        mod &&
        !e.altKey &&
        !e.shiftKey &&
        (e.code === "KeyC" || e.code === "KeyV") &&
        !dragRef.current
      ) {
        if (e.code === "KeyC" && v.drawSelection.length) {
          eat();
          arrange("copy");
          return;
        }
        if (
          e.code === "KeyV" &&
          clip &&
          !overlayStore?.getState().selection.length &&
          arrange("paste")
        ) {
          eat();
          return;
        }
      }
      // Enter, ⇧Enter, Tab and ⇧Tab walk the drawn tree (WF-3): into a frame (or edit a text or note), up to the parent,
      // to the next or previous sibling. The picked layer's handles show where focus is.
      if (
        (e.key === "Enter" || e.key === "Tab") &&
        !mod &&
        !e.altKey &&
        v.drawSelection.length === 1 &&
        !dragRef.current
      ) {
        const id = v.drawSelection[0]!.id;
        const l = layers.layers[id];
        if (!l) return;
        eat();
        if (e.key === "Enter" && e.shiftKey) {
          if (!l.parent) return;
          const up = layers.layers[l.parent]?.parent ?? null;
          setScope(up);
          select([l.parent]);
        } else if (e.key === "Enter") {
          if (l.kind === "text" || l.kind === "note")
            return void setEditing(id);
          const kids = (layers.children[id] ?? []).filter(
            (k) => !layers.layers[k]?.hidden,
          );
          if (!kids.length) return;
          setScope(id);
          select([kids[kids.length - 1]!]);
        } else {
          const sibs = (layers.children[l.parent ?? ""] ?? []).filter(
            (k) => !layers.layers[k]?.hidden,
          );
          const i = sibs.indexOf(id);
          const n = sibs.length;
          if (n > 1) select([sibs[(i + (e.shiftKey ? -1 : 1) + n) % n]!]);
        }
        return;
      }
      // Arrows nudge the picked layers 1 px, ⇧ 10 px: one undo step each, each layer staying in its frame.
      const arrow = {
        ArrowLeft: [-1, 0],
        ArrowRight: [1, 0],
        ArrowUp: [0, -1],
        ArrowDown: [0, 1],
      }[e.key];
      if (
        arrow &&
        !mod &&
        !e.altKey &&
        v.drawSelection.length &&
        !dragRef.current
      ) {
        eat();
        const step = e.shiftKey ? 10 : 1;
        run(
          moveOps(
            readScene(doc),
            v.drawSelection.map((r) => r.id),
            { x: arrow[0]! * step, y: arrow[1]! * step },
            undefined,
          ),
        );
        return;
      }
      if (mod || e.altKey || dragRef.current) return;
      if (k === "v" && !e.shiftKey && v.draw !== null) {
        eat();
        v.leaveDraw();
      } else if (k === "q" && !e.shiftKey && v.draw !== null) {
        eat();
        v.toggleDrawLock();
      } else {
        // V3-04 › Keys: P is Sketch (the pencil), with or without ⇧ (⇧P was its key before V3).
        const key: Tool | undefined =
          k === "l" && e.shiftKey
            ? "arrow"
            : k === "p"
              ? "pencil"
              : !e.shiftKey
                ? TOOL_KEYS[k]
                : undefined;
        // With an element selected, L is its lock, not the Line tool (from inside draw mode it is still the tool).
        const element =
          key === "line" &&
          v.draw === null &&
          !!overlayStore?.getState().selection.length;
        if (
          key &&
          !element &&
          !(key === "frame" && v.draw === null && v.selected)
        ) {
          eat();
          v.setDraw(key);
        }
      }
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [
    view,
    doc,
    undo,
    editable,
    editing,
    layers,
    run,
    select,
    setDragBoth,
    overlayStore,
    arrange,
  ]);

  const first = drag?.kind === "move" ? layers.layers[drag.ids[0]!] : undefined;
  const ghost: Rect | null =
    drag?.kind === "draw" && drag.tool !== "pencil"
      ? rectBetween(drag.a, drag.b)
      : drag?.kind === "move" && first
        ? {
            x: absOrigin(layers, first.id).x + drag.d.x,
            y: absOrigin(layers, first.id).y + drag.d.y,
            w: first.box.w,
            h: first.box.h,
          }
        : null;
  const editLayer = editing ? layers.layers[editing] : undefined;
  // The selection's box and its eight handles (select mode, nothing being drawn or edited): a resize shows the new box.
  const picked = selection
    .filter((r) => layers.layers[r.id] && !layers.layers[r.id]!.locked)
    .map((r) => r.id);
  const handlesBox: Rect | null =
    drag?.kind === "resize"
      ? drag.cur
      : drag?.kind === "rotate"
        ? drag.base
        : tool === null && !editing && !drag && picked.length
          ? unionOf(layers, picked)
          : null;
  // The frame a move would drop into, when it is not where the layers already are.
  const into =
    drag?.kind === "move" &&
    drag.into &&
    drag.into !== drag.from &&
    layers.layers[drag.into]
      ? drag.into
      : null;
  const intoBox = into
    ? {
        ...absOrigin(layers, into),
        w: layers.layers[into]!.box.w,
        h: layers.layers[into]!.box.h,
      }
    : null;
  if (!worldEl) return null;
  return createPortal(
    <div className="ed-draw" data-testid="editor-draw-layer">
      <SceneView store={store} />
      {drag?.kind === "draw" && drag.path && drag.path.length > 1 && (
        <svg className="ed-draw-stroke" aria-hidden="true">
          <polyline points={drag.path.map((q) => `${q.x},${q.y}`).join(" ")} />
        </svg>
      )}
      {intoBox && (
        <div
          className="ed-draw-drop"
          data-testid="editor-draw-drop"
          data-into={into}
          style={{
            left: intoBox.x,
            top: intoBox.y,
            width: intoBox.w,
            height: intoBox.h,
          }}
        />
      )}
      {handlesBox && (
        <div
          className="ed-draw-handles"
          data-testid="editor-draw-handles"
          data-resizing={drag?.kind === "resize" ? "" : undefined}
          style={{
            left: handlesBox.x,
            top: handlesBox.y,
            width: handlesBox.w,
            height: handlesBox.h,
            ...(drag?.kind === "rotate"
              ? { transform: `rotate(${drag.deg}deg)` }
              : {}),
          }}
          data-turn={drag?.kind === "rotate" ? drag.deg : undefined}
        >
          <span
            className="ed-draw-handle ed-draw-rotate"
            data-draw-handle="rotate"
            data-testid="editor-draw-handle-rotate"
            aria-label="Rotate"
          />
          {HANDLES.map((h) => (
            <span
              key={h}
              className="ed-draw-handle"
              data-draw-handle={h}
              data-testid={`editor-draw-handle-${h}`}
            />
          ))}
        </div>
      )}
      {ghost && (
        <div
          className="ed-draw-ghost"
          data-kind={drag?.kind}
          style={{
            left: ghost.x,
            top: ghost.y,
            width: ghost.w,
            height: ghost.h,
          }}
        />
      )}
      {editLayer &&
        (editLayer.kind === "text" || editLayer.kind === "note") && (
          <TextEdit
            key={editLayer.id}
            layer={editLayer}
            origin={absOrigin(layers, editLayer.id)}
            onDone={(text) => {
              // Empty text or an empty note goes; anything else is kept as typed.
              if (!text.trim()) run([{ op: "delete", id: editLayer.id }]);
              else if (text !== editLayer.text)
                run([{ op: "update", id: editLayer.id, patch: { text } }]);
              setEditing(null);
              root.current?.focus({ preventScroll: true });
            }}
          />
        )}
    </div>,
    worldEl,
  );
}
