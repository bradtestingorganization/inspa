/**
 * The states' keys: ← and → cycle the open page's states, and ⇧S on the canvas spreads a picked page's states side by
 * side, and folds them back. They do nothing while a text field has the keyboard, when another handler took the key
 * first, while it repeats, or while anything but the canvas or the open page's bar has focus (a panel's list, a resize handle, a menu).
 */
import { useEffect, useRef } from "react";
import { isTextField } from "../keys.js";
import { useDocApi, useViewApi } from "../stores.js";
import { useFrameCommands, useFrameFacts } from "./facts.js";
import { isSpreadOf } from "./spread.js";
import { cycleState } from "./states.js";

const free = (e: KeyboardEvent): boolean => {
  if (e.defaultPrevented || e.repeat || e.metaKey || e.ctrlKey || e.altKey || isTextField(e.target)) return false;
  const t = e.target as Element | null;
  if (!t || t === document.body || t === document.documentElement || !t.closest) return true;
  return !t.closest('[role="menu"]') && (t.matches('[data-region="canvas"]') || !!t.closest("[data-frame], .pg-open"));
};

/** `onKey` hears every free key; true when it took it. */
function useCanvasKey(onKey: (e: KeyboardEvent) => boolean) {
  const latest = useRef(onKey);
  latest.current = onKey;
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (free(e) && latest.current(e)) e.preventDefault();
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, []);
}

export function useStateKeys(id: string) {
  const facts = useFrameFacts(id);
  const { switchState } = useFrameCommands();
  useCanvasKey((e) => {
    const dir = e.shiftKey ? 0 : e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    const next = dir && facts && !facts.statesPending ? cycleState(facts, dir) : null;
    if (next === null || !switchState) return false;
    switchState(id, next);
    return true;
  });
}

export function useSpreadKey() {
  const view = useViewApi();
  const doc = useDocApi();
  const { spreadStates, collapseStates } = useFrameCommands();
  useCanvasKey((e) => {
    const { selected, selection, focusedFrame } = view.getState();
    const page = doc.getState().frames.find((f) => f.id === selected);
    if (e.code !== "KeyS" || !e.shiftKey || !page || page.draft || selection.length !== 1 || focusedFrame) return false;
    // Any spread row (states, sizes or themes) folds back, as the bracket's "Collapse ⇧S" says.
    const run = doc.getState().frames.some((f) => isSpreadOf(f, page.id)) ? collapseStates : spreadStates;
    run?.(page.id);
    return !!run;
  });
}
