/**
 * The composer's keys (master doc › E10 Composer, Keys; E14 SY-1; keys follow focus). Two are global: ⌘K focuses the
 * composer from anywhere and ⌘P opens it in Go to mode. The rest belong to the input and are handled on it, so the
 * canvas keeps ↵, Tab, ⇧Tab and Esc whenever the composer isn't focused. A key another handler took
 * (`defaultPrevented`) is left alone.
 */
import { useEffect } from "react";
import type { ComposerStore } from "./store.js";

export function useComposerKeys(store: ComposerStore, focus: () => void, hidden: () => boolean): void {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing) return;
      if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return;
      if (e.code !== "KeyK" && e.code !== "KeyP") return;
      if (hidden()) return;
      e.preventDefault();
      store.getState().setGoTo(e.code === "KeyP");
      focus();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [store, focus, hidden]);
}

export type InputKey = "send" | "send-x3" | "newline" | "accept" | "mode" | "recall" | "up" | "down" | "leave" | "untarget" | null;

/** What a key in the input does; null leaves it to the field. */
export function inputKey(e: Pick<KeyboardEvent, "key" | "shiftKey" | "metaKey" | "ctrlKey" | "altKey">, text: string, caretAtStart: boolean): InputKey {
  const cmd = e.metaKey || e.ctrlKey;
  switch (e.key) {
    case "Enter":
      if (e.shiftKey) return "newline";
      return cmd ? "send-x3" : "send";
    case "Tab":
      return e.shiftKey ? "mode" : "accept";
    case "ArrowUp":
      return text === "" ? "recall" : "up";
    case "ArrowDown":
      return "down";
    case "Escape":
      return "leave";
    case "Backspace":
      return caretAtStart && !cmd && !e.altKey ? "untarget" : null;
    default:
      return null;
  }
}
