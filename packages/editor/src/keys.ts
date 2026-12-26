/**
 * The shell's keys (master doc › E14 System, SY-1, "Chrome"): ⌘\ hides all chrome, ⇧H toggles History, ⌘⇧↵ hands off. ⌘ is Ctrl on Windows and Linux. Keys are matched on `code`, so a layout or a held
 * Shift doesn't change them. Everything but ⌘\ stays quiet while a text field has focus, so typing never fires a
 * command; ⌘\ works everywhere, it changes nothing in the project.
 */
import { useEffect } from "react";
import { makeItReal } from "./drafts/makeItReal.js";
import type { SessionReader } from "./session.js";
import type { EditorCommands } from "./stores.js";
import type { ViewStore } from "./view.js";
import type { Region } from "./focus.js";

export { nextRegion, type Region } from "./focus.js";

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

/** Whether Hand off can fire: wired, available and something ready. */
export function canHandOff(session: SessionReader, commands: EditorCommands): boolean {
  const { handoff } = session.getState();
  return !!commands.loadHandoff && handoff.available && handoff.ready > 0;
}

/** The keys this editor registers, as the Keyboard shortcuts section lists them (⌘ is Ctrl on Windows and Linux). */
export const SHORTCUTS: ReadonlyArray<{ keys: string; label: string }> = [
  { keys: "⌘,", label: "Settings" },
  { keys: "⌘⇧H", label: "Home" },
  { keys: "⌘Z / ⌘⇧Z", label: "Undo / Redo" },
  { keys: "F6 / ⇧F6", label: "Next / previous region" },
  { keys: "?", label: "Keyboard shortcuts" },
  { keys: "⌘K", label: "Write a message" },
  { keys: "⌘P", label: "Go to a screen" },
  { keys: "⌘\\", label: "Hide or show all chrome" },
  { keys: "⇧H", label: "History" },
  { keys: "⌘⇧↵", label: "Create PR" },
  { keys: "M", label: "Map" },
  { keys: "⇧C", label: "Show connectors" },
  { keys: "N", label: "Add a note" },
  { keys: "Esc", label: "Close a popover or sheet" },
];

/** SY-1, the keyboard map as the E14 board groups it. Each row is a label and the keys, in order. */
export const SHORTCUT_GROUPS: ReadonlyArray<{
  title: string;
  /** The region its keys work in (V3-04 › Shortcut sheet: the focused region's group comes first). */
  region: Region | "anywhere";
  rows: ReadonlyArray<{ label: string; keys: readonly string[] }>;
}> = [
  {
    title: "Tools",
    region: "canvas",
    rows: [
      { label: "Move", keys: ["V"] },
      { label: "Edit", keys: ["E"] },
      { label: "Comment", keys: ["C"] },
      { label: "Draw", keys: ["D"] },
      { label: "Note", keys: ["N"] },
      { label: "Pan (hold)", keys: ["Space"] },
    ],
  },
  {
    title: "Getting around",
    region: "canvas",
    rows: [
      { label: "Zoom in, out", keys: ["⌘+", "⌘−"] },
      { label: "100%", keys: ["⌘0"] },
      { label: "See all pages · what is picked", keys: ["⇧1", "⇧2"] },
      { label: "Open one page", keys: ["F"] },
      { label: "Map", keys: ["M"] },
      { label: "Next · previous state", keys: ["←", "→"] },
      { label: "Spread a page's states", keys: ["⇧S"] },
      { label: "Keep this state on the canvas", keys: ["⌘⇧S"] },
      { label: "All links between pages", keys: ["⇧C"] },
      { label: "Reload the page", keys: ["⌘R"] },
    ],
  },
  {
    title: "Picking and editing",
    region: "canvas",
    rows: [
      { label: "Go inside · back out", keys: ["↵", "⇧↵"] },
      { label: "Next · previous beside it", keys: ["Tab", "⇧Tab"] },
      { label: "All like this", keys: ["⌘⇧A"] },
      { label: "Measure (hold)", keys: ["⌥"] },
      { label: "Move earlier · later", keys: ["⌘↑", "⌘↓"] },
      { label: "Duplicate · delete", keys: ["⌘D", "⌫"] },
      { label: "Make component", keys: ["⌥⌘K"] },
      { label: "Lock from agents", keys: ["L"] },
      { label: "Undo · redo", keys: ["⌘Z", "⌘⇧Z"] },
      { label: "Open in code editor", keys: ["⌘O"] },
    ],
  },
  {
    title: "Drawing",
    region: "canvas",
    rows: [
      { label: "Screen · rectangle · circle", keys: ["F", "R", "O"] },
      { label: "Arrow · line", keys: ["L", "⇧L"] },
      { label: "Pencil · highlighter · eraser", keys: ["P", "⇧P", "⇧E"] },
      { label: "Text", keys: ["T"] },
      { label: "Keep the tool", keys: ["Q"] },
      { label: "Straight, square or in line (hold)", keys: ["⇧"] },
      { label: "From the center · move a copy (hold)", keys: ["⌥"] },
      { label: "No snapping (hold)", keys: ["⌘"] },
      { label: "Move it while you draw it (hold)", keys: ["Space"] },
      { label: "Copy · paste a look", keys: ["⌥⌘C", "⌥⌘V"] },
      { label: "Forward · backward", keys: ["⌘]", "⌘["] },
      { label: "Group · ungroup", keys: ["⌘G", "⇧⌘G"] },
      { label: "See-through", keys: ["1", "to", "0"] },
    ],
  },
  {
    title: "Chat",
    region: "composer",
    rows: [
      { label: "Composer", keys: ["⌘K"] },
      { label: "Go to", keys: ["⌘P"] },
      { label: "Send · three versions", keys: ["↵", "⌘↵"] },
      { label: "New line", keys: ["⇧↵"] },
      { label: "Stop what I asked for", keys: ["⌘."] },
      { label: "Stop everything", keys: ["⌘⇧."] },
      { label: "Create PR", keys: ["⌘⇧↵"] },
      { label: "Paste as a reference", keys: ["⌘⇧V"] },
    ],
  },
  {
    title: "Panels and windows",
    region: "anywhere",
    rows: [
      { label: "Hide all panels", keys: ["⌘\\"] },
      { label: "Close side panel", keys: ["\\"] },
      { label: "Frames · Library · Chat · History · Context", keys: ["⌘1", "to", "⌘5"] },
      { label: "History", keys: ["⇧H"] },
      { label: "Next part of the window", keys: ["F6"] },
      { label: "Next tab · Previous tab", keys: ["⌃⇥", "⌃⇧⇥"] },
      { label: "Close tab", keys: ["⌘W"] },
      { label: "Home · Settings", keys: ["⌘⇧H", "⌘,"] },
      { label: "All shortcuts", keys: ["?"] },
    ],
  },
];

