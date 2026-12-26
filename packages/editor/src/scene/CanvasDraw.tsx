/**
 * Draw anywhere (master doc › E16): draw mode on the whole canvas, no frame needed. One scene for the canvas
 * (`canvasScene`), drawn in canvas coordinates inside the world layer (so it pans and zooms with the frames, above them),
 * with the drawing and the picking done here on the canvas element.
 *
 * - The first drag on empty canvas makes a top-level layer. F draws a frame of any size, and the top-level layers
 *   inside it move into it. A shape started inside a drawn frame becomes its child. Over an app frame a drawing is a
 *   canvas-only annotation on top: it never edits the app.
 * - The tools are V (move: pick, ⇧ adds, drag), F, R, O, L, P, T, N. A tool key out of draw mode enters it; Esc leaves it.
 *   Delete removes the picked layers; ⌘Z / ⇧⌘Z are the editor's one Undo (keys.ts), one step per draw.
 * - The picked layers ride to the composer as chips (`view.drawSelection`).
 *
 * A drag is a gesture (`gesture.ts`): while the button is down the layers themselves follow the pointer, and the release
 * writes what is on screen in one transaction, one undo step. Keys that change a gesture can go down or up in the middle:
 * ⇧ keeps proportions, an axis or 15° steps, ⌥ works from the centre or moves a copy, ⌘ or Ctrl snaps nothing, Space
 * moves what is being drawn, Esc drops it.
 */
