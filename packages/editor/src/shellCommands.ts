/**
 * The shell's commands in the composer's `/` list (master doc › E14 SY-1, E10 CM-3b): Settings, Home, History, Undo,
 * Redo, Send to dev, Share, Keyboard shortcuts, Hide chrome. Only the palette registry is touched
 * (composer/commands.ts `registerCommand`); a command whose host command is missing is left out, so there is never a
 * row that does nothing.
 */
import { useEffect } from "react";
import { toast } from "./surfaces/toasts.js";
import { registerCommand } from "./composer/commands.js";
import { openHandoff } from "./keys.js";
import type { SessionStore } from "./session.js";
import type { EditorCommands } from "./stores.js";
import type { ViewStore } from "./view.js";

export function useShellCommands(view: ViewStore, session: SessionStore, commands: EditorCommands): void {
  useEffect(() => {
    const v = () => view.getState();
    const list = [
      { name: "settings", description: "preferences and connections", key: "⌘,", run: () => v().openSheet("settings") },
      { name: "home", description: "your projects and drafts", key: "⌘⇧H", run: () => v().openSheet("home") },
      { name: "history", description: "the session's history and changes", key: "⇧H", run: () => v().openHistory() },
      { name: "shortcuts", description: "every key", key: "?", run: () => v().openSheet("shortcuts") },
      { name: "hide-chrome", description: "hide or show all panels", key: "⌘\\", run: () => v().toggleChrome() },
      { name: "share", description: "a link to this project", run: () => (commands.share ? commands.share() : v().toggle("share")) },
      { name: "connectors", description: "show or hide the connector and flow arrows", key: "⇧C", run: () => v().toggleConnectors() },
      { name: "minimap", description: "the map of the canvas", key: "M", run: () => v().toggleMinimap() },
      ...(commands.sessionCards ? [{ name: "sessions", description: "every design session of this project", run: () => v().openSheet("sessions") }] : []),
      ...(commands.catchUp ? [{ name: "catch-up", description: "bring this session up to date with the latest", run: () => commands.catchUp!() }] : []),
      ...(commands.forkSession ? [{ name: "fork", description: "a new session from here", run: () => commands.forkSession!() }] : []),
      ...(commands.renameSession ? [{ name: "rename-session", description: "give this session a name", run: () => commands.renameSession!() }] : []),
      ...(commands.whatsNew ? [{ name: "whats-new", description: "what changed in inspa", run: () => commands.whatsNew!() }] : []),
      ...(commands.feedback ? [{ name: "feedback", description: "tell the inspa team", run: () => commands.feedback!() }] : []),
      ...(commands.undo ? [{ name: "undo", description: "the last step", key: "⌘Z", run: () => commands.undo!() }] : []),
      ...(commands.redo ? [{ name: "redo", description: "the step you undid", key: "⌘⇧Z", run: () => commands.redo!() }] : []),
      ...(commands.handOff || commands.loadHandoff
        ? [
            {
              name: "send-to-dev",
              description: "your changes to the engineers",
              key: "⌘⇧↵",
              // A draft has no Send to dev (Decisions › Files, not modes): the command never opens the hand-off there.
              run: () => view.getState().depth !== "simple" && session.getState().handoff.ready > 0 && openHandoff(view, commands),
            },
          ]
        : []),
    ];
    const off = list.map(registerCommand);
    return () => off.forEach((f) => f());
  }, [view, session, commands]);
}

const WELCOME_KEY = "inspa.editor.welcomed";

/** First run (C01): once per browser, one toast that says where to start. Never again after it. */
export function useFirstRun(): void {
  useEffect(() => {
    try {
      if (localStorage.getItem(WELCOME_KEY)) return;
      localStorage.setItem(WELCOME_KEY, "1");
    } catch {
      return;
    }
    toast("Welcome to inspa: press ⌘K to describe a change, ? for every key");
  }, []);
}
