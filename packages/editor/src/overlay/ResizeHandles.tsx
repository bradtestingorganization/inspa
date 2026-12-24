/**
 * OV-7 resize handles (master doc › E06 Overlay, "Direct edits you can feel"; the math in resize.ts): drag a corner
 * or an edge of the one selected element for a fixed W or H, with a live label ("W Hug → 160"; "Width 160" in
 * Simple); ⌥ resizes from the centre; Esc cancels. Only size styles are written.
 *
 * Mid-drag the frame previews the size (`inspa:style-preview`, the inspector's preview); on release the size is
 * written through the same direct style write the inspector's Design tab uses (`EditorCommands.writeStyle`:
 * `/api/style-edit`, or `/api/tailwind-edit` in a Tailwind project), one step. Without that command the handles are
 * not drawn. The handles are placed on the screen outside React, on every camera move (docs/polish.md).
 */
import "./handles.css";
import { PROTOCOL_VERSION, type UiToOverlayMessage } from "@inspa/protocol";
import { useContext, useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { cssSize } from "../inspector/designModel.js";
import { useCommands, useDoc, useView, useViewApi } from "../stores.js";
import { createBridge, frameOrigin, type Bridge } from "./bridge.js";
import { hasHandles } from "./hit.js";
import {
  handleRects,
  isHug,
  RESIZE_EDGES,
  cursorOf,
  resizeChanges,
  resizeLabel,
  resizeSize,
  type ResizeEdge,
  type SizeChange,
  type SizeProp,
} from "./resize.js";
import { elementKey, markHandled, OverlayContext, useOverlay, type ElementRef } from "./selection.js";

interface Drag {
  edge: ResizeEdge;
  x: number;
  y: number;
  zoom: number;
  start: { width: number; height: number };
  next: Partial<Record<SizeProp, number>>;
  pointer: number;
}

const targetOf = (e: ElementRef) => ({
  src: e.src,
  component: e.isComponent ? e.name : "",
  tag: e.isComponent ? "" : e.name,
  ...(e.usage ? { usage: e.usage } : {}),
});

export function ResizeHandles() {
  const view = useViewApi();
  const commands = useCommands();
  const write = commands.writeStyle;
  const simple = useView((s) => s.depth === "draft");
  const selection = useOverlay((s) => s.selection);
  const interact = useOverlay((s) => s.interact);
  const unsized = useOverlay((s) => s.unsized);
  const overlay = useContext(OverlayContext);
  const frames = useDoc((s) => s.frames);
  const sel = selection.length === 1 && !interact ? selection[0] : undefined;
  const frame = sel ? frames.find((f) => f.id === sel.frameId) : undefined;
  const layer = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  const [label, setLabel] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** Which axes are Hug in the source (the overlay's `authored-width`), asked when the selection changes. */
  const hug = useRef<Partial<Record<SizeProp, boolean>>>({});
  /** The element's styles, asked with it: whether its CSS size counts its padding and borders. */
  const own = useRef<Record<string, string>>({});
  const css = (prop: SizeProp, size: string) => cssSize(own.current, prop, size);
  const bridge = useRef<Bridge | null>(null);

  // One bridge to the selection's frame: the authored size (for "Hug" in the label) and the mid-drag preview.
  const key = sel ? elementKey(sel) : "";
  const picked = useRef(key);
  picked.current = key;
  useEffect(() => {
    hug.current = {};
    own.current = {};
    if (!sel || !frame?.src) return;
    const origin = frameOrigin(frame.src, location.href);
    if (!origin) return;
    const iframe = () => {
      // Other chrome carries data-frame too (headers, rows): the frame is the one with the app's iframe in it.
      for (const f of document.querySelectorAll<HTMLElement>("[data-frame]")) {
        const win = f.dataset.frame === frame.id ? f.querySelector("iframe")?.contentWindow : null;
        if (win) return win;
      }
      return null;
    };
    const b = createBridge(window, iframe, origin);
    bridge.current = b;
    let live = true;
    // The whole target, not the src alone: an element stamped with a call site (`usage`) is only found with it.
    void b.request({ type: "inspa:inspect", ...targetOf(sel), nth: sel.nth } as never, "inspa:styles", 4000).then((m) => {
      const styles = (m as { found?: boolean; styles?: Record<string, string> } | null)?.styles;
      if (!live || !styles) return;
      own.current = styles;
      hug.current = { width: isHug(styles["authored-width"]), height: isHug(styles["authored-height"]) };
      // OV-2: an element whose size can't be set (inline text, contents, none) gets no handles: the box alone.
      // V3-03 T-SEL-04: and no handles on text or a table cell either.
      const fixed = hasHandles(sel, styles) ? null : key;
      if (overlay && overlay.getState().unsized !== fixed) overlay.setState({ unsized: fixed });
    });
    return () => {
      live = false;
      b.close();
      if (bridge.current === b) bridge.current = null;
    };
  }, [key, frame?.src]);

  // Placement: the handles around the selection's box on the screen, again on every camera move.
  useLayoutEffect(() => {
    const el = layer.current;
    if (!el || !sel || !frame) return;
    let raf = 0;
    const draw = () => {
      raf = 0;
      const { x, y, zoom } = view.getState().camera;
      const r = { x: x + (frame.x + sel.box.x) * zoom, y: y + (frame.y + sel.box.y) * zoom, width: sel.box.width * zoom, height: sel.box.height * zoom };
      for (const h of handleRects(r)) {
        const n = el.querySelector<HTMLElement>(`[data-edge="${h.edge}"]`);
        if (!n) continue;
        n.style.transform = `translate(${h.x}px, ${h.y}px)`;
        n.style.width = `${h.width}px`;
        n.style.height = `${h.height}px`;
      }
      const lab = el.querySelector<HTMLElement>("[data-testid=editor-resize-label]");
      if (lab) lab.style.transform = `translate(${r.x + r.width / 2}px, ${r.y + r.height + 8}px) translateX(-50%)`;
    };
    draw();
    const off = view.subscribe((v, prev) => {
      if (v.camera !== prev.camera && !raf) raf = requestAnimationFrame(draw);
    });
    return () => {
      off();
      if (raf) cancelAnimationFrame(raf);
    };
  }, [sel, frame, view, label]);

  const post = (msg: UiToOverlayMessage) => bridge.current?.post(msg);
  const preview = (changes: SizeChange[]) => {
    if (!sel) return;
    post({ type: "inspa:style-preview", version: PROTOCOL_VERSION, ...targetOf(sel), changes: changes.map(({ prop, value }) => ({ prop, value })) });
  };
  const discard = () => post({ type: "inspa:discard-preview", version: PROTOCOL_VERSION });
  const commit = async (changes: SizeChange[]) => {
    if (!sel || !write || !changes.length) return;
    setBusy(true);
    try {
      const ok = await write({
        src: sel.src,
        name: sel.name,
        isComponent: sel.isComponent,
        // #995: an instance whose className is computed (Button) is sized at its call site.
        ...(sel.usage ? { usage: sel.usage, callSite: true } : {}),
        // What the code says for it (`60%`), so a size that isn't in px is found there too.
        changes: changes.map(({ prop, value, from }) => {
          const authored = own.current[`authored-${prop}`];
          return { prop, value, from, ...(authored ? { authored } : {}) };
        }),
        ...(frame ? { width: frame.w } : {}),
        ...(frame?.route ? { route: frame.route } : {}),
      });
      if (ok === false) discard();
    } catch {
      // A refusal (a computed className, a shared rule: `/api/style-edit`'s 422) springs the preview back.
      discard();
    } finally {
      setBusy(false);
    }
  };

  // Esc while dragging cancels: the preview is dropped and nothing is written.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || !drag.current) return;
      e.preventDefault();
      e.stopPropagation();
      drag.current = null;
      setLabel(null);
      discard();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  });

  if (!sel || !frame || !write || unsized === key) return null;

  const down = (edge: ResizeEdge) => (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || busy) return;
    markHandled(e.nativeEvent);
    e.stopPropagation();
    e.preventDefault();
    e.currentTarget.setPointerCapture?.(e.pointerId);
    const start = { width: sel.box.width, height: sel.box.height };
    drag.current = { edge, x: e.clientX, y: e.clientY, zoom: view.getState().camera.zoom, start, next: {}, pointer: e.pointerId };
    setLabel(resizeLabel(resizeSize(edge, start, 0, 0), start, hug.current, simple));
    // Its padding can have changed since it was picked.
    const of = key;
    void bridge.current?.request({ type: "inspa:inspect", ...targetOf(sel), nth: sel.nth } as never, "inspa:styles", 4000).then((m) => {
      const styles = (m as { styles?: Record<string, string> } | null)?.styles;
      if (styles && of === picked.current) own.current = styles;
    });
  };
  const move = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || e.pointerId !== d.pointer) return;
    const next = resizeSize(d.edge, d.start, (e.clientX - d.x) / d.zoom, (e.clientY - d.y) / d.zoom, e.altKey);
    d.next = next;
    preview(resizeChanges(next, d.start, css));
    setLabel(resizeLabel(next, d.start, hug.current, simple));
  };
  const up = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || e.pointerId !== d.pointer) return;
    drag.current = null;
    setLabel(null);
    const changes = resizeChanges(d.next, d.start, css);
    if (changes.length) void commit(changes);
    else discard();
  };
  return (
    <div ref={layer} className="ed-resize" data-testid="editor-resize" data-busy={busy ? "" : undefined}>
      {RESIZE_EDGES.map((edge) => (
        <div
          key={edge}
          className="ed-resize-h ed-ov-at"
          // V3-03 OV-6: the four corners are the handles (drawn by the ring's own knobs); the edges are bare hit strips.
          data-testid={edge.length === 2 ? "editor-resize-handle" : "editor-resize-edge"}
          data-edge={edge}
          style={{ cursor: cursorOf(edge) }}
          // Marked in the capture phase, before the canvas's own press (a marquee that clears the selection) sees it.
          onPointerDownCapture={(e) => e.button === 0 && markHandled(e.nativeEvent)}
          onPointerDown={down(edge)}
          onPointerMove={move}
          onPointerUp={up}
          onPointerCancel={up}
        />
      ))}
      {label && (
        <span className="k-measure k-readout ed-resize-label ed-ov-at" data-testid="editor-resize-label">
          {label}
        </span>
      )}
    </div>
  );
}
