/**
 * The window's chrome keys (master doc › E14 System, SY-1): ⌘\ (Ctrl+\ on Windows and Linux) hides all chrome and
 * brings it back; M opens and closes the minimap (SH-5). This is the one listener for both: the islands read the same
 * `chromeHidden`, so nothing else binds ⌘\ (two listeners would toggle twice and cancel out).
 *
 * Single-letter keys act only when no text field has focus and no modifier is held (⌘M minimises the window on macOS).
 */
import { useEffect } from "react";
import type { ViewStore } from "./view.js";

/** A text field (or anything editable) has the key: single-letter shortcuts leave it alone. */
export function isTyping(t: EventTarget | null): boolean {
  const el = t as HTMLElement | null;
  return !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable === true);
}

/** What a keydown does to the chrome, or null when it is not one of these keys. */
export function chromeKey(e: Pick<KeyboardEvent, "key" | "code" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey" | "repeat" | "target">): "chrome" | "minimap" | null {
  const mod = e.metaKey || e.ctrlKey;
  if (mod && !e.altKey && !e.shiftKey && (e.key === "\\" || e.code === "Backslash")) return "chrome";
  if (!mod && !e.altKey && !e.shiftKey && !e.repeat && (e.key === "m" || e.key === "M") && !isTyping(e.target)) return "minimap";
  return null;
}

export function useChromeKeys(view: ViewStore) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      const k = chromeKey(e);
      if (!k) return;
      e.preventDefault();
      if (k === "chrome") view.getState().toggleChrome();
      else if (!view.getState().chromeHidden) view.getState().toggleMinimap();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [view]);
}
