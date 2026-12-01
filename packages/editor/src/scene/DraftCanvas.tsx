/**
 * A draft frame's inside (master doc › E16 "Draw anywhere", DR-2): a surface you draw on, drawn by the draft host from
 * the scene (DR-7), replacing the dashed "drag components here" area (FR-9). The toolbar (V F R O L ⇧L T N) picks a tool;
 * a drag on the surface draws it as one scene op, so a draw is one undo step (⌘Z, ⇧⌘Z). Move picks a layer (⇧ adds),
 * drags it, and Delete removes it. A Library card dropped on the surface places that component. Every change goes
 * through the bridge as a patch: no file is written and the host iframe is never reloaded.
 *
 * Not here yet (E16 DR-3, DR-4, DR-5, DR-6, DR-8): resize handles and snapping, the layer tree, Stack and Grid,
 * the inspector's Draw section, pen, pencil and image.
 */
import { useEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent, type PointerEvent } from "react";
import type { Layer, SceneOp } from "@inspa/protocol";
import type { Frame } from "../doc.js";
import { isTextField } from "../keys.js";
import { wireframeSize, WIREFRAME_FILE } from "../drafts/wireframe.js";
import { useCommands, useViewApi } from "../stores.js";
import type { DraftBridge } from "./bridge.js";
import { DraftHostFrame } from "./DraftHostFrame.js";
import { DRAFT_ORIGIN, openDraft } from "./draftDocs.js";
import { COMPONENT_DRAG_TYPE, TOOLS, TOOL_KEYS, absOrigin, createFor, frameAt, hitTest, newLayerId, rectBetween, type Pt, type Rect, type Tool } from "./draw.js";
import { applyOp, readScene } from "./yscene.js";
import "./draft-canvas.css";

type Drag =
  | { kind: "draw"; tool: Exclude<Tool, "move">; a: Pt; b: Pt }
  | { kind: "move"; id: string; a: Pt; d: Pt };

const ICON: Record<Tool, string> = {
  move: "M3.5 2.5l9 4.2-3.9 1.2-1.4 3.9z",
  frame: "M5 2v12M11 2v12M2 5h12M2 11h12",
  rect: "M2.5 3.5h11v9h-11z",
  ellipse: "M8 2.5a5.5 5.5 0 100 11 5.5 5.5 0 000-11z",
  line: "M3 13L13 3",
  arrow: "M3 13L13 3M8 3h5v5",
  text: "M3 3.5h10M8 3.5V13",
  note: "M2.5 2.5h11v7l-4 4h-7zM13.5 9.5h-4v4",
};

function parseDrag(raw: string): { name?: string; file?: string } | null {
  try {
    return JSON.parse(raw || "null");
  } catch {
    return null;
  }
}

