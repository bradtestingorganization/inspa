/**
 * ⌘. stops my runs, ⌘⇧. stops every run in the session (⌘ is Ctrl on Windows and Linux). They change no text, so they
 * work in a text field too; a key another handler already took (`defaultPrevented`) is left alone.
 */
import { useEffect } from "react";
import type { RunsHost } from "./cards.js";

/** A landing run is not stopped: its step is written and goes in. */
const STOPPABLE = new Set(["running", "waiting"]);

export function useRunsKeys({ store, commands }: RunsHost, you: string): void {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing) return;
      if (!(e.metaKey || e.ctrlKey) || e.altKey || e.code !== "Period") return;
      e.preventDefault();
      const ids = store
        .getState()
        .runs.filter((r) => STOPPABLE.has(r.state) && (e.shiftKey || r.by === you))
        .map((r) => r.id);
      if (ids.length) commands.stop?.(ids);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [store, commands, you]);
}
