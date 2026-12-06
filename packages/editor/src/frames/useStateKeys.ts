/**
 * ← and → cycle the selected frame's states (FR-3; SY-1 gives ← → to the state chip while a frame is selected). The
 * key does nothing while a text field has the keyboard, with a modifier held, or when another handler took it first
 * (`defaultPrevented`), while it repeats, or while anything but the page or this frame has focus (a panel's list, a
 * resize handle, a menu). Each frame's state chip mounts it for its own frame; only
 * the selected, single frame acts.
 */
import { useEffect, useRef } from "react";
import { isTextField } from "../keys.js";
import { useViewApi } from "../stores.js";
import type { FrameFacts } from "./facts.js";
import { cycleState } from "./states.js";

export function useStateKeys(
  id: string,
  facts: FrameFacts | null,
  simple: boolean,
  switchState: ((id: string, state: string) => void) | undefined,
  toggleSpread?: () => void,
) {
  const view = useViewApi();
  const latest = useRef({ facts, simple, switchState, toggleSpread });
  latest.current = { facts, simple, switchState, toggleSpread };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // ⇧S spreads the selected frame's states side by side, and folds them back (FR-7).
      const spread = e.code === "KeyS" && e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey;
      if (e.defaultPrevented || (!spread && e.key !== "ArrowLeft" && e.key !== "ArrowRight")) return;
      if (e.repeat || e.metaKey || e.ctrlKey || e.altKey || (e.shiftKey && !spread) || isTextField(e.target)) return;
      // Something else has the keyboard (a panel's list, a resize handle, a menu): only the page itself or this frame.
      const t = e.target as Element | null;
      // The canvas region itself (V3-04: F6 or a click gives it focus) is the page's keyboard too.
      const free =
        !t || t === document.body || t === document.documentElement || t.matches?.('[data-region="canvas"]') || t.closest?.(`[data-frame="${CSS.escape(id)}"]`);
      if (!free || t?.closest?.('[role="menu"]')) return;
      const v = view.getState();
      if (v.selected !== id || v.selection.length !== 1) return;
      const { facts: f, simple: s, switchState: go, toggleSpread: tog } = latest.current;
      if (spread) {
        if (!tog) return;
        e.preventDefault();
        tog();
        return;
      }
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
