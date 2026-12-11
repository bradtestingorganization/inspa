/**
 * The runs' keys (master doc › V3-09 Runs › Keys; E14 System, SY-1): ⌘J expands or folds the run stack (focus moves
 * to its first line), ⌘. stops my runs, ⌘⇧. stops every run in the session (the host's key; solo, you are the host).
 * ⌘ is Ctrl on Windows and Linux. They change no text, so they work in a text field too; a key another handler
 * already took (`defaultPrevented`) is left alone.
 */
import { useEffect } from "react";
import type { RunsCommands, RunsStore } from "./store.js";

/** A landing run is not stopped: its step is written and goes in (RN-3 Landing). */
const STOPPABLE = new Set(["running", "waiting"]);

export function useRunsKeys(store: RunsStore, commands: RunsCommands, you: string | null, focusFirst: () => void): void {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing) return;
      if (!(e.metaKey || e.ctrlKey) || e.altKey) return;
      if (!e.shiftKey && e.code === "KeyJ") {
        e.preventDefault();
        const open = store.getState().expanded;
        store.getState().setExpanded(!open);
        if (!open) focusFirst();
        return;
      }
      if (e.code === "Period") {
        e.preventDefault();
        const ids = store
          .getState()
          .runs.filter((r) => STOPPABLE.has(r.state) && (e.shiftKey || r.by === you))
          .map((r) => r.id);
        if (ids.length) commands.stop?.(ids);
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [store, commands, you, focusFirst]);
}
