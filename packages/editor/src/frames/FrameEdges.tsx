/**
 * The frame's viewport edges (FR-1; master doc › E04 Frames): drag the right edge to change the viewport's width, the
 * bottom edge its height. The width snaps to the app's breakpoints (to Phone, Tablet and Desktop in Simple) and a
 * label beside the edge says which ("md · 768 → lg 1024"). The size is written to the DOM while dragging and asked
 * of the host (`resize`) on release, with a "Resized to W × H" toast and Undo (resizeUndo.ts). No handles: the edges are invisible strips that show a resize cursor.
 *
 * Also here: an empty draft's dashed area and its words (FR-9), and ⌥-scroll inside a frame (the app takes the
 * wheel while ⌥ is held; frame-parts.css).
 */
import { useEffect, useState, type PointerEvent } from "react";
import type { Frame } from "../doc.js";
import { useDocApi, useView, useViewApi } from "../stores.js";
import { listenResizeUndo, resized } from "./resizeUndo.js";
import { useAppViewports, useFrameCommands } from "./facts.js";
import { resizeLabel, snapStops, snapWidth, MIN_VIEWPORT } from "./header.js";
import "./frame-parts.css";

export function FrameEdges({ frame: f }: { frame: Frame }) {
  const commands = useFrameCommands();
  const viewports = useAppViewports();
  const simple = useView((s) => s.depth === "draft");
  const view = useViewApi();
  const [label, setLabel] = useState<string | null>(null);
  const doc = useDocApi();
  useAltScroll();
  useEffect(() => listenResizeUndo(), []);
  const resize = commands.resize;
  if (!resize) return null;

  const start = (edge: "right" | "bottom") => (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const handle = e.currentTarget;
    const el = handle.closest<HTMLElement>("[data-frame]");
    if (!el) return;
    const zoom = view.getState().camera.zoom;
    const stops = snapStops(viewports, simple);
    const sx = e.clientX;
    const sy = e.clientY;
    let w = f.w;
    let h = f.h;
    try {
      handle.setPointerCapture(e.pointerId);
    } catch {
      // A synthetic pointer.
    }
    el.dataset.resizing = edge;
    const onMove = (ev: globalThis.PointerEvent) => {
      if (ev.pointerId !== e.pointerId) return;
      if (edge === "right") {
        w = snapWidth(f.w + (ev.clientX - sx) / zoom, stops).width;
        el.style.width = `${w}px`;
        el.style.setProperty("--ed-w", String(w));
        setLabel(resizeLabel(f.w, w, stops, simple));
      } else {
        h = Math.max(MIN_VIEWPORT, Math.round(f.h + (ev.clientY - sy) / zoom));
        el.style.height = `${h}px`;
        setLabel(`${f.w} × ${h}`);
      }
      const app = el.querySelector("iframe");
      if (app) {
        app.width = String(w);
        app.height = String(h);
      }
    };
    const onUp = (ev: globalThis.PointerEvent) => {
      if (ev.pointerId !== e.pointerId) return;
      handle.removeEventListener("pointermove", onMove);
      handle.removeEventListener("pointerup", onUp);
      handle.removeEventListener("pointercancel", onUp);
      delete el.dataset.resizing;
      setLabel(null);
      if (w === f.w && h === f.h) return;
      resize(f.id, w, h);
      // FR-1: "Resized to W × H" with Undo; ⌘Z takes it back too, while it is still the frame's size.
      resized({ id: f.id, from: { w: f.w, h: f.h }, to: { w, h } }, resize, () => {
        const now = doc.getState().frames.find((x) => x.id === f.id);
        return now ? { w: now.w, h: now.h } : null;
      });
    };
    handle.addEventListener("pointermove", onMove);
    handle.addEventListener("pointerup", onUp);
    handle.addEventListener("pointercancel", onUp);
  };

  return (
    <>
      <div className="v-fr-edge v-fr-edge--r" aria-hidden="true" data-testid="editor-frame-edge-right" onPointerDown={start("right")} />
      <div className="v-fr-edge v-fr-edge--b" aria-hidden="true" data-testid="editor-frame-edge-bottom" onPointerDown={start("bottom")} />
      {label && (
        <span className="v-fr-measure" role="status" data-testid="editor-frame-measure">
          {label}
        </span>
      )}
    </>
  );
}

/** ⌥ held: the frames' apps take the wheel, so ⌥-scroll scrolls inside a frame (FR-1). One listener for all frames. */
let altUsers = 0;
let altOff: (() => void) | null = null;
function useAltScroll() {
  useEffect(() => {
    if (altUsers++ === 0) {
      const root = document.documentElement;
      const set = (on: boolean) => (on ? root.setAttribute("data-ed-alt", "") : root.removeAttribute("data-ed-alt"));
      const key = (e: KeyboardEvent) => set(e.altKey);
      const blur = () => set(false);
      document.addEventListener("keydown", key);
      document.addEventListener("keyup", key);
      window.addEventListener("blur", blur);
      altOff = () => {
        document.removeEventListener("keydown", key);
        document.removeEventListener("keyup", key);
        window.removeEventListener("blur", blur);
        set(false);
      };
    }
    return () => {
      if (--altUsers === 0) altOff?.();
    };
  }, []);
}
