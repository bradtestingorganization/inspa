/** Help commands: they open the keyboard cheat sheet. */
import type { Command } from "../commands.js";

export interface HelpCommandsCtx {
  openCheatsheet: () => void;
}

export function helpCommands(ctx: HelpCommandsCtx): Command[] {
  const run = ctx.openCheatsheet;
  return [
    { id: "nudge", title: "Nudge: arrow keys step margin, Shift+arrows step size (Enter applies, Esc discards)", group: "Help", keywords: "nudge arrow keys spacing size tokens keyboard", run },
    { id: "move-element", title: "Move the selection up / down among its siblings (⌘/Ctrl+Alt+↑/↓, or drag it in Design)", group: "Help", keywords: "move reorder drag drop order siblings keyboard", run },
    { id: "cheatsheet", title: "Keyboard shortcuts", group: "Help", keywords: "help keys cheat sheet", shortcut: "cheatsheet", run },
  ];
}