export function DraftCanvas({ frame }: { frame: Frame }) {
  const { doc, undo } = useMemo(() => openDraft(frame.id), [frame.id]);
  const commands = useCommands();
  const view = useViewApi();
  const [bridge, setBridge] = useState<DraftBridge | null>(null);
  const [tool, setTool] = useState<Tool>("move");
  const [selection, setSelection] = useState<readonly string[]>([]);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [layers, setLayers] = useState(() => readScene(doc));
  const root = useRef<HTMLDivElement>(null);
  const surface = useRef<HTMLDivElement>(null);
  const dragRef = useRef<Drag | null>(null);

  // The scene as the editor reads it (hit testing, the editing box); the host draws its own copy from patches.
  useEffect(() => {
    const read = () => setLayers(readScene(doc));
    doc.on("afterTransaction", read);
    return () => doc.off("afterTransaction", read);
  }, [doc]);

  const select = (ids: readonly string[]) => {
    setSelection(ids);
    bridge?.select(ids);
  };
  // The selection follows what is still there after an undo, a redo or a teammate's edit.
  useEffect(() => {
    const live = selection.filter((id) => layers.layers[id]);
    if (live.length !== selection.length) select(live);
  }, [layers]);

  // The project's tokens become CSS custom properties in the host, so a draft draws with the project's own colours.
  useEffect(() => {
    if (!bridge) return;
    let live = true;
    commands.getTokens?.().then(
      (ts) => live && bridge.setTokens(Object.fromEntries(ts.filter((t) => t.name.startsWith("--")).map((t) => [t.name, t.value]))),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [bridge, commands]);

  const run = (op: SceneOp) => (bridge ? bridge.apply(op, DRAFT_ORIGIN) : applyOp(doc, op, DRAFT_ORIGIN));
  const at = (e: { clientX: number; clientY: number }): Pt => {
    const r = surface.current!.getBoundingClientRect();
    const k = r.width > 0 ? r.width / frame.w : 1;
    return { x: (e.clientX - r.left) / k, y: (e.clientY - r.top) / k };
  };
  const setDragBoth = (d: Drag | null) => {
    dragRef.current = d;
    setDrag(d);
  };

  const place = (tool: Exclude<Tool, "move">, a: Pt, b: Pt) => {
    const scene = readScene(doc);
    const parent = frameAt(scene, a);
    const op = createFor(tool, a, b, parent, parent ? absOrigin(scene, parent) : { x: 0, y: 0 });
    run(op);
    if (op.op === "create") {
      select([op.layer.id]);
      if (op.layer.kind === "text" || op.layer.kind === "note") setEditing(op.layer.id);
    }
    setTool("move");
  };

  const onDown = (e: PointerEvent) => {
    if (e.button !== 0 || editing) return;
    e.stopPropagation();
    root.current?.focus({ preventScroll: true });
    view.getState().select(frame.id);
    surface.current?.setPointerCapture?.(e.pointerId);
    const p = at(e);
    if (tool !== "move") return setDragBoth({ kind: "draw", tool, a: p, b: p });
    const hit = hitTest(readScene(doc), p);
    if (!hit) return select([]);
    select(e.shiftKey ? (selection.includes(hit) ? selection.filter((i) => i !== hit) : [...selection, hit]) : selection.includes(hit) ? selection : [hit]);
    if (!layers.layers[hit]?.locked) setDragBoth({ kind: "move", id: hit, a: p, d: { x: 0, y: 0 } });
  };
  const onMove = (e: PointerEvent) => {
    const d = dragRef.current;
    if (!d) return;
    const p = at(e);
    setDragBoth(d.kind === "draw" ? { ...d, b: p } : { ...d, d: { x: p.x - d.a.x, y: p.y - d.a.y } });
  };
  const onUp = () => {
    const d = dragRef.current;
    setDragBoth(null);
    if (!d) return;
    if (d.kind === "draw") return place(d.tool, d.a, d.b);
    const l = layers.layers[d.id];
    if (l && (Math.abs(d.d.x) > 2 || Math.abs(d.d.y) > 2))
      run({ op: "update", id: d.id, patch: { box: { ...l.box, x: Math.round(l.box.x + d.d.x), y: Math.round(l.box.y + d.d.y) } } });
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (editing || isTextField(e.target)) return;
    const k = e.key.toLowerCase();
    const mod = e.metaKey || e.ctrlKey;
    const eat = () => {
      e.preventDefault();
      e.stopPropagation();
    };
    if (mod && (k === "z" || k === "y")) {
      eat();
      if (k === "y" || e.shiftKey) undo.redo();
      else undo.undo();
    } else if (!mod && !e.altKey && k === "l" && e.shiftKey) {
      eat();
      setTool("arrow");
    } else if (!mod && !e.altKey && !e.shiftKey && TOOL_KEYS[k]) {
      eat();
      setTool(TOOL_KEYS[k]!);
    } else if ((e.key === "Delete" || e.key === "Backspace") && selection.length) {
      eat();
      for (const id of selection) if (readScene(doc).layers[id]) run({ op: "delete", id });
      select([]);
    } else if (e.key === "Escape") {
      eat();
      if (tool !== "move") setTool("move");
      else select([]);
    }
  };

  const onDrop = (e: DragEvent) => {
    if (!Array.from(e.dataTransfer?.types ?? []).includes(COMPONENT_DRAG_TYPE)) return;
    e.preventDefault();
    e.stopPropagation();
    const c = parseDrag(e.dataTransfer.getData(COMPONENT_DRAG_TYPE));
    if (!c?.name) return;
    const p = at(e);
    const scene = readScene(doc);
    const parent = frameAt(scene, p);
    const o = parent ? absOrigin(scene, parent) : { x: 0, y: 0 };
    const size = (c.file === WIREFRAME_FILE ? wireframeSize(c.name) : null) ?? { w: 160, h: 60 };
    const id = newLayerId();
    run({ op: "create", layer: { id, kind: "component", name: c.name, parent, box: { x: Math.round(p.x - o.x), y: Math.round(p.y - o.y), ...size }, component: c.name, ...(c.file ? { from: c.file } : {}) } });
    select([id]);
  };

  const ghost: Rect | null =
    drag?.kind === "draw"
      ? rectBetween(drag.a, drag.b)
      : drag?.kind === "move" && layers.layers[drag.id]
        ? { ...absOrigin(layers, drag.id), x: absOrigin(layers, drag.id).x + drag.d.x, y: absOrigin(layers, drag.id).y + drag.d.y, w: layers.layers[drag.id]!.box.w, h: layers.layers[drag.id]!.box.h }
        : null;
  const editLayer: Layer | undefined = editing ? layers.layers[editing] : undefined;
  const empty = Object.keys(layers.layers).length === 0;

  return (
    <div
      ref={root}
      className="ed-dc"
      data-testid="editor-draft-canvas"
      data-tool={tool}
      tabIndex={0}
      role="application"
      aria-label={`${frame.name} draft: draw with the toolbar or press V, F, R, O, L, T, N`}
      onKeyDown={onKeyDown}
      onDragOver={(e) => {
        if (!Array.from(e.dataTransfer?.types ?? []).includes(COMPONENT_DRAG_TYPE)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "copy";
      }}
      onDrop={onDrop}
    >
      <DraftHostFrame doc={doc} onBridge={setBridge} title={`${frame.name} draft`} className="ed-dc-host" />
      <div ref={surface} className="ed-dc-surface" onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}>
        {ghost && <div className="ed-dc-ghost" data-kind={drag?.kind} style={{ left: ghost.x, top: ghost.y, width: ghost.w, height: ghost.h }} />}
        {empty && !drag && <p className="ed-dc-hint">Pick a tool below, or press F for a frame, R for a shape, T for text.</p>}
        {editLayer && (editLayer.kind === "text" || editLayer.kind === "note") && (
          <TextEdit
            key={editLayer.id}
            layer={editLayer}
            origin={absOrigin(layers, editLayer.id)}
            onDone={(text) => {
              if (text !== null && text !== editLayer.text) run({ op: "update", id: editLayer.id, patch: { text } });
              setEditing(null);
              root.current?.focus({ preventScroll: true });
            }}
          />
        )}
      </div>
      <div className="ed-dc-bar" role="toolbar" aria-label="Draw tools" onPointerDown={(e) => e.stopPropagation()}>
        {TOOLS.map(({ tool: t, label, key }) => (
          <button key={t} type="button" aria-label={`${label} (${key})`} title={`${label} · ${key}`} aria-pressed={tool === t} onClick={() => setTool(t)}>
            <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d={ICON[t]} />
            </svg>
          </button>
        ))}
      </div>
    </div>
  );
}

/** Edit a text layer or a note where it sits: Enter (⌘Enter in a note) keeps it, Esc leaves it as it was. */
function TextEdit({ layer, origin, onDone }: { layer: Extract<Layer, { kind: "text" | "note" }>; origin: Pt; onDone(text: string | null): void }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const done = useRef(false);
  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);
  const finish = (text: string | null) => {
    if (done.current) return;
    done.current = true;
    onDone(text);
  };
  return (
    <textarea
      ref={ref}
      className="ed-dc-edit"
      aria-label={layer.kind === "note" ? "Note text" : "Text"}
      defaultValue={layer.text}
      style={{ left: origin.x, top: origin.y, width: Math.max(layer.box.w, 120), height: Math.max(layer.box.h, 28) }}
      onPointerDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Escape") finish(null);
        else if (e.key === "Enter" && (layer.kind === "text" || e.metaKey || e.ctrlKey)) {
          e.preventDefault();
          finish(e.currentTarget.value);
        }
      }}
      onBlur={(e) => finish(e.currentTarget.value)}
    />
  );
}