export function useEditorKeys(view: ViewStore, session: SessionReader, commands: EditorCommands): void {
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
      // An inspector field that isn't mid-edit (focus came back after a pick or Enter) leaves ⌘Z to the session.
      const idleField = cmd && e.code === "KeyZ" && (e.target as HTMLElement).matches?.(".ed-f-wrap input:not([data-dirty])");
      if (isTextField(e.target) && !idleField) return;
      // ?: the shortcuts sheet.
      if (!cmd && !e.altKey && e.key === "?") {
        e.preventDefault();
        view.getState().openSheet("shortcuts");
        return;
      }
      // ⌘Z / ⌘⇧Z (Ctrl+Y too): the last thing done, in the code or on the canvas (undo/undoRouter.ts).
      const redo = e.code === "KeyZ" ? e.shiftKey : e.code === "KeyY" && e.ctrlKey && !e.shiftKey;
      if (cmd && !e.altKey && (e.code === "KeyZ" || redo) && (redo ? commands.redo : commands.undo)) {
        e.preventDefault();
        (redo ? commands.redo : commands.undo)!();
        return;
      }
      if (!cmd && !e.altKey && e.shiftKey && e.code === "KeyH") {
        e.preventDefault();
        if (view.getState().chromeHidden) view.getState().toggleChrome();
        view.getState().toggleHistory();
        return;
      }
      // ⇧C (E05): every connector at full strength with its label, or back.
      if (!cmd && !e.altKey && e.shiftKey && e.code === "KeyC") {
        e.preventDefault();
        view.getState().toggleConnectors();
        return;
      }
      if (cmd && e.shiftKey && !e.altKey && (e.code === "Enter" || e.code === "NumpadEnter")) {
        e.preventDefault();
        // ⌘⇧↵ is the primary action: in a draft that is Make it real (link it to a repo), never the hand-off
        // (Decisions › Words). The picker drops from the primary button, so it shows with the draft off-screen.
        if (view.getState().depth === "draft") return makeItReal(document.querySelector('[data-testid="editor-handoff"]'));
        if (canHandOff(session, commands)) view.getState().openSheet("handoff");
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [view, session, commands]);
}
