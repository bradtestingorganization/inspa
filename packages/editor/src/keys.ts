/**
 * The shell's keys (master doc › E14 System, SY-1, "Chrome"): ⌘\ hides all chrome, ⇧H toggles History, ⌘⇧M switches
 * Simple and Pro, ⌘⇧↵ hands off. ⌘ is Ctrl on Windows and Linux. Keys are matched on `code`, so a layout or a held
 * Shift doesn't change them. Everything but ⌘\ stays quiet while a text field has focus, so typing never fires a
 * command; ⌘\ works everywhere, it changes nothing in the project.
 */
import { useEffect } from "react";
import { writeDepth } from "./depth.js";
import type { Depth, SessionStore } from "./session.js";
import type { EditorCommands } from "./stores.js";
import type { ViewStore } from "./view.js";

/** A focused text field (or anything editable) owns the keyboard. */
export function isTextField(t: EventTarget | null): boolean {
  if (!t || typeof (t as Element).closest !== "function") return false;
  const el = t as HTMLElement;
  if (el.isContentEditable) return true;
  const tag = el.tagName;
  if (tag === "TEXTAREA" || tag === "SELECT") return true;
  if (tag !== "INPUT") return false;
  const type = (el as HTMLInputElement).type;
  return !["button", "checkbox", "radio", "range", "submit", "reset", "color", "file", "image"].includes(type);
}

/** Simple or Pro, remembered for the project (SH-15). */
export function chooseDepth(view: ViewStore, session: SessionStore, depth: Depth): void {
  view.getState().setDepth(depth);
  writeDepth(session.getState().project, depth);
}

/** Whether Hand off can fire: wired, available and something ready. */
export function canHandOff(session: SessionStore, commands: EditorCommands): boolean {
  const { handoff } = session.getState();
  return !!commands.handOff && handoff.available && handoff.ready > 0;
}

/** The keys this editor registers, as the Keyboard shortcuts section lists them (⌘ is Ctrl on Windows and Linux). */
export const SHORTCUTS: ReadonlyArray<{ keys: string; label: string }> = [
  { keys: "⌘,", label: "Settings" },
  { keys: "⌘⇧H", label: "Home" },
  { keys: "⌘K", label: "Composer" },
  { keys: "⌘P", label: "Go to a screen" },
  { keys: "⌘\\", label: "Hide or show all chrome" },
  { keys: "⇧H", label: "History" },
  { keys: "⌘⇧M", label: "Simple or Pro" },
  { keys: "⌘⇧↵", label: "Send to dev" },
  { keys: "M", label: "Minimap" },
  { keys: "⇧C", label: "Show all connectors" },
  { keys: "N", label: "Add a note" },
  { keys: "Esc", label: "Close a popover or sheet" },
];

export function useEditorKeys(view: ViewStore, session: SessionStore, commands: EditorCommands): void {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing) return;
      const cmd = e.metaKey || e.ctrlKey;
      // ⌘, opens Settings (C10), from anywhere, a text field too: it changes nothing in the project.
      if (cmd && !e.shiftKey && !e.altKey && e.code === "Comma") {
        e.preventDefault();
        view.getState().openSheet("settings");
        return;
      }
      // ⌘⇧H opens Home (C02), the mark menu's first item.
      if (cmd && e.shiftKey && !e.altKey && e.code === "KeyH") {
        e.preventDefault();
        view.getState().openSheet("home");
        return;
      }
      if (cmd && !e.shiftKey && !e.altKey && e.code === "Backslash") {
        e.preventDefault();
        const hiding = !view.getState().chromeHidden;
        view.getState().toggleChrome();
        // Focus never stays on a hidden island.
        if (hiding && document.activeElement instanceof HTMLElement && document.activeElement.closest(".ed-isl, .ed-pop")) document.activeElement.blur();
        return;
      }
      if (isTextField(e.target)) return;
      if (!cmd && !e.altKey && e.shiftKey && e.code === "KeyH") {
        e.preventDefault();
        if (view.getState().chromeHidden) view.getState().toggleChrome();
        view.getState().toggle("history");
        return;
      }
      // ⇧C (E05): every connector at full strength with its label, or back.
      if (!cmd && !e.altKey && e.shiftKey && e.code === "KeyC") {
        e.preventDefault();
        view.getState().toggleConnectors();
        return;
      }
      if (cmd && e.shiftKey && !e.altKey && e.code === "KeyM") {
        e.preventDefault();
        chooseDepth(view, session, view.getState().depth === "pro" ? "simple" : "pro");
        return;
      }
      if (cmd && e.shiftKey && !e.altKey && (e.code === "Enter" || e.code === "NumpadEnter")) {
        e.preventDefault();
        if (canHandOff(session, commands)) commands.handOff!();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [view, session, commands]);
}
