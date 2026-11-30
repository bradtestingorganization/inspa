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
  return (!!commands.handOff || !!commands.loadHandoff) && handoff.available && handoff.ready > 0;
}

const REGIONS = [
  '[data-testid="project-island"]',
  '[data-testid="editor-rail"]',
  '[data-testid="editor-canvas"]',
  '[data-testid="editor-inspector"]',
  '[data-testid="composer"]',
  '[data-testid="people-island"]',
];

/** F6: focus moves to the next region that is on screen; a region with no focusable child takes focus itself. */
function cycleRegion(step: 1 | -1): void {
  const els = REGIONS.map((q) => document.querySelector<HTMLElement>(q)).filter(
    (el): el is HTMLElement => !!el && !el.hasAttribute("inert") && el.offsetParent !== null,
  );
  if (els.length === 0) return;
  const at = els.findIndex((el) => el.contains(document.activeElement));
  const next = els[(at + step + els.length) % els.length]!;
  const target = next.querySelector<HTMLElement>('button:not([disabled]), [href], input, textarea, [tabindex]:not([tabindex="-1"])') ?? next;
  if (!target.hasAttribute("tabindex") && target === next) target.setAttribute("tabindex", "-1");
  target.focus();
}

/** Send to dev: the sheet when the host has one, else its own command. */
export function openHandoff(view: ViewStore, commands: EditorCommands): void {
  if (commands.loadHandoff) view.getState().openSheet("handoff");
  else commands.handOff?.();
}

/** The keys this editor registers, as the Keyboard shortcuts section lists them (⌘ is Ctrl on Windows and Linux). */
export const SHORTCUTS: ReadonlyArray<{ keys: string; label: string }> = [
  { keys: "⌘,", label: "Settings" },
  { keys: "⌘⇧H", label: "Home" },
  { keys: "⌘Z / ⌘⇧Z", label: "Undo / Redo" },
  { keys: "F6 / ⇧F6", label: "Next / previous region" },
  { keys: "?", label: "Keyboard shortcuts" },
  { keys: "⌘K", label: "Composer" },
  { keys: "⌘P", label: "Go to a screen" },
  { keys: "⌘\\", label: "Hide or show all chrome" },
  { keys: "⇧H", label: "History" },
  { keys: "⌘⇧↵", label: "Send to dev" },
  { keys: "M", label: "Minimap" },
  { keys: "⇧C", label: "Show all connectors" },
  { keys: "N", label: "Add a note" },
  { keys: "Esc", label: "Close a popover or sheet" },
];

/** SY-1, the keyboard map as the E14 board groups it. Each row is a label and the keys, in order. */
export const SHORTCUT_GROUPS: ReadonlyArray<{ title: string; rows: ReadonlyArray<{ label: string; keys: readonly string[] }> }> = [
  {
    title: "Tools",
    rows: [
      { label: "Select", keys: ["V"] },
      { label: "Interact", keys: ["I"] },
      { label: "Draft frame", keys: ["D"] },
      { label: "Sketch", keys: ["P"] },
      { label: "Comment", keys: ["C"] },
      { label: "Note", keys: ["N"] },
      { label: "Pan (hold)", keys: ["Space"] },
    ],
  },
  {
    title: "Camera and frames",
    rows: [
      { label: "Zoom in, out", keys: ["⌘+", "⌘−"] },
      { label: "100%", keys: ["⌘0"] },
      { label: "Fit all · selection", keys: ["⇧1", "⇧2"] },
      { label: "Focus screen", keys: ["F"] },
      { label: "Minimap", keys: ["M"] },
      { label: "Cycle states", keys: ["←", "→"] },
      { label: "Spread", keys: ["⇧S"] },
      { label: "Pin current state", keys: ["⌘⇧S"] },
      { label: "All connectors", keys: ["⇧C"] },
      { label: "Fidelity: Lo-fi · Mid · Real", keys: ["⇧F"] },
      { label: "Reload frame", keys: ["⌘R"] },
    ],
  },
  {
    title: "Selection and edits",
    rows: [
      { label: "Child · parent", keys: ["↵", "⇧↵"] },
      { label: "Next · previous sibling", keys: ["Tab", "⇧Tab"] },
      { label: "All like this", keys: ["⌘⇧A"] },
      { label: "Measure (hold)", keys: ["⌥"] },
      { label: "Move within parent", keys: ["⌘↑", "⌘↓"] },
      { label: "Duplicate · delete", keys: ["⌘D", "⌫"] },
      { label: "Make component", keys: ["⌥⌘K"] },
      { label: "Lock from agents", keys: ["L"] },
      { label: "Undo · redo", keys: ["⌘Z", "⌘⇧Z"] },
      { label: "Open in code editor", keys: ["⌘O"] },
    ],
  },
  {
    title: "Composer and runs",
    rows: [
      { label: "Composer", keys: ["⌘K"] },
      { label: "Go to", keys: ["⌘P"] },
      { label: "Send · ×3", keys: ["↵", "⌘↵"] },
      { label: "New line", keys: ["⇧↵"] },
      { label: "Runs tray", keys: ["⌘J"] },
      { label: "Stop my runs", keys: ["⌘."] },
      { label: "Stop all (host)", keys: ["⌘⇧."] },
      { label: "Send to dev", keys: ["⌘⇧↵"] },
      { label: "Paste as a reference", keys: ["⌘⇧V"] },
    ],
  },
  {
    title: "Chrome",
    rows: [
      { label: "Hide all chrome", keys: ["⌘\\"] },
      { label: "Close side panel", keys: ["\\"] },
      { label: "Rail panels", keys: ["⌘1", "to", "⌘7"] },
      { label: "History", keys: ["⇧H"] },
      { label: "Next region", keys: ["F6"] },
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
      // F6 / ⇧F6: the next region (islands, panels, canvas, inspector, composer), SY-1.
      if (e.key === "F6" && !cmd && !e.altKey) {
        e.preventDefault();
        cycleRegion(e.shiftKey ? -1 : 1);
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
      // ⌘Z / ⌘⇧Z: Undo and Redo the session's steps (SY-1).
      if (cmd && !e.altKey && e.code === "KeyZ" && (e.shiftKey ? commands.redo : commands.undo)) {
        e.preventDefault();
        (e.shiftKey ? commands.redo : commands.undo)!();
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
        if (view.getState().depth === "simple") return makeItReal(document.querySelector('[data-testid="editor-handoff"]'));
        if (canHandOff(session, commands)) openHandoff(view, commands);
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [view, session, commands]);
}