import { type RefObject, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { OverlayContext } from "../overlay/selection.js";
import type { Layer, Scene, SceneOp } from "@inspa/protocol";
import { draftMotionPreviewCss } from "@inspa/protocol";
import { fitBox, toCanvas } from "../camera.js";
import { isTextField } from "../keys.js";
import { can } from "../people/roles.js";
import { useRole } from "../people/useRole.js";
import { useCommands, useDocApi, useSession, useView, useViewApi } from "../stores.js";
import { registerMenu } from "../surfaces/menu.js";
import { openMenu } from "../surfaces/Surfaces.js";
import type { DrawnRef } from "../view.js";
import { CANVAS_ORIGIN, bindSceneStorage, canvasScene } from "./canvasScene.js";
import {
  absOrigin,
  angleAt,
  centreOf,
  frameAt,
  HANDLES,
  hitTest,
  isHollow,
  moveOps,
  newLayerId,
  pickInScope,
  TOOL_KEYS,
  type Handle,
  type Pt,
} from "./draw.js";
import { clickOps, cursorOf, eraseAt, eraseOver, handlesOf, isDrag, isStroke, stepOf, unionBox, type Gesture, type Held, type Step } from "./gesture.js";
import { lineEnds, preview, stickTo, straight, strokePath, withArrows } from "./stroke.js";
import { onScreen, viewRect } from "../frames/guides-geometry.js";
import { showGuides } from "../frames/Guides.js";
import { canvasSafeArea } from "../canvasCamera.js";
import {
  alignOps,
  copyClip,
  distributeOps,
  duplicateOps,
  groupOps,
  isGroup,
  lookOps,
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
import { createPanelCamera } from "../panels/flights.js";
import { createHostStore } from "./hostStore.js";
import { drawnScreens, isDrawnScreen, sceneAlone } from "./alone.js";
import { attach, attachAlone, drawings } from "./message.js";
import { DRAWING_MADE_EVENT, redrawOps, type MadeDrawing } from "./redraw.js";
import { SceneView, setProjectComponentSrc } from "./SceneView.js";
import { TextEdit } from "./TextEdit.js";
import { applyOp, readScene } from "./yscene.js";
import "./draw-layer.css";

/** A gesture under way: the drawing as it was at the press, where the pointer is and what is held. */
interface Drag {
  g: Gesture;
  scene: Scene;
  pointer: number;
  /** The press and the pointer now, in window px. */
  from: Pt;
  at: Pt;
  held: Held;
  space: boolean;
  /** It moved past a click. */
  on: boolean;
  /** What a click does instead. */
  click?: () => void;
  /** Where ⇧ began a straight run of the stroke: its points up to there. */
  run?: Pt[];
}

const heldIn = (e: { shiftKey: boolean; altKey: boolean; metaKey: boolean; ctrlKey: boolean }): Held => ({
  shift: e.shiftKey,
  alt: e.altKey,
  cmd: e.metaKey || e.ctrlKey,
});

/** How near the canvas's edge a drag starts to move the canvas along, and how fast it can, in screen px a frame. */
const EDGE = 28;
const EDGE_SPEED = 14;
/** The eraser's radius in screen px, as its cursor shows it (draw-layer.css). */
const ERASER = 10;
/** Arrow presses closer than this are one step of Undo. */
const NUDGE_MS = 700;

type ArrangeVerb = ArrangeKey | "copy" | "paste" | "cut" | "copy-look" | "paste-look";
export type ArrangeKey = "duplicate" | "group" | "ungroup" | { align: AlignEdge } | { distribute: Axis } | { z: ZMove } | { flag: "hidden" | "locked" };

/**
 * The arrange commands in ⌘K (the composer's `/` list), each with the key `arrangeFor` reads, shown on its row (WF-3:
 * every command in ⌘K with its shortcut). Named by what they do to layers, so none takes the name of another command.
 */
export const ARRANGE_COMMANDS: ReadonlyArray<{ name: string; description: string; key: string; does: ArrangeVerb }> = [
  { name: "align-left", description: "the picked layers' left edges", key: "⌥A", does: { align: "left" } },
  { name: "align-center", description: "the picked layers' centres, across", key: "⌥H", does: { align: "hcenter" } },
  { name: "align-right", description: "the picked layers' right edges", key: "⌥D", does: { align: "right" } },
  { name: "align-top", description: "the picked layers' top edges", key: "⌥W", does: { align: "top" } },
  { name: "align-middle", description: "the picked layers' middles, down", key: "⌥V", does: { align: "vcenter" } },
  { name: "align-bottom", description: "the picked layers' bottom edges", key: "⌥S", does: { align: "bottom" } },
  { name: "distribute-across", description: "even gaps between the picked layers, left to right", key: "⌃⌥H", does: { distribute: "h" } },
  { name: "distribute-down", description: "even gaps between the picked layers, top to bottom", key: "⌃⌥V", does: { distribute: "v" } },
  { name: "bring-to-front", description: "the picked layers above everything", key: "⌥⌘]", does: { z: "front" } },
  { name: "bring-forward", description: "the picked layers up one", key: "⌘]", does: { z: "forward" } },
  { name: "send-backward", description: "the picked layers down one", key: "⌘[", does: { z: "backward" } },
  { name: "send-to-back", description: "the picked layers below everything", key: "⌥⌘[", does: { z: "back" } },
  { name: "group-layers", description: "the picked layers into a group", key: "⌘G", does: "group" },
  { name: "ungroup-layers", description: "take the picked group apart", key: "⇧⌘G", does: "ungroup" },
  { name: "duplicate-layers", description: "a copy of the picked layers", key: "⌘D", does: "duplicate" },
  { name: "copy-layers", description: "the picked layers, to paste in another frame", key: "⌘C", does: "copy" },
  { name: "cut-layers", description: "take the picked layers off, to paste elsewhere", key: "⌘X", does: "cut" },
  { name: "paste-layers", description: "the copied layers into the picked frame", key: "⌘V", does: "paste" },
  { name: "copy-look", description: "the picked layer's color, line and size", key: "⌥⌘C", does: "copy-look" },
  { name: "paste-look", description: "give the picked layers the copied look", key: "⌥⌘V", does: "paste-look" },
  { name: "hide-layers", description: "hide or show the picked layers", key: "⇧⌘H", does: { flag: "hidden" } },
  { name: "lock-layers", description: "lock or unlock the picked layers", key: "⇧⌘L", does: { flag: "locked" } },
];

/** What ⌘C on drawn layers holds, for ⌘V in this frame or another (module-wide: one canvas at a time). */
let clip: Clip | null = null;
/** The layer whose look ⌥⌘C took. */
let look: Layer | null = null;

const ALIGN_CODES: Readonly<Record<string, AlignEdge>> = { KeyA: "left", KeyD: "right", KeyH: "hcenter", KeyW: "top", KeyS: "bottom", KeyV: "vcenter" };

/**
 * The arrange command a key press names, as in Figma: ⌘D duplicate, ⌘G group, ⇧⌘G ungroup, ⌘] and ⌘[ forward and
 * backward, ⌥⌘] and ⌥⌘[ front and back, ⌥A ⌥D ⌥H ⌥W ⌥S ⌥V align, ⌃⌥H and ⌃⌥V distribute. By `code`, since ⌥ changes `key`.
 */
export function arrangeFor(e: Pick<KeyboardEvent, "code" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">): ArrangeKey | null {
  const cmd = e.metaKey || (e.ctrlKey && !e.altKey);
  if (cmd && !e.altKey && !e.shiftKey && e.code === "KeyD") return "duplicate";
  if (cmd && !e.altKey && e.code === "KeyG") return e.shiftKey ? "ungroup" : "group";
  // E16 › DR-3: ⇧⌘H hides, ⇧⌘L locks (with drawn layers picked; otherwise ⇧⌘H stays Home).
  if (cmd && !e.altKey && e.shiftKey && (e.code === "KeyH" || e.code === "KeyL")) return { flag: e.code === "KeyH" ? "hidden" : "locked" };
  if (cmd && !e.shiftKey && (e.code === "BracketRight" || e.code === "BracketLeft")) {
    const up = e.code === "BracketRight";
    return { z: e.altKey ? (up ? "front" : "back") : up ? "forward" : "backward" };
  }
  if (e.altKey && e.ctrlKey && !e.metaKey && !e.shiftKey && (e.code === "KeyH" || e.code === "KeyV")) return { distribute: e.code === "KeyH" ? "h" : "v" };
  if (e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey && ALIGN_CODES[e.code]) return { align: ALIGN_CODES[e.code]! };
  return null;
}

export const refOf = (l: Layer): DrawnRef => ({
  id: l.id,
  name: l.name || l.kind,
  kind: l.kind,
  box: { x: l.box.x, y: l.box.y, w: l.box.w, h: l.box.h },
  ...("text" in l && l.text ? { text: l.text } : {}),
});

export function CanvasDraw({ root, world }: { root: RefObject<HTMLDivElement | null>; world: RefObject<HTMLDivElement | null> }) {
  const view = useViewApi();
  const commands = useCommands();
  const author = useSession((s) => s.you?.name);
  const role = useRole();
  const editable = can(role, "edit");
  const tool = useView((s) => s.draw);
  const selection = useView((s) => s.drawSelection);
  const { doc } = canvasScene();
  const docApi = useDocApi();
  const store = useMemo(() => {
    const s = createHostStore();
    s.load(readScene(doc));
    return s;
  }, [doc]);
  // One page or drawn screen open alone: only what shows there is drawn, and can be picked (alone.ts).
  const alone = useView((s) => s.focusedFrame);
  const drawingNow = useView((s) => s.draw !== null || s.drawSelection.length > 0);
  const opened = useRef<{ id: string; before: ReadonlySet<string> } | null>(null);
  /** The drawing as the canvas shows it now. */
  const seen = useCallback((): Scene => {
    const scene = readScene(doc);
    const { focusedFrame: id, draw, drawSelection } = view.getState();
    if (!id) {
      opened.current = null;
      return scene;
    }
    if (opened.current?.id !== id) opened.current = { id, before: new Set(scene.children[""]) };
    const page = docApi.getState().frames.find((f) => f.id === id);
    return sceneAlone(scene, { id, page, drawing: draw !== null || drawSelection.length > 0, before: opened.current.before });
  }, [doc, view, docApi]);
  const [worldEl, setWorldEl] = useState<HTMLElement | null>(null);
  const [live, setLive] = useState<{ g: Gesture; step: Step; scene: Scene } | null>(null);
  /** The words being typed: `fresh` ones are not in the drawing yet, so typing them is one step of Undo. */
  const [editing, setEditing] = useState<{ layer: Extract<Layer, { kind: "text" | "note" }>; fresh: boolean } | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  const [layers, setLayers] = useState(seen);
  /** The pointer over the canvas, in window px: what is pasted goes there. */
  const pointer = useRef<Pt | null>(null);
  const nudged = useRef<{ at: number; ids: string } | null>(null);
  const dragRef = useRef<Drag | null>(null);
  const cancelRef = useRef<() => void>(() => {});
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
    () => bindSceneStorage(canvasScene(), { ...(loadScene ? { load: loadScene } : {}), ...(saveScene ? { save: saveScene } : {}) }),
    [loadScene, saveScene],
  );

  useEffect(() => {
    const sync = () => {
      const scene = seen();
      if (!dragRef.current) store.load(scene);
      setLayers(scene);
    };
    doc.on("afterTransaction", sync);
    sync();
    return () => doc.off("afterTransaction", sync);
  }, [doc, store, seen, alone, drawingNow]);

  // A drawn screen open alone is the one you are in: a click picks what is on it.
  useEffect(() => {
    const screen = alone && drawnScreens().some((s) => s.id === alone) ? alone : null;
    setScope(screen);
    return screen ? attachAlone(screen) : undefined;
  }, [alone]);

  // A layer whose words are being typed shows in the field instead.
  useEffect(() => {
    const l = editing && !editing.fresh ? layers.layers[editing.layer.id] : undefined;
    if (!l) return;
    store.load({ ...layers, layers: { ...layers.layers, [l.id]: { ...l, hidden: true } } });
    return () => store.load(seen());
  }, [editing, layers, store, seen]);

  // The picked layers outlined in the renderer, and kept to what is still there after an undo.
  useEffect(() => {
    store.select(selection.map((r) => r.id));
  }, [store, selection]);
  useEffect(() => {
    const live = selRef.current.filter((r) => layers.layers[r.id]);
    if (live.length !== selRef.current.length) view.getState().setDrawSelection(live.map((r) => refOf(layers.layers[r.id]!)));
  }, [layers, view]);

  // The motion on the drawn elements (#1600, DX-13), previewed live: hovering or pressing a draft element plays its state.
  const { loadDraftMotion } = commands;
  useEffect(() => {
    let live = true;
    loadDraftMotion?.().then(
      (m) => live && store.setMotionCss(draftMotionPreviewCss(m as Parameters<typeof draftMotionPreviewCss>[0])),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [loadDraftMotion, store]);

  // A project component in a drawing renders as the app's own render of it (the Library's harness page, #1794).
  const cellUrl = commands.system?.cellUrl;
  useEffect(() => {
    setProjectComponentSrc(cellUrl ? (c, props) => cellUrl(c, props, null) : null);
    return () => setProjectComponentSrc(null);
  }, [cellUrl]);

  // The project's tokens as CSS custom properties, so a drawing follows the project's own colours.
  useEffect(() => {
    let live = true;
    commands.getTokens?.().then(
      (ts) => live && store.setTokens(Object.fromEntries(ts.filter((t) => t.name.startsWith("--")).map((t) => [t.name, t.value]))),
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
        if (s.selection !== p.selection && s.selection.length && view.getState().drawSelection.length) view.getState().setDrawSelection([]);
      }),
    [overlayStore, view],
  );
  // The scope goes when the layer entered does.
  useEffect(() => {
    if (scope && !layers.layers[scope]) setScope(null);
  }, [layers, scope]);

  const select = useCallback(
    (ids: readonly string[]) => {
      const scene = readScene(doc);
      view.getState().setDrawSelection(ids.flatMap((id) => (scene.layers[id] ? [refOf(scene.layers[id]!)] : [])));
    },
    [doc, view],
  );

  const write = useCallback(
    (ops: readonly SceneOp[]) => {
      nudged.current = null;
      doc.transact(() => ops.forEach((op) => applyOp(doc, op, CANVAS_ORIGIN)), CANVAS_ORIGIN);
    },
    [doc],
  );
  /** One change, one step of Undo, with the arrows that stick to what it moves. */
  const run = useCallback((ops: readonly SceneOp[]) => write(withArrows(readScene(doc), ops)), [doc, write]);

  // A drawing the agent made goes beside the one it came from, picked and in the next message.
  useEffect(() => {
    const onMade = (e: Event) => {
      const { drawing, from } = (e as CustomEvent<MadeDrawing>).detail;
      const pages = docApi.getState().frames.map(({ x, y, w, h }) => ({ x, y, w, h }));
      const { ops, ids } = redrawOps(readScene(doc), from, drawing, pages);
      if (!ids.length) return;
      write(ops);
      const scene = readScene(doc);
      // The screen it was made from is open alone: the new one opens in its place, which also puts it in the message.
      const open = view.getState().focusedFrame;
      const screen = open && from.includes(open) ? ids.find((id) => isDrawnScreen(scene.layers[id])) : undefined;
      if (screen) return view.getState().focusDrawing(screen);
      attach(scene, ids);
      const el = root.current;
      // With one page open alone, it stays open: the drawing is there on the way out.
      if (!el || open) return;
      select(ids);
      const shown = [...from.filter((id) => scene.layers[id]), ...ids];
      const { zoom } = view.getState().camera;
      createPanelCamera(view, () => ({ w: el.clientWidth, h: el.clientHeight })).fly(
        fitBox(unionBox(scene, shown), el.clientWidth, el.clientHeight, canvasSafeArea(el), zoom),
      );
    };
    window.addEventListener(DRAWING_MADE_EVENT, onMade);
    return () => window.removeEventListener(DRAWING_MADE_EVENT, onMade);
  }, [doc, docApi, root, select, view, write]);

  // Arrange (WF-3, DR-4) on the picked drawn layers, from a key or from ⌘K: each command is one transaction, so one undo
  // step. Copy takes the picked layers; paste puts them in the picked frame (or where they came from). False: nothing to do.
  const arrange = useCallback(
    (a: ArrangeVerb): boolean => {
      const scene = readScene(doc);
      const ids = view
        .getState()
        .drawSelection.map((r) => r.id)
        .filter((id) => scene.layers[id]);
      if (a === "paste") {
        if (!clip) return false;
        const one = ids.length === 1 ? scene.layers[ids[0]!] : undefined;
        // Into the picked frame; with another layer picked, beside it in its frame; with nothing picked, where it came from.
        const into = one ? (one.kind === "frame" ? one.id : one.parent) : undefined;
        const { ops, ids: made } = pasteOps(scene, clip, into);
        if (!ops.length) return false;
        // On the canvas a copy lands under the pointer, not on top of what it was copied from.
        const el = root.current;
        if (el && ops[0]!.op === "create" && ops[0]!.layer.parent === null) {
          const after = preview(scene, ops);
          const b = unionBox(after, made);
          const r = el.getBoundingClientRect();
          const p = pointer.current
            ? toCanvas(view.getState().camera, pointer.current.x - r.left, pointer.current.y - r.top)
            : { x: b.x + b.w / 2 + 10, y: b.y + b.h / 2 + 10 };
          ops.push(...moveOps(after, made, { x: p.x - b.x - b.w / 2, y: p.y - b.y - b.h / 2 }, undefined));
        }
        run(ops);
        select(made);
        return true;
      }
      if (!ids.length) return false;
      if (a === "copy") {
        clip = copyClip(scene, ids);
        return !!clip;
      }
      if (a === "cut") {
        clip = copyClip(scene, ids);
        run(ids.map((id) => ({ op: "delete", id })));
        select([]);
        return true;
      }
      if (a === "copy-look") {
        look = scene.layers[ids[0]!]!;
        return true;
      }
      if (a === "paste-look") {
        const ops = look ? lookOps(scene, look, ids) : [];
        if (ops.length) run(ops);
        return true;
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
    [doc, view, root, run, select],
  );

  // A drawing's own menu.
  useEffect(() => {
    if (!editable) return;
    const item = (id: string, label: string, does: ArrangeVerb, more: { group?: boolean; danger?: boolean } = {}) => ({
      id,
      label,
      keys: ARRANGE_COMMANDS.find((c) => c.does === does || JSON.stringify(c.does) === JSON.stringify(does))?.key,
      ...more,
      run: () => void arrange(does),
    });
    return registerMenu("drawing", () => {
      const { layers: all } = readScene(doc);
      const picked = view.getState().drawSelection.flatMap((r) => all[r.id] ?? []);
      return [
        item("copy", "Copy", "copy"),
        item("cut", "Cut", "cut"),
        ...(clip ? [item("paste", "Paste", "paste")] : []),
        item("duplicate", "Duplicate", "duplicate"),
        item("copy-look", "Copy its look", "copy-look", { group: true }),
        ...(look ? [item("paste-look", "Paste the look", "paste-look")] : []),
        item("front", "Bring to front", { z: "front" }, { group: true }),
        item("forward", "Bring forward", { z: "forward" }),
        item("backward", "Send backward", { z: "backward" }),
        item("back", "Send to back", { z: "back" }),
        ...(picked.length > 1 ? [item("group", "Group", "group", { group: true })] : []),
        ...(picked.some(isGroup) ? [item("ungroup", "Ungroup", "ungroup", { group: picked.length < 2 })] : []),
        ...(picked.length === 1 && isDrawnScreen(picked[0])
          ? [{ id: "focus", label: "Focus", group: true, run: () => view.getState().focusDrawing(picked[0]!.id) }]
          : []),
        item("lock", picked.every((l) => l.locked) ? "Unlock" : "Lock", { flag: "locked" }, { group: true }),
        item("hide", "Hide", { flag: "hidden" }),
        {
          id: "delete",
          label: "Delete",
          keys: "⌫",
          danger: true,
          run: () => {
            run(picked.map((l) => ({ op: "delete", id: l.id })));
            select([]);
          },
        },
      ];
    });
  }, [editable, arrange, doc, view, run, select]);

  // Every arrange command in ⌘K, its key on its row.
  useEffect(() => {
    if (!editable) return;
    const off = ARRANGE_COMMANDS.map((c) => registerCommand({ name: c.name, description: c.description, key: c.key, run: () => void arrange(c.does) }));
    return () => off.forEach((f) => f());
  }, [editable, arrange]);

  // The Library drops a component card here when no live screen is under it (or a drawn frame is): a component layer, centred
  // on the pointer, in the frame under it.
  useEffect(
    () =>
      registerSceneDrop({
        frameUnder: (x, y) => {
          const r = root.current?.getBoundingClientRect();
          return !!r && frameAt(seen(), toCanvas(view.getState().camera, x - r.left, y - r.top)) !== null;
        },
        put: (c, x, y) => {
          const r = root.current?.getBoundingClientRect();
          if (!r || !editable) return;
          const scene = seen();
          const p = toCanvas(view.getState().camera, x - r.left, y - r.top);
          const parent = frameAt(scene, p);
          const o = parent ? absOrigin(scene, parent) : { x: 0, y: 0 };
          const id = newLayerId();
          const box = { x: Math.round(p.x - COMPONENT_DROP_SIZE.w / 2 - o.x), y: Math.round(p.y - COMPONENT_DROP_SIZE.h / 2 - o.y), ...COMPONENT_DROP_SIZE };
          run([{ op: "create", layer: { id, kind: "component", name: c.name, parent, box, component: c.name, ...(c.props ? { props: c.props } : {}) } }]);
          select([id]);
        },
      }),
    [root, view, seen, editable, run, select],
  );

  // Select mode and draw mode share one dispatcher on the canvas root, in the capture phase, so the canvas's own press (pan,
  // marquee, a frame, an element) only ever sees what this left. Priority: chrome > the draw tool in hand > a scene layer >
  // (the overlay's element, then the frame: the canvas's own) > the empty canvas.
  useEffect(() => {
    const el = root.current;
    if (!el || !editable) return;
    const zoom = () => view.getState().camera.zoom;
    const toWorld = (q: Pt): Pt => {
      const r = el.getBoundingClientRect();
      return toCanvas(view.getState().camera, q.x - r.left, q.y - r.top);
    };
    const at = (e: { clientX: number; clientY: number }): Pt => toWorld({ x: e.clientX, y: e.clientY });
    let raf = 0;

    const strokeTo = (d: Drag, g: Extract<Gesture, { kind: "draw" }>, p: Pt, held: Held) => {
      const step = 4 / zoom();
      if (held.shift) {
        // Straight from where ⇧ went down, for as long as it is held.
        d.run ??= g.path;
        g.path = [...d.run, ...straight(d.run.at(-1)!, p, step)];
        return;
      }
      delete d.run;
      const last = g.path.at(-1)!;
      if (Math.hypot(p.x - last.x, p.y - last.y) * zoom() >= 1.5) g.path.push(p);
    };
    const eraseTo = (d: Drag, g: Extract<Gesture, { kind: "erase" }>, a: Pt, b: Pt) => {
      for (const p of [a, ...straight(a, b, ERASER / zoom())]) {
        eraseOver(d.scene, g, p, ERASER / zoom());
      }
    };

    const stepNow = (d: Drag): Step => stepOf(d.scene, d.g, toWorld(d.at), d.held, zoom(), drawings.getState());
    const paint = () => {
      const d = dragRef.current;
      if (!d?.on) return;
      const step = stepNow(d);
      const scene = preview(d.scene, step.shows ?? step.ops);
      showGuides(step.guides);
      store.load(scene);
      if (d.g.kind === "move") store.select(step.made ?? d.g.ids);
      setLive({ g: d.g, step, scene });
    };
    /** A drag held at the canvas's edge moves the canvas along. */
    const edgePan = (d: Drag): boolean => {
      if (!d.on || d.g.kind === "erase" || d.g.kind === "rotate" || (d.g.kind === "draw" && isStroke(d.g.tool))) return false;
      const r = el.getBoundingClientRect();
      const s = canvasSafeArea(el);
      const by = (v: number, lo: number, hi: number) => {
        const over = v < lo + EDGE ? lo + EDGE - v : v > hi - EDGE ? hi - EDGE - v : 0;
        return Math.sign(over) * Math.min(1, Math.abs(over) / EDGE) * EDGE_SPEED;
      };
      // The panels cover the canvas's sides: its edge is theirs. A drag that began near an edge has to go on towards it.
      const dx = by(d.at.x, r.left + s.left - 24, r.right - s.right + 24);
      const dy = by(d.at.y, r.top, r.bottom);
      const x = dx * (d.from.x - d.at.x) > 0 ? dx : 0;
      const y = dy * (d.from.y - d.at.y) > 0 ? dy : 0;
      if (!x && !y) return false;
      const c = view.getState().camera;
      view.getState().setCamera({ ...c, x: c.x + x, y: c.y + y }, "user");
      return true;
    };
    const tick = () => {
      raf = 0;
      paint();
      if (dragRef.current && edgePan(dragRef.current)) soon();
    };
    const soon = () => {
      raf ||= requestAnimationFrame(tick);
    };
    const offCamera = view.subscribe((s, was) => {
      if (s.camera !== was.camera && dragRef.current) soon();
    });

    const begin = (e: PointerEvent, scene: Scene, g: Gesture, more: Partial<Drag> = {}) => {
      const from = { x: e.clientX, y: e.clientY };
      dragRef.current = { g, scene, pointer: e.pointerId, from, at: from, held: heldIn(e), space: false, on: false, ...more };
      setHover(null);
      try {
        el.setPointerCapture(e.pointerId); // a live page under the pointer would take the moves
      } catch {
        // No such pointer (a synthetic event): the drag still follows moves over the window.
      }
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", cancel);
      if (more.on) soon();
    };
    const stop = () => {
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
      showGuides([]);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", cancel);
    };
    const cancel = () => {
      stop();
      if (!dragRef.current) return;
      dragRef.current = null;
      setLive(null);
      store.load(seen());
      store.select(selRef.current.map((r) => r.id));
    };
    cancelRef.current = cancel;
    const moveTo = (d: Drag, e: PointerEvent) => {
      const was = toWorld(d.at);
      const { g } = d;
      d.held = heldIn(e);
      if (g.kind === "draw" && isStroke(g.tool)) {
        // Every place the pointer was, not one a frame: a fast curve stays a curve.
        const all = e.getCoalescedEvents?.() ?? [];
        for (const q of all.length ? all : [e]) strokeTo(d, g, at(q), d.held);
      }
      d.at = { x: e.clientX, y: e.clientY };
      const p = toWorld(d.at);
      if (g.kind === "erase" && (!g.tap || isDrag(d.from, d.at, 1))) {
        g.tap = null;
        eraseTo(d, g, was, p);
      }
      if (g.kind === "draw" && d.space) g.a = { x: g.a.x + p.x - was.x, y: g.a.y + p.y - was.y };
      d.on ||= isDrag(d.from, d.at, 1);
    };
    const onMove = (e: PointerEvent) => {
      const d = dragRef.current;
      if (!d || e.pointerId !== d.pointer) return;
      moveTo(d, e);
      soon();
    };
    const onUp = (e: PointerEvent) => {
      const d = dragRef.current;
      if (d && e.pointerId !== d.pointer) return;
      stop();
      // The click that ends this press is ours too: it must not select the frame or element under it.
      const eat = (ev: Event) => ev.stopPropagation();
      window.addEventListener("click", eat, true);
      setTimeout(() => window.removeEventListener("click", eat, true), 0);
      if (!d) return;
      moveTo(d, e);
      dragRef.current = null;
      setLive(null);
      const { g } = d;
      // A click with a pen is a slip, not a dot.
      const slip = g.kind === "draw" && isStroke(g.tool) && !g.path.some((q) => isDrag(g.a, q, zoom()));
      const step = d.on && !slip ? stepNow(d) : null;
      const ops = step ? step.ops : g.kind === "draw" ? clickOps(d.scene, g.tool, g.a, g.id, zoom(), drawings.getState()) : [];
      if (!step) d.click?.();
      if (g.kind === "draw") {
        const [first] = ops;
        const made = first?.op === "create" ? first.layer : null;
        if (made?.kind === "text" || made?.kind === "note") {
          const words = { ...made, text: "", ...(made.kind === "note" && author ? { author } : {}) };
          setEditing({ layer: words, fresh: true });
          view.getState().endGesture();
          return;
        }
        if (!made) return store.load(seen());
        write(ops);
        attach(readScene(doc), [made.id]);
        // A one-shot tool is done and what it made is picked; the pens and a locked tool stay, with nothing in their way.
        view.getState().endGesture();
        if (view.getState().draw === null) select([made.id]);
        return;
      }
      if (ops.length) write(ops);
      else store.load(seen());
      if (step?.made) select(step.made);
    };
    const pagesHere = () => {
      const id = view.getState().focusedFrame;
      return docApi.getState().frames.filter((f) => !id || f.id === id);
    };
    /** What a drag of `ids` snaps to: what is beside them on screen, and the drawn screen they are in. */
    const snapsOf = (scene: Scene, parentId: string | null, ids: readonly string[], pages: boolean) => {
      const seen = viewRect(view.getState().camera, el.clientWidth, el.clientHeight);
      const sibs = (scene.children[parentId ?? ""] ?? []).flatMap((id) => {
        const l = scene.layers[id];
        return !l || l.hidden || "points" in l || ids.includes(id) ? [] : [{ ...absOrigin(scene, id), w: l.box.w, h: l.box.h }];
      });
      const others = onScreen([...sibs, ...(pages && !parentId ? pagesHere().map(({ x, y, w, h }) => ({ x, y, w, h })) : [])], seen);
      const l = parentId ? scene.layers[parentId] : undefined;
      return { others, ...(l ? { parent: { ...absOrigin(scene, l.id), w: l.box.w, h: l.box.h } } : {}) };
    };
    /** By geometry: a line where it runs, an empty shape by its outline when there is a page behind it. */
    const layerAt = (e: { clientX: number; clientY: number; target: EventTarget | null }): string | undefined => {
      const scene = seen();
      const p = at(e);
      const pad = 8 / zoom();
      const page = !!(e.target as Element | null)?.closest?.("[data-frame]");
      const hit = hitTest(scene, p, null, { x: 0, y: 0 }, pad, true, true) ?? (page ? null : hitTest(scene, p, null, { x: 0, y: 0 }, pad, true));
      // The drawn screen open alone is the ground here, as a page is: nothing picks it or drags it out of view.
      return hit === null || hit === view.getState().focusedFrame ? undefined : hit;
    };
    /** The picked empty shape or group the point is in: it can be dragged by its inside too. */
    const pickedAt = (scene: Scene, p: Pt): string | undefined =>
      selRef.current
        .map((r) => r.id)
        .find((id) => {
          const l = scene.layers[id];
          if (!l || l.locked || !(isHollow(l) || isGroup(l))) return false;
          const o = absOrigin(scene, id);
          return p.x >= o.x && p.x <= o.x + l.box.w && p.y >= o.y && p.y <= o.y + l.box.h;
        });
    const CHROME = "button, input, textarea, select, a, [role=menu], [role=dialog], .ed-isl, .ed-minimap, .ed-pages, .ed-dc-edit, .ed-icom";
    const onDown = (e: PointerEvent) => {
      if (!el.contains(e.target as Node)) return;
      const target = e.target as Element | null;
      if (!target || dragRef.current) return;
      if (editing) {
        // A press away from the words being typed ends them.
        if (!target.closest(CHROME)) (document.activeElement as HTMLElement | null)?.blur?.();
        return;
      }
      if (e.button !== 0 || el.dataset.space !== undefined) return;
      // With a tool in hand a page's own bar is only something to draw over.
      const chrome = !!target.closest(CHROME) && !(toolRef.current && target.closest("[data-frame]"));
      const scene = seen();
      const p = at(e);
      // A selection handle: resize or turn the picked layers, or move one end of a line.
      const handle = (target.closest("[data-draw-handle]") as HTMLElement | null)?.dataset.drawHandle;
      if (handle && toolRef.current === null && selRef.current.length) {
        e.stopPropagation();
        e.preventDefault();
        const ids = selRef.current.map((r) => r.id).filter((id) => scene.layers[id] && !scene.layers[id]!.locked);
        if (!ids.length) return;
        const { box: base, turned } = handlesOf(scene, ids);
        const c = centreOf(base);
        const g: Gesture =
          handle === "start" || handle === "end"
            ? { kind: "end", id: ids[0]!, end: handle === "end" ? 1 : 0 }
            : handle === "rotate"
              ? { kind: "rotate", ids, c, a0: angleAt(c, p), base }
              : { kind: "resize", ids, a: p, handle: handle as Handle, base, turned, snaps: snapsOf(scene, scene.layers[ids[0]!]!.parent, ids, true) };
        begin(e, scene, g);
        return;
      }
      const hit = chrome ? undefined : (layerAt(e) ?? (toolRef.current === null ? pickedAt(scene, p) : undefined));
      const t = toolRef.current;
      const press = pressTarget({ chrome, tool: t !== null, layer: !!hit, element: false, frame: false });
      if (press === "chrome") return;
      if (press === "tool") {
        e.stopPropagation();
        e.preventDefault();
        if (selRef.current.length) select([]);
        if (t === "eraser") {
          const g = eraseAt(scene, p, ERASER / zoom());
          // The drawn screen open alone stays: only what is on it is rubbed out.
          if (g.tap === view.getState().focusedFrame) g.tap = null;
          begin(e, scene, g, { on: true });
        } else {
          const snaps = snapsOf(scene, t === "note" ? null : frameAt(scene, p), [], t === "frame");
          begin(e, scene, { kind: "draw", tool: t!, id: newLayerId(), a: p, path: [p], snaps }, isStroke(t!) ? { on: true } : {});
        }
      } else if (press === "layer") {
        // Scene layers win over what is under them (an app frame, its elements). A click picks the top layer in the current
        // scope (⌘-click the deepest); ⇧ adds; dragging a picked layer moves it.
        e.stopPropagation();
        e.preventDefault(); // no mousedown after it: the frame under the layer is not picked
        const inside = !layerAt(e);
        const id = inside ? hit! : pickInScope(scene, hit!, scopeRef.current, e.metaKey || e.ctrlKey);
        const cur = selRef.current.map((r) => r.id);
        const next = e.shiftKey && !inside ? (cur.includes(id) ? cur.filter((i) => i !== id) : [...cur, id]) : cur.includes(id) ? cur : [id];
        select(next);
        const ids = next.filter((i) => scene.layers[i] && !scene.layers[i]!.locked);
        if (!ids.length) return;
        const parent = scene.layers[ids[0]!]!.parent;
        begin(
          e,
          scene,
          { kind: "move", ids, a: p, base: unionBox(scene, ids), from: parent, copies: [], snaps: snapsOf(scene, parent, ids, true) },
          // A click in the middle of an empty shape lets go of it; one of several picked, a click picks alone.
          { click: () => (inside ? select([]) : !e.shiftKey && next.length > 1 && select([id])) },
        );
      } else {
        // The empty canvas: the person's click clears the drawn selection (and the canvas's own press goes on).
        if (!e.shiftKey && !target.closest("[data-frame], .ed-note, [data-connector]") && selRef.current.length) select([]);
      }
    };
    // Double-click: a frame is entered (its children are picked from then on), text and notes are edited; Esc goes back up.
    const onDbl = (e: MouseEvent) => {
      if (!el.contains(e.target as Node) || (e.target as Element).closest(CHROME)) return;
      const hit = layerAt(e);
      if (!hit || toolRef.current !== null || editing) return;
      e.stopPropagation();
      e.preventDefault();
      const scene = seen();
      const top = pickInScope(scene, hit, scopeRef.current, false);
      const l = scene.layers[top];
      if (l?.kind === "text" || l?.kind === "note") return setEditing({ layer: l, fresh: false });
      if (l?.kind === "frame") {
        setScope(top);
        select([pickInScope(scene, hit, top, false)]);
      }
    };
    const onContext = (e: MouseEvent) => {
      if (!el.contains(e.target as Node) || (e.target as Element).closest(CHROME) || toolRef.current !== null || editing) return;
      const hit = layerAt(e);
      if (!hit) return;
      e.stopPropagation();
      e.preventDefault();
      const id = pickInScope(readScene(doc), hit, scopeRef.current, false);
      if (!selRef.current.some((r) => r.id === id)) select([id]);
      // After the pick has reached the menu's items.
      requestAnimationFrame(() => openMenu("drawing", e.clientX, e.clientY));
    };
    // What a press would pick, or an arrow would stick to, is outlined under the pointer.
    let look = 0;
    const onOver = (e: PointerEvent) => {
      const over = el.contains(e.target as Node) && !(e.target as Element).closest(CHROME);
      pointer.current = over ? { x: e.clientX, y: e.clientY } : null;
      if (dragRef.current || look) return;
      look = requestAnimationFrame(() => {
        look = 0;
        const t = toolRef.current;
        const { tool: hand } = view.getState();
        let id: string | null = null;
        if (over && !e.buttons && !dragRef.current && el.dataset.space === undefined) {
          const scene = seen();
          if (t === "arrow" || t === "line") id = stickTo(scene, at(e), { x: Infinity, y: Infinity }, zoom());
          else if (t === null && hand !== "comment") {
            const hit = layerAt(e);
            id = hit ? pickInScope(scene, hit, scopeRef.current, e.metaKey || e.ctrlKey) : null;
          }
        }
        setHover(id);
      });
    };
    // The keys held change the drag under way at once, without waiting for the pointer.
    const onHeld = (e: KeyboardEvent) => {
      const d = dragRef.current;
      if (!d) return;
      if (e.key === " ") {
        d.space = e.type === "keydown";
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      d.held = heldIn(e);
      soon();
    };
    // On the window, capturing: ahead of every listener of the canvas and the overlay (which also take presses in the capture phase).
    window.addEventListener("pointerdown", onDown, true);
    window.addEventListener("dblclick", onDbl, true);
    window.addEventListener("contextmenu", onContext, true);
    window.addEventListener("pointermove", onOver, { passive: true });
    window.addEventListener("keydown", onHeld, true);
    window.addEventListener("keyup", onHeld, true);
    return () => {
      window.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("dblclick", onDbl, true);
      window.removeEventListener("contextmenu", onContext, true);
      window.removeEventListener("pointermove", onOver);
      window.removeEventListener("keydown", onHeld, true);
      window.removeEventListener("keyup", onHeld, true);
      if (look) cancelAnimationFrame(look);
      offCamera();
      cancel();
    };
  }, [root, view, doc, docApi, store, seen, author, editable, editing, write, select]);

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
          !!e.target.closest('[role="listbox"], [role="tree"], [role="dialog"], [role="alertdialog"], .ed-insp, .ed-isl, .ed-pop, .e-sheet'));
      // Esc: the composer's own first (a text field has it), then a menu, then the ladder.
      if (e.key === "Escape") {
        if (inUi || v.popover) return;
        const step = escStep(v, {
          gesture: !!dragRef.current,
          scope: scopeRef.current === v.focusedFrame ? null : scopeRef.current,
          selection: v.drawSelection.length,
        });
        if (step === "none") return;
        eat();
        if (step === "gesture") cancelRef.current();
        else if (step === "end-tool") v.leaveDraw();
        else if (step === "up-scope") {
          const up = layers.layers[scopeRef.current!]?.parent ?? null;
          setScope(up);
          select(up ? [up] : []);
        } else if (step === "clear-selection") select([]);
        return;
      }
      // An open menu or panel/inspector control takes the keys (typing filters it; F on a Screens row focuses the screen).
      if (inUi) return;
      if ((e.key === "Delete" || e.key === "Backspace") && !mod && v.drawSelection.length) {
        eat();
        const scene = readScene(doc);
        run(v.drawSelection.filter((r) => scene.layers[r.id]).map((r) => ({ op: "delete" as const, id: r.id })));
        select([]);
        return;
      }
      // Arrange (WF-3, DR-4): each command is one transaction, so one undo step.
      const a = v.drawSelection.length && !dragRef.current ? arrangeFor(e) : null;
      if (a) {
        if (arrange(a) || a !== "duplicate") eat();
        return;
      }
      // ⌘C and ⌘V: drawn layers between frames (only with drawn layers picked, or layers copied and no element picked).
      if (mod && e.altKey && !e.shiftKey && (e.code === "KeyC" || e.code === "KeyV") && v.drawSelection.length && !dragRef.current) {
        eat();
        arrange(e.code === "KeyC" ? "copy-look" : "paste-look");
        return;
      }
      // ⌘A with a drawing picked or a tool in hand: every drawing here, not the pages.
      if (mod && !e.altKey && !e.shiftKey && e.code === "KeyA" && (v.drawSelection.length || v.draw !== null) && !dragRef.current) {
        eat();
        v.leaveDraw();
        select((layers.children[scopeRef.current ?? ""] ?? []).filter((id) => !layers.layers[id]?.hidden && !layers.layers[id]?.locked));
        return;
      }
      if (mod && !e.altKey && !e.shiftKey && (e.code === "KeyC" || e.code === "KeyX" || e.code === "KeyV") && !dragRef.current) {
        if (e.code === "KeyX" && v.drawSelection.length) {
          eat();
          arrange("cut");
          return;
        }
        if (e.code === "KeyC" && v.drawSelection.length) {
          eat();
          arrange("copy");
          return;
        }
        if (e.code === "KeyV" && clip && !overlayStore?.getState().selection.length && arrange("paste")) {
          eat();
          return;
        }
      }
      // Enter, ⇧Enter, Tab and ⇧Tab walk the drawn tree (WF-3): into a frame (or edit a text or note), up to the parent,
      // to the next or previous sibling. The picked layer's handles show where focus is.
      if ((e.key === "Enter" || e.key === "Tab") && !mod && !e.altKey && v.drawSelection.length === 1 && !dragRef.current) {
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
          if (l.kind === "text" || l.kind === "note") return setEditing({ layer: l, fresh: false });
          const kids = (layers.children[id] ?? []).filter((k) => !layers.layers[k]?.hidden);
          if (!kids.length) return;
          setScope(id);
          select([kids[kids.length - 1]!]);
        } else {
          const sibs = (layers.children[l.parent ?? ""] ?? []).filter((k) => !layers.layers[k]?.hidden);
          const i = sibs.indexOf(id);
          const n = sibs.length;
          if (n > 1) select([sibs[(i + (e.shiftKey ? -1 : 1) + n) % n]!]);
        }
        return;
      }
      // Arrows nudge the picked layers 1 px, ⇧ 10 px: one undo step each, each layer staying in its frame.
      const arrow = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
      if (arrow && !mod && !e.altKey && v.drawSelection.length && !dragRef.current) {
        eat();
        const by = e.shiftKey ? 10 : 1;
        const ids = v.drawSelection.map((r) => r.id);
        const ops = moveOps(readScene(doc), ids, { x: arrow[0]! * by, y: arrow[1]! * by }, undefined);
        // A key held, or pressed again right away, is one move.
        const { undo } = canvasScene();
        const was = nudged.current;
        const now = performance.now();
        if (was && was.ids === ids.join() && now - was.at < NUDGE_MS) undo.captureTimeout = NUDGE_MS * 2;
        run(ops);
        undo.captureTimeout = 0;
        nudged.current = { at: now, ids: ids.join() };
        return;
      }
      if (mod || e.altKey || dragRef.current) return;
      if (k === "q" && !e.shiftKey && v.draw !== null) {
        eat();
        v.toggleDrawLock();
      } else {
        const key = TOOL_KEYS[e.shiftKey ? `⇧${k}` : k];
        // 1 to 9 and 0: how see-through the picked layers are, 10% to 100%.
        if (!key && !e.shiftKey && /^\d$/.test(k) && v.drawSelection.length) {
          eat();
          const opacity = k === "0" ? 1 : Number(k) / 10;
          run(
            v.drawSelection.flatMap((r): SceneOp[] =>
              layers.layers[r.id] ? [{ op: "update", id: r.id, patch: { style: { ...layers.layers[r.id]!.style, opacity } } }] : [],
            ),
          );
          return;
        }
        // With an element selected, L is its lock, not the Arrow tool (from inside draw mode it is still the tool).
        const element = key === "arrow" && v.draw === null && !!overlayStore?.getState().selection.length;
        if (key && !element && !(key === "frame" && v.draw === null && v.selected)) {
          eat();
          v.setDraw(key);
        }
      }
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [view, doc, editable, editing, layers, run, select, overlayStore, arrange]);

  const shown = live?.scene ?? layers;
  const picked = selection.filter((r) => shown.layers[r.id] && !shown.layers[r.id]!.locked).map((r) => r.id);
  const only = picked.length === 1 ? shown.layers[picked[0]!] : undefined;
  const line = only?.kind === "arrow" || only?.kind === "line" ? only : undefined;
  // The selection's box and handles: with nothing going on, and round what is being resized or turned.
  const shaping = live?.g.kind === "resize" || live?.g.kind === "rotate";
  const free = tool === null && !editing && picked.length > 0;
  const { box, turned } = handlesOf(shown, picked);
  const swing = live?.g.kind === "rotate" && picked.length > 1 ? Number.parseInt(live.step.says!.text, 10) : 0;
  const frame = swing && live?.g.kind === "rotate" ? live.g.base : box;
  const zoom = view.getState().camera.zoom;
  const says = live?.step.says;
  const outlined = [...new Set([...(live ? live.step.sticks : hover ? [hover] : []), ...(line && !live ? [line.id] : [])])];
  const into = live?.step.into && shown.layers[live.step.into] ? unionBox(shown, [live.step.into]) : null;
  if (!worldEl) return null;
  return createPortal(
    <div className="ed-draw" data-testid="editor-draw-layer" data-live={live ? live.g.kind : undefined}>
      <SceneView store={store} onExpand={view.getState().focusDrawing} />
      {outlined.map((id) => (
        <Outline key={id} scene={shown} id={id} />
      ))}
      {into && (
        <div
          className="ed-draw-drop"
          data-testid="editor-draw-drop"
          data-into={live!.step.into}
          style={{ left: into.x, top: into.y, width: into.w, height: into.h }}
        />
      )}
      {free && line && (!live || live.g.kind === "end") && (
        <div className="ed-draw-ends">
          {lineEnds(shown, line).map((p, i) => (
            <span
              key={i}
              className="ed-draw-handle"
              data-draw-handle={i ? "end" : "start"}
              data-testid={`editor-draw-handle-${i ? "end" : "start"}`}
              style={{ left: p.x, top: p.y }}
            />
          ))}
        </div>
      )}
      {free && !line && (!live || shaping) && (
        <div
          className="ed-draw-handles"
          data-testid="editor-draw-handles"
          data-resizing={live?.g.kind === "resize" ? "" : undefined}
          data-small={Math.min(frame.w, frame.h) * zoom < 24 ? "" : undefined}
          style={{
            left: frame.x,
            top: frame.y,
            width: frame.w,
            height: frame.h,
            ...(turned || swing ? { transform: `rotate(${turned || swing}deg)` } : {}),
          }}
          data-turn={live?.g.kind === "rotate" ? live.step.says!.text : undefined}
        >
          {selection.some((r) => r.kind !== "frame") && (
            <span className="ed-draw-handle ed-draw-rotate" data-draw-handle="rotate" data-testid="editor-draw-handle-rotate" aria-label="Rotate" />
          )}
          {HANDLES.map((h) => (
            <span key={h} className="ed-draw-handle" data-draw-handle={h} data-testid={`editor-draw-handle-${h}`} style={{ cursor: cursorOf(h, turned) }} />
          ))}
        </div>
      )}
      {says && (
        <span
          className="k-measure k-readout ed-draw-says"
          data-testid="editor-draw-size"
          style={{ left: says.box.x + says.box.w / 2, top: says.box.y + says.box.h }}
        >
          {says.text}
        </span>
      )}
      {editing && (
        <TextEdit
          key={editing.layer.id}
          layer={editing.layer}
          origin={
            editing.fresh && editing.layer.parent
              ? { x: absOrigin(layers, editing.layer.parent).x + editing.layer.box.x, y: absOrigin(layers, editing.layer.parent).y + editing.layer.box.y }
              : editing.fresh
                ? editing.layer.box
                : absOrigin(layers, editing.layer.id)
          }
          onDone={(text, size) => {
            const { layer, fresh } = editing;
            setEditing(null);
            const now = readScene(doc).layers[layer.id];
            // Words keep the room they took; a box drawn for them, or a note, only ever gets taller.
            const hugs = layer.kind === "text" && layer.sizing?.w === "hug";
            const box = { ...(now ?? layer).box, ...(hugs ? size : { h: layer.kind === "note" ? Math.max(layer.box.h, size.h) : size.h }) };
            if (fresh) {
              if (text.trim()) {
                run([{ op: "create", layer: { ...layer, text, box } }]);
                attach(readScene(doc), [layer.id]);
                if (view.getState().draw === null) select([layer.id]);
              }
            } else if (now) {
              if (!text.trim()) run([{ op: "delete", id: layer.id }]);
              else if (text !== layer.text) run([{ op: "update", id: layer.id, patch: { text, box } }]);
            }
            root.current?.focus({ preventScroll: true });
          }}
        />
      )}
    </div>,
    worldEl,
  );
}

/** The outline of a layer the pointer is on, or an arrow sticks to: its own shape, one line wide on screen. */
function Outline({ scene, id }: { scene: Scene; id: string }) {
  const l = scene.layers[id];
  if (!l) return null;
  const { x, y } = absOrigin(scene, id);
  const { w, h, rotation } = l.box;
  const d = l.kind === "pencil" ? strokePath(l.points) : "points" in l ? `M${l.points[0].join(" ")}L${l.points[1].join(" ")}` : null;
  return (
    <svg
      className="ed-draw-outline"
      aria-hidden="true"
      data-testid="editor-draw-outline"
      style={{ left: x, top: y, width: w, height: h, ...(rotation ? { transform: `rotate(${rotation}deg)` } : {}) }}
    >
      {d ? <path d={d} /> : l.kind === "ellipse" ? <ellipse cx="50%" cy="50%" rx="50%" ry="50%" /> : <rect width="100%" height="100%" />}
    </svg>
  );
}
