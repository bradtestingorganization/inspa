/**
 * Peek before (E04 header chips; classic Peek.tsx and CanvasPeek #1369): hold B (or \) with the pointer over a changed
 * frame, or with it selected, and the page's before screenshot lies over it with a "Before" tag; let go and the live
 * frame is back. Nothing else changes: no selection, no step, no file. The shot is drawn at the frame's width from its
 * top-left; if it was shot at another width the tag says so.
 *
 * The layer is a child of the frame's own element, so it moves, zooms and dims with it.
 */
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { useDoc, useViewApi } from "../stores.js";
import { useBeforeShot, useChangedIds } from "./changed.js";

const isTyping = (t: EventTarget | null): boolean => {
  const el = t as HTMLElement | null;
  return !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable);
};

export function Peek() {
  const view = useViewApi();
  const changed = useChangedIds();
  const frames = useDoc((s) => s.frames);
  const [peek, setPeek] = useState<string | null>(null);

  useEffect(() => {
    if (!changed.size) return;
    const onDown = (e: KeyboardEvent) => {
      if ((e.key !== "b" && e.key !== "B" && e.key !== "\\") || e.repeat || e.metaKey || e.ctrlKey || e.altKey || isTyping(e.target)) return;
      if ((e.target as HTMLElement | null)?.closest?.("[role=dialog]")) return;
      const v = view.getState();
      const id = v.hoveredFrame && changed.has(v.hoveredFrame) ? v.hoveredFrame : v.selected && changed.has(v.selected) ? v.selected : null;
      if (id) setPeek(id);
    };
    const release = () => setPeek(null);
    const onUp = (e: KeyboardEvent) => {
      if (e.key === "b" || e.key === "B" || e.key === "\\") release();
    };
    window.addEventListener("keydown", onDown);
    window.addEventListener("keyup", onUp);
    window.addEventListener("blur", release);
    return () => {
      window.removeEventListener("keydown", onDown);
      window.removeEventListener("keyup", onUp);
      window.removeEventListener("blur", release);
    };
  }, [changed, view]);

  const frame = peek ? frames.find((f) => f.id === peek) : undefined;
  return frame ? <PeekLayer frame={frame} /> : null;
}

function PeekLayer({ frame }: { frame: { id: string; name: string; route: string; w: number } }) {
  const shot = useBeforeShot(frame);
  const host = document.querySelector<HTMLElement>(`[data-frame="${CSS.escape(frame.id)}"]`);
  if (!shot || !host) return null;
  return createPortal(
    <div className="ed-peek" data-testid="editor-peek" data-step={shot.step} aria-hidden="true">
      <img className="ed-peek-img" src={shot.src} alt="" draggable={false} />
      <span className="ed-peek-tag">Before{shot.width && shot.width !== frame.w ? ` · shot at ${shot.width} wide` : ""}</span>
    </div>,
    host,
  );
}
