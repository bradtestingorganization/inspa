/**
 * Arrange by flow on the canvas (master doc › E05 Flow, FR-15): the canvas menu's Arrange by flow moves every frame to
 * its place in navigation order through the host's `move` (the frame commands, FR-1), gliding there in 320 ms
 * (instant under reduced motion: the glide is CSS under `prefers-reduced-motion: no-preference`). The whole arrange is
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

export function useArrange(
  doc: DocStore,
  commands: FrameCommands,
  root: React.RefObject<HTMLElement | null>,
): (() => void) | undefined {
  const last = useRef<FrameMove[] | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const move = commands.move;

  const apply = useCallback(
    (moves: readonly FrameMove[]) => {
      if (!move) return;
      const el = root.current;
      if (el) {
        el.dataset.arranging = "";
        clearTimeout(timer.current);
        timer.current = setTimeout(() => delete el.dataset.arranging, ARRANGE_MS + 40);
      }
      for (const m of moves) move(m.id, m.x, m.y);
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
