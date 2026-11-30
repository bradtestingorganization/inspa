/**
 * Arrange by flow on the canvas (master doc › E05 Flow, FR-15): the canvas menu's Arrange by flow moves every frame to
 * its place in navigation order through the host's `move` (the frame commands, FR-1), gliding there in 320 ms on
 * transform only (a FLIP; instant under reduced motion). The whole arrange is
 * one canvas undo step: ⌘Z (Ctrl+Z) on the canvas, or the toast's Undo, puts every frame back at once.
 *
 * Frames moved by hand since the last arrange stay put; Rearrange everything (in the canvas menu once there is such a
 * frame) moves them too. "Moved by hand" is a frame no longer where the last arrange left it, kept for this window: the
 * layout does not record it, so after a reload the first arrange moves every frame.
 *
 * The order comes from the flows' steps first, then the links found in the code. Arranging on first open is the host's
 * (hostPages); `/arrange` in the composer runs this.
 */
import { useCallback, useEffect, useRef } from "react";
import { useStore } from "zustand";
import type { DocStore } from "../doc.js";
import type { FrameCommands } from "../frames/commands.js";
import { isTextField } from "../keys.js";
import { toast } from "../surfaces/toasts.js";
import { ARRANGE_MS } from "./arrange.js";
import { type ArrangeStep, arrangeStep, type FrameMove, movedByHand, placesAfter } from "./arrangeStep.js";

type Places = Map<string, { x: number; y: number }>;

export interface Arrange {
  arrange?: () => void;
  /** Only while a frame has been moved by hand since the last arrange. */
  rearrange?: () => void;
}

export function useArrange(doc: DocStore, commands: FrameCommands, root: React.RefObject<HTMLElement | null>): Arrange {
  const last = useRef<(ArrangeStep & { placedBefore: Places | null }) | null>(null);
  /** Where the last arrange left every frame (null: no arrange in this window yet). */
  const placed = useRef<Places | null>(null);
  const anyMoved = useStore(doc, (s) => movedByHand(s.frames, placed.current).size > 0);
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

  /** The arrange is still the canvas's last step: every frame it moved is where it put it (no drag or arrange since). */
  const pending = useCallback(() => {
    const step = last.current;
    if (!step) return false;
    const at = new Map(doc.getState().frames.map((f) => [f.id, f]));
    if (step.moves.every((m) => at.get(m.id)?.x === m.x && at.get(m.id)?.y === m.y)) return true;
    last.current = null;
    return false;
  }, [doc]);

  const undo = useCallback(() => {
    if (!pending()) return false;
    const { back, placedBefore } = last.current as ArrangeStep & { placedBefore: Places | null };
    last.current = null;
    placed.current = placedBefore;
    apply(back);
    return true;
  }, [apply, pending]);

  const run = useCallback(
    (everything: boolean) => {
      const { frames, arrows, flows } = doc.getState();
      const moved = movedByHand(frames, placed.current);
      // The flows' steps set the order first (they draw no connector of their own), then the links found in the code.
      const steps = flows.flatMap((f) => f.steps.slice(1).map((to, i) => ({ from: f.steps[i]!, to })));
      const step = arrangeStep(frames, [...steps, ...arrows], { moved, everything });
      const stays = !everything && moved.size ? ` · ${moved.size === 1 ? "1 frame you moved stays" : `${moved.size} frames you moved stay`}` : "";
      if (!step.moves.length) {
        toast(`Already arranged by flow${stays}`);
        return;
      }
      last.current = { ...step, placedBefore: placed.current };
      // Frames that stayed (moved by hand) keep their own place as the one the next arrange compares with, so they
      // stay moved by hand until Rearrange everything.
      const next = placesAfter(frames, step.moves);
      if (!everything)
        for (const id of moved) {
          const was = placed.current?.get(id);
          if (was) next.set(id, was);
        }
      placed.current = next;
      apply(step.moves);
      toast(`${everything ? "Rearranged everything" : "Arranged by flow"}${stays}`, { undo: () => void undo() });
    },
    [apply, doc, undo],
  );
  const arrange = useCallback(() => run(false), [run]);
  const rearrange = useCallback(() => run(true), [run]);

  // ⌘Z takes the arrange back while it is the canvas's last step; otherwise the key is left to whoever owns it. It is
  // taken first (capture) and stopped there, so the same press never also undoes a change to the code (the host's
  // session undo listens for ⌘Z on the window too).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.code !== "KeyZ" || !(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey || e.defaultPrevented) return;
      if (isTextField(e.target) || !pending()) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      undo();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [pending, undo]);

  if (!move) return {};
  return anyMoved ? { arrange, rearrange } : { arrange };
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
