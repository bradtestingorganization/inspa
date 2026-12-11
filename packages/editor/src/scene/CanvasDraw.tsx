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
 * Not here yet (DR-3…DR-6, DR-8, DR-9): resize handles and snapping, the layer tree, Stack and Grid, the inspector's Draw
 * section, pen, pencil and image, the project's own components, and Make this from a drawing into code.
 */
import { type RefObject, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { OverlayContext } from "../overlay/selection.js";
import type { Layer, Scene, SceneOp } from "@inspa/protocol";
import { toCanvas } from "../camera.js";
import { isTextField } from "../keys.js";
import { can } from "../people/roles.js";
import { useRole } from "../people/useRole.js";
import { useCommands, useView, useViewApi } from "../stores.js";
import type { DrawnRef } from "../view.js";
import { CANVAS_ORIGIN, bindSceneStorage, canvasScene } from "./canvasScene.js";
import { TOOL_KEYS, absOrigin, createFor, frameAt, hitTest, newLayerId, pencilOp, pickInScope, rectBetween, type Pt, type Rect, type Tool } from "./draw.js";
import { alignOps, distributeOps, duplicateOps, groupOps, ungroupOps, zOrderOps, type AlignEdge, type Axis, type ZMove } from "./arrange.js";
import { escStep, pressTarget } from "./mode.js";
import { COMPONENT_DROP_SIZE, registerSceneDrop } from "./sceneDrop.js";
import { createHostStore } from "./hostStore.js";
import { SceneView } from "./SceneView.js";
import { TextEdit } from "./TextEdit.js";
import { applyOp, readScene } from "./yscene.js";
import "./draw-layer.css";

type Drag = { kind: "draw"; tool: Tool; a: Pt; b: Pt; path?: Pt[] } | { kind: "move"; ids: string[]; a: Pt; d: Pt };

/** The ops of drawing a layer: the layer, and for a frame drawn on the canvas the top-level layers it covers move into it. */
export function drawOps(scene: Scene, tool: Tool, a: Pt, b: Pt, id?: string, path?: readonly Pt[]): SceneOp[] {
  // A note is always top level, a note on the canvas, never part of a frame; everything else starts in the frame under it.
  const parent = tool === "note" ? null : frameAt(scene, a);
  if (tool === "pencil") {
    // Freehand: the stroke the pointer made, a path layer in the scene (canvas-only like the rest of a drawing).
    const op = pencilOp(path ?? [a, b], parent, parent ? absOrigin(scene, parent) : { x: 0, y: 0 }, id);
    return op ? [op] : [];
  }
  const create = createFor(tool, a, b, parent, parent ? absOrigin(scene, parent) : { x: 0, y: 0 }, id);
  if (create.op !== "create") return [];
  const ops: SceneOp[] = [create];
  const f = create.layer;
  if (f.kind === "frame" && parent === null) {
    // A frame wraps what was drawn under it: every top-level layer wholly inside moves in, keeping its place on the canvas.
    for (const kid of scene.children[""] ?? []) {
      const l = scene.layers[kid];
      if (!l || l.hidden || l.kind === "note") continue; // a frame never takes a note in
      const inside = l.box.x >= f.box.x && l.box.y >= f.box.y && l.box.x + l.box.w <= f.box.x + f.box.w && l.box.y + l.box.h <= f.box.y + f.box.h;
      if (!inside) continue;
      ops.push({ op: "move", id: kid, parent: f.id });
      ops.push({ op: "update", id: kid, patch: { box: { ...l.box, x: l.box.x - f.box.x, y: l.box.y - f.box.y } } });
    }
  }
  return ops;
}

type ArrangeKey = "duplicate" | "group" | "ungroup" | { align: AlignEdge } | { distribute: Axis } | { z: ZMove };

const ALIGN_CODES: Readonly<Record<string, AlignEdge>> = { KeyA: "left", KeyD: "right", KeyH: "hcenter", KeyW: "top", KeyS: "bottom", KeyV: "vcenter" };

/**
 * The arrange command a key press names, as in Figma: ⌘D duplicate, ⌘G group, ⇧⌘G ungroup, ⌘] and ⌘[ forward and
 * backward, ⌥⌘] and ⌥⌘[ front and back, ⌥A ⌥D ⌥H ⌥W ⌥S ⌥V align, ⌃⌥H and ⌃⌥V distribute. By `code`, since ⌥ changes `key`.
 */
export function arrangeFor(e: Pick<KeyboardEvent, "code" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">): ArrangeKey | null {
  const cmd = e.metaKey || (e.ctrlKey && !e.altKey);
  if (cmd && !e.altKey && !e.shiftKey && e.code === "KeyD") return "duplicate";
  if (cmd && !e.altKey && e.code === "KeyG") return e.shiftKey ? "ungroup" : "group";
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
    () => bindSceneStorage(canvasScene(), { ...(loadScene ? { load: loadScene } : {}), ...(saveScene ? { save: saveScene } : {}) }),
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
    if (live.length !== selRef.current.length) view.getState().setDrawSelection(live.map((r) => refOf(layers.layers[r.id]!)));
  }, [layers, view]);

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

  const setDragBoth = useCallback((d: Drag | null) => {
    dragRef.current = d;
    setDrag(d);
  }, []);

  const select = useCallback(
    (ids: readonly string[]) => {
      const scene = readScene(doc);
      view.getState().setDrawSelection(ids.flatMap((id) => (scene.layers[id] ? [refOf(scene.layers[id]!)] : [])));
    },
    [doc, view],
  );

  const run = useCallback((ops: SceneOp[]) => doc.transact(() => ops.forEach((op) => applyOp(doc, op, CANVAS_ORIGIN)), CANVAS_ORIGIN), [doc]);

  // The Library drops a component card here when no live screen is under it (or a drawn frame is): a component layer, centred
  // on the pointer, in the frame under it.
  useEffect(
    () =>
      registerSceneDrop({
        frameUnder: (x, y) => {
          const r = root.current?.getBoundingClientRect();
          return !!r && frameAt(readScene(doc), toCanvas(view.getState().camera, x - r.left, y - r.top)) !== null;
        },
        put: (c, x, y) => {
          const r = root.current?.getBoundingClientRect();
          if (!r || !editable) return;
          const scene = readScene(doc);
          const p = toCanvas(view.getState().camera, x - r.left, y - r.top);
          const parent = frameAt(scene, p);
          const o = parent ? absOrigin(scene, parent) : { x: 0, y: 0 };
          const id = newLayerId();
          const box = { x: Math.round(p.x - COMPONENT_DROP_SIZE.w / 2 - o.x), y: Math.round(p.y - COMPONENT_DROP_SIZE.h / 2 - o.y), ...COMPONENT_DROP_SIZE };
          run([{ op: "create", layer: { id, kind: "component", name: c.name, parent, box, component: c.name, ...(c.props ? { props: c.props } : {}) } }]);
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
      return toCanvas(view.getState().camera, e.clientX - r.left, e.clientY - r.top);
    };
    const stop = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
    const onMove = (e: PointerEvent) => {
      const d = dragRef.current;
      if (!d) return;
      const p = at(e);
      setDragBoth(d.kind === "draw" ? { ...d, b: p, ...(d.path ? { path: [...d.path, p] } : {}) } : { ...d, d: { x: p.x - d.a.x, y: p.y - d.a.y } });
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
        const ops = drawOps(readScene(doc), d.tool, d.a, d.b, undefined, d.path);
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
      if (Math.abs(d.d.x) < 2 && Math.abs(d.d.y) < 2) return;
      const scene = readScene(doc);
      run(
        d.ids.flatMap((id) => {
          const l = scene.layers[id];
          return l && !l.locked
            ? [{ op: "update" as const, id, patch: { box: { ...l.box, x: Math.round(l.box.x + d.d.x), y: Math.round(l.box.y + d.d.y) } } }]
            : [];
        }),
      );
    };
    // By geometry, not by what is under the pointer: a drawn layer wins over a live app frame under it.
    const layerAt = (e: { clientX: number; clientY: number }): string | undefined =>
      hitTest(readScene(doc), at(e), null, { x: 0, y: 0 }, 8 / view.getState().camera.zoom) ?? undefined;
    const onDown = (e: PointerEvent) => {
      if (!el.contains(e.target as Node)) return;
      if (e.button !== 0 || el.dataset.space !== undefined || editing || dragRef.current) return;
      const target = e.target as Element | null;
      if (!target) return;
      const chrome = !!target.closest("button, input, textarea, select, a, [role=menu], [role=dialog], .ed-isl, .ed-minimap, .ed-pages, .ed-dc-edit, .ed-icom");
      const hit = chrome ? undefined : layerAt(e);
      const t = toolRef.current;
      const press = pressTarget({ chrome, tool: t !== null, layer: !!hit, element: false, frame: false });
      if (press === "chrome") return;
      if (press === "tool") {
        e.stopPropagation();
        e.preventDefault();
        const p = at(e);
        setDragBoth({ kind: "draw", tool: t!, a: p, b: p, ...(t === "pencil" ? { path: [p] } : {}) });
      } else if (press === "layer") {
        // Scene layers win over what is under them (an app frame, its elements). A click picks the top layer in the current
        // scope (⌘-click the deepest); ⇧ adds; dragging a picked layer moves it.
        e.stopPropagation();
        e.preventDefault(); // no mousedown after it: the frame under the layer is not picked
        const scene = readScene(doc);
        const id = pickInScope(scene, hit!, scopeRef.current, e.metaKey || e.ctrlKey);
        const cur = selRef.current.map((r) => r.id);
        const next = e.shiftKey ? (cur.includes(id) ? cur.filter((i) => i !== id) : [...cur, id]) : cur.includes(id) ? cur : [id];
        select(next);
        if (!scene.layers[id]?.locked) setDragBoth({ kind: "move", ids: next, a: at(e), d: { x: 0, y: 0 } });
      } else {
        // The empty canvas: the person's click clears the drawn selection (and the canvas's own press goes on).
        if (!e.shiftKey && !target.closest("[data-frame], .ed-note, [data-connector]") && selRef.current.length) select([]);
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
          !!e.target.closest('[role="listbox"], [role="tree"], [role="dialog"], [role="alertdialog"], .ed-insp, .ed-isl, .ed-pop, .e-sheet'));
      // Esc: the composer's own first (a text field has it), then a menu, then the ladder.
      if (e.key === "Escape") {
        if (inUi || v.popover) return;
        const step = escStep(v, { gesture: !!dragRef.current, scope: scopeRef.current, selection: v.drawSelection.length });
        if (step === "none") return;
        eat();
        if (step === "gesture") setDragBoth(null);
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
      // ⌘Z and ⇧⌘Z undo and redo the drawing whenever it has something to undo (one stroke, one step; the selection is left as it is).
      if (mod && (k === "z" || k === "y")) {
        const redo = k === "y" || e.shiftKey;
        if (!(redo ? undo.redoStack.length : undo.undoStack.length)) return;
        eat();
        if (redo) undo.redo();
        else undo.undo();
        return;
      }
      if ((e.key === "Delete" || e.key === "Backspace") && !mod && v.drawSelection.length) {
        eat();
        const scene = readScene(doc);
        run(v.drawSelection.filter((r) => scene.layers[r.id]).map((r) => ({ op: "delete" as const, id: r.id })));
        select([]);
        return;
      }
      // Arrange (WF-3, DR-4): each command is one transaction, so one undo step.
      const arrange = v.drawSelection.length && !dragRef.current ? arrangeFor(e) : null;
      if (arrange) {
        const scene = readScene(doc);
        const ids = v.drawSelection.map((r) => r.id);
        if (arrange === "duplicate") {
          const { ops, ids: made } = duplicateOps(scene, ids);
          if (!ops.length) return;
          eat();
          run(ops);
          select(made);
          return;
        }
        if (arrange === "group") {
          const gid = newLayerId();
          const ops = groupOps(scene, ids, gid);
          eat();
          if (!ops.length) return;
          run(ops);
          select([gid]);
          return;
        }
        if (arrange === "ungroup") {
          const ops = ungroupOps(scene, ids);
          eat();
          if (!ops.length) return;
          const kids = ids.flatMap((id) => scene.children[id] ?? []);
          run(ops);
          select(kids);
          return;
        }
        eat();
        const ops = "align" in arrange ? alignOps(scene, ids, arrange.align) : "distribute" in arrange ? distributeOps(scene, ids, arrange.distribute) : zOrderOps(scene, ids, arrange.z);
        if (ops.length) run(ops);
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
        const key: Tool | undefined = k === "l" && e.shiftKey ? "arrow" : k === "p" ? "pencil" : !e.shiftKey ? TOOL_KEYS[k] : undefined;
        // With an element selected, L is its lock, not the Line tool (from inside draw mode it is still the tool).
        const element = key === "line" && v.draw === null && !!overlayStore?.getState().selection.length;
        if (key && !element && !(key === "frame" && v.draw === null && v.selected)) {
          eat();
          v.setDraw(key);
        }
      }
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [view, doc, undo, editable, editing, layers, run, select, setDragBoth, overlayStore]);

  const first = drag?.kind === "move" ? layers.layers[drag.ids[0]!] : undefined;
  const ghost: Rect | null =
    drag?.kind === "draw" && drag.tool !== "pencil"
      ? rectBetween(drag.a, drag.b)
      : drag?.kind === "move" && first
        ? { x: absOrigin(layers, first.id).x + drag.d.x, y: absOrigin(layers, first.id).y + drag.d.y, w: first.box.w, h: first.box.h }
        : null;
  const editLayer = editing ? layers.layers[editing] : undefined;
  if (!worldEl) return null;
  return createPortal(
    <div className="ed-draw" data-testid="editor-draw-layer">
      <SceneView store={store} />
      {drag?.kind === "draw" && drag.path && drag.path.length > 1 && (
        <svg className="ed-draw-stroke" aria-hidden="true">
          <polyline points={drag.path.map((q) => `${q.x},${q.y}`).join(" ")} />
        </svg>
      )}
      {ghost && <div className="ed-draw-ghost" data-kind={drag?.kind} style={{ left: ghost.x, top: ghost.y, width: ghost.w, height: ghost.h }} />}
      {editLayer && (editLayer.kind === "text" || editLayer.kind === "note") && (
        <TextEdit
          key={editLayer.id}
          layer={editLayer}
          origin={absOrigin(layers, editLayer.id)}
          onDone={(text) => {
            // Empty text or an empty note goes; anything else is kept as typed.
            if (!text.trim()) run([{ op: "delete", id: editLayer.id }]);
            else if (text !== editLayer.text) run([{ op: "update", id: editLayer.id, patch: { text } }]);
            setEditing(null);
            root.current?.focus({ preventScroll: true });
          }}
        />
      )}
    </div>,
    worldEl,
  );
}
