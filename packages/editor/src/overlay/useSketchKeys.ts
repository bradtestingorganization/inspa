/**
 * OV-12's keys (master doc › E14 SY-1, E06 "P · Esc done"): P turns the Sketch tool on, Esc turns it off. P honours
 * `defaultPrevented`, text fields and Interact (whose keys go to the app); Esc runs in the capture phase while Sketch
 * is on and stops there, so it ends Sketch only (it doesn't also clear the selection or leave a boundary).
 */
import { useEffect } from "react";
import { isTextField } from "../keys.js";
import type { SketchStore } from "./sketch-marks.js";
import type { OverlayStore } from "./selection.js";

type KeyLike = Pick<KeyboardEvent, "key" | "code" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey" | "repeat" | "defaultPrevented" | "isComposing">;

/** What a key does to the Sketch tool: "on", "off", or null (not Sketch's). */
export function sketchKey(e: KeyLike, on: boolean, interact: boolean): "on" | "off" | null {
  if (e.defaultPrevented || e.isComposing) return null;
  if (on && e.key === "Escape") return "off";
  if (on || interact || e.repeat || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return null;
  return e.code === "KeyP" || e.key === "p" || e.key === "P" ? "on" : null;
}

export function useSketchKeys(overlay: OverlayStore, sketch: SketchStore): void {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // A field's keys are its own, and so are an open menu's (E12 SF-3: typing filters it, so "p" in "pick" is not Sketch).
      if (isTextField(e.target) || (e.target instanceof Element && e.target.closest('[role="menu"]'))) return;
      const act = sketchKey(e, sketch.getState().on, overlay.getState().interact);
      if (!act) return;
      e.preventDefault();
      if (act === "off") e.stopPropagation();
      sketch.getState().setOn(act === "on");
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [overlay, sketch]);
  // Interact takes the pointer to the app: Sketch ends there.
  useEffect(
    () =>
      overlay.subscribe((s, prev) => {
        if (s.interact && !prev.interact) sketch.getState().setOn(false);
      }),
    [overlay, sketch],
  );
}
