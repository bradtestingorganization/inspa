/**
 * The runs' keys (master doc › E14 System, SY-1): ⌘J opens or closes the runs tray, ⌘. stops my runs, ⌘⇧. stops every
 * run in the session (the host's key; solo, you are the host). ⌘ is Ctrl on Windows and Linux. They change no text, so
 * they work in a text field too; a key another handler already took (`defaultPrevented`) is left alone.
 */
import { useEffect, type RefObject } from "react";
import type { RunsCommands, RunsStore } from "./store.js";

const STOPPABLE = new Set(["running", "waiting", "landing"]);

export function useRunsKeys(store: RunsStore, commands: RunsCommands, you: string | null, pill: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing) return;
      if (!(e.metaKey || e.ctrlKey) || e.altKey) return;
      if (!e.shiftKey && e.code === "KeyJ") {
        e.preventDefault();
        const open = store.getState().trayOpen;
        store.getState().setTray(!open);
        if (open) pill.current?.focus();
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
  }, [store, commands, you, pill]);
}
