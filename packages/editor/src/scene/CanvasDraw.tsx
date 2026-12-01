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
import { type RefObject, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { Layer, Scene, SceneOp } from "@inspa/protocol";
import { toCanvas } from "../camera.js";
import { isTextField } from "../keys.js";
import { can } from "../people/roles.js";
import { useRole } from "../people/useRole.js";
import { useCommands, useView, useViewApi } from "../stores.js";
import type { DrawnRef } from "../view.js";
import { CANVAS_ORIGIN, bindSceneStorage, canvasScene } from "./canvasScene.js";
import { TOOL_KEYS, absOrigin, createFor, frameAt, pencilOp, rectBetween, type Pt, type Rect, type Tool } from "./draw.js";
import { createHostStore } from "./hostStore.js";
import { SceneView } from "./SceneView.js";
import { TextEdit } from "./TextEdit.js";
import { applyOp, readScene } from "./yscene.js";
import "./draw-layer.css";

type Drag = { kind: "draw"; tool: Exclude<Tool, "move">; a: Pt; b: Pt; path?: Pt[] } | { kind: "move"; ids: string[]; a: Pt; d: Pt };

/** The ops of drawing a layer: the layer, and for a frame drawn on the canvas the top-level layers it covers move into it. */
export function drawOps(scene: Scene, tool: Exclude<Tool, "move">, a: Pt, b: Pt, id?: string, path?: readonly Pt[]): SceneOp[] {
  const parent = frameAt(scene, a);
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
      if (!l || l.hidden) continue;
      const inside = l.box.x >= f.box.x && l.box.y >= f.box.y && l.box.x + l.box.w <= f.box.x + f.box.w && l.box.y + l.box.h <= f.box.y + f.box.h;
      if (!inside) continue;
      ops.push({ op: "move", id: kid, parent: f.id });
      ops.push({ op: "update", id: kid, patch: { box: { ...l.box, x: l.box.x - f.box.x, y: l.box.y - f.box.y } } });
    }
  }
  return ops;
}

const refOf = (l: Layer): DrawnRef => ({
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

  useEffect(() => {
    const el = root.current;
    if (!el || !editable) return;
    const at = (e: { clientX: number; clientY: number }): Pt => {
      const r = el.getBoundingClientRect();
      return toCanvas(view.getState().camera, e.clientX - r.left, e.clientY - r.top);
    };
    const onMove = (e: PointerEvent) => {
      const d = dragRef.current;
      if (!d) return;
      const p = at(e);
      setDragBoth(d.kind === "draw" ? { ...d, b: p, ...(d.path ? { path: [...d.path, p] } : {}) } : { ...d, d: { x: p.x - d.a.x, y: p.y - d.a.y } });
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      const d = dragRef.current;
      setDragBoth(null);
      if (!d) return;
      if (d.kind === "draw") {
        const ops = drawOps(readScene(doc), d.tool, d.a, d.b, undefined, d.path);
        if (!ops.length) return;
        run(ops);
        const first = ops[0]!;
        const made = first.op === "create" ? first.layer : null;
        if (made) {
          select([made.id]);
          if (made.kind === "text" || made.kind === "note") setEditing(made.id);
        }
        view.getState().setDraw("move");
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
    const onDown = (e: PointerEvent) => {
      const t = toolRef.current;
      if (t === null || e.button !== 0 || el.dataset.space !== undefined || editing) return;
      const target = e.target as Element | null;
      if (!target || target.closest("button, input, textarea, select, a, [role=menu], [role=dialog], .ed-nav, .ed-minimap, .ed-pages, .ed-dc-edit")) return;
      const p = at(e);
      if (t === "move") {
        const hit = target.closest<HTMLElement>("[data-layer]")?.dataset.layer;
        if (!hit) return void (selRef.current.length && select([]));
        e.stopPropagation();
        const cur = selRef.current.map((r) => r.id);
        const next = e.shiftKey ? (cur.includes(hit) ? cur.filter((i) => i !== hit) : [...cur, hit]) : cur.includes(hit) ? cur : [hit];
        select(next);
        setDragBoth({ kind: "move", ids: next, a: p, d: { x: 0, y: 0 } });
      } else {
        e.stopPropagation();
        e.preventDefault();
        setDragBoth({ kind: "draw", tool: t, a: p, b: p, ...(t === "pencil" ? { path: [p] } : {}) });
      }
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onUp);
    };
    // Capture: the canvas's own press (pan, marquee, select a frame) never sees a press the drawing took.
    el.addEventListener("pointerdown", onDown, true);
    return () => {
      el.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
  }, [root, view, doc, editable, editing, run, select, setDragBoth]);

  // The keys. Out of draw mode a tool key enters it (F keeps flying to a selected frame); in it they pick tools.
  useEffect(() => {
    if (!editable) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || isTextField(e.target) || editing) return;
      const v = view.getState();
      if (v.sheet || v.historyViewing) return;
      const k = e.key.toLowerCase();
      const mod = e.metaKey || e.ctrlKey;
      const eat = () => {
        e.preventDefault();
        e.stopPropagation();
      };
      const key: Tool | undefined =
        !mod && !e.altKey ? (k === "l" && e.shiftKey ? "arrow" : k === "p" && e.shiftKey ? "pencil" : !e.shiftKey ? TOOL_KEYS[k] : undefined) : undefined;
      if (v.draw === null) {
        // V is the select tool already; F stays the flight to a selected frame.
        if (key && key !== "move" && !(key === "frame" && v.selected)) {
          eat();
          v.setDraw(key);
        }
        return;
      }
      if (mod && (k === "z" || k === "y")) {
        if (!undo.undoStack.length && !undo.redoStack.length) return;
        eat();
        if (k === "y" || e.shiftKey) undo.redo();
        else undo.undo();
      } else if (key) {
        eat();
        v.setDraw(key);
      } else if ((e.key === "Delete" || e.key === "Backspace") && v.drawSelection.length) {
        eat();
        const scene = readScene(doc);
        run(v.drawSelection.filter((r) => scene.layers[r.id]).map((r) => ({ op: "delete" as const, id: r.id })));
        select([]);
      } else if (e.key === "Escape") {
        eat();
        if (v.drawSelection.length) select([]);
        else v.setDraw(null);
      }
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [view, doc, undo, editable, editing, run, select]);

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
