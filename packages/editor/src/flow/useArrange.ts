/**
 * Arrange by flow on the canvas (master doc › E05 Flow, FR-15): the canvas menu's Arrange by flow moves every frame to
 * its place in navigation order through the host's `move` (the frame commands, FR-1), gliding there in 320 ms on
 * transform only (a FLIP; instant under reduced motion). The whole arrange is
 * one canvas undo step: ⌘Z (Ctrl+Z) on the canvas, or the toast's Undo, puts every frame back at once.
 *
 * Not yet: which frames were moved by hand since the last arrange (the document does not record it), so every frame
 * is arranged; automatic on first open and `/arrange` in the composer.
 */
import { useCallback, useEffect, useRef } from "react";
import type { DocStore } from "../doc.js";
import type { FrameCommands } from "../frames/commands.js";
import { isTextField } from "../keys.js";
import { toast } from "../surfaces/toasts.js";
import { ARRANGE_MS } from "./arrange.js";
import { arrangeStep, type FrameMove } from "./arrangeStep.js";

export function useArrange(doc: DocStore, commands: FrameCommands, root: React.RefObject<HTMLElement | null>): (() => void) | undefined {
  const last = useRef<FrameMove[] | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const move = commands.move;

  const apply = useCallback(
    (moves: readonly FrameMove[]) => {
      if (!move) return;
      const world = root.current;
      const reduced = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
      for (const m of moves) {
        const el = world?.querySelector<HTMLElement>(`[data-frame="${CSS.escape(m.id)}"]`);
        if (el) glide(el, m, reduced);
        move(m.id, m.x, m.y);
      }
      if (world) {
        world.dataset.arranging = "";
        clearTimeout(timer.current);
        timer.current = setTimeout(() => delete world.dataset.arranging, ARRANGE_MS);
      }
    },
    [move, root],
  );

  useEffect(() => () => clearTimeout(timer.current), []);

  const undo = useCallback(() => {
    const back = last.current;
    if (!back) return false;
    last.current = null;
    apply(back);
    return true;
  }, [apply]);

  const arrange = useCallback(() => {
    const { frames, arrows } = doc.getState();
    const step = arrangeStep(frames, arrows);
    if (!step.moves.length) {
      toast("Already arranged by flow");
      return;
    }
    last.current = step.back;
    apply(step.moves);
    toast("Arranged by flow", { undo: () => void undo() });
  }, [apply, doc, undo]);

  // ⌘Z takes the arrange back while it is the canvas's last step; otherwise the key is left to whoever owns it.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.code !== "KeyZ" || !(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey || e.defaultPrevented) return;
      if (isTextField(e.target) || !last.current) return;
      e.preventDefault();
      undo();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [undo]);

  return move ? arrange : undefined;
}

/** The glide's curve: the kit's --ease-out. */
const EASE_OUT = "cubic-bezier(0.2, 0.8, 0.2, 1)";

/**
 * FLIP on transform only (docs/polish.md): the frame is put at its new place in the DOM at once (React then renders
 * the same place, as after a header drag), and a transform carries it there from where it was drawn, mid-flight
 * included, so a second arrange or the undo starts from where the frame is. Reduced motion: it is just there.
 */
function glide(el: HTMLElement, to: FrameMove, reduced: boolean): void {
  let fromX = parseFloat(el.style.left) || 0;
  let fromY = parseFloat(el.style.top) || 0;
  for (const a of el.getAnimations()) {
    if (a.id !== "ed-arrange") continue;
    const t = new DOMMatrixReadOnly(getComputedStyle(el).transform === "none" ? undefined : getComputedStyle(el).transform);
    fromX += t.e;
    fromY += t.f;
    a.cancel();
  }
  el.style.left = `${to.x}px`;
  el.style.top = `${to.y}px`;
  if (reduced || typeof el.animate !== "function") return;
  const dx = fromX - to.x;
  const dy = fromY - to.y;
  if (!dx && !dy) return;
  const a = el.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "translate(0px, 0px)" }], {
    duration: ARRANGE_MS,
    easing: EASE_OUT,
  });
  a.id = "ed-arrange";
}
