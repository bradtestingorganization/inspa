/**
 * ← and → cycle the selected frame's states (FR-3; SY-1 gives ← → to the state chip while a frame is selected). The
 * key does nothing while a text field has the keyboard, with a modifier held, or when another handler took it first
 * (`defaultPrevented`: an element selection or the overlay). Each frame's state chip mounts it for its own frame; only
 * the selected, single frame acts.
 */
import { useEffect, useRef } from "react";
import { isTextField } from "../keys.js";
import { useViewApi } from "../stores.js";
import type { FrameFacts } from "./facts.js";
import { cycleState } from "./states.js";

export function useStateKeys(id: string, facts: FrameFacts | null, simple: boolean, switchState: ((id: string, state: string) => void) | undefined) {
  const view = useViewApi();
  const latest = useRef({ facts, simple, switchState });
  latest.current = { facts, simple, switchState };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || (e.key !== "ArrowLeft" && e.key !== "ArrowRight")) return;
      if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || isTextField(e.target)) return;
      const v = view.getState();
      if (v.selected !== id || v.selection.length !== 1) return;
      const { facts: f, simple: s, switchState: go } = latest.current;
      if (!f || !go) return;
      const next = cycleState(f, e.key === "ArrowRight" ? 1 : -1, s);
      if (next === null) return;
      e.preventDefault();
      go(id, next);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [id, view]);
}
