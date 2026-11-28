/** Session commands: the Note tool and hand-off. */
import type { Command } from "../commands.js";

export interface NoteCommandsCtx {
  /** The server stores notes; without it there is no Note command at all. */
  notesEnabled: boolean;
  noteToolActive: boolean;
  /** The Note tool can be used now (an app route is open). */
  noteToolAvailable: boolean;
  toggleNoteTool: () => void;
}

export function noteCommands(ctx: NoteCommandsCtx): Command[] {
  if (!ctx.notesEnabled) return [];
  return [
    { id: "note", title: ctx.noteToolActive ? "Stop the Note tool" : "Add a note to an element", group: "Session", keywords: "note comment pin annotate designer", shortcut: "note", disabled: !ctx.noteToolAvailable, run: ctx.toggleNoteTool },
  ];
}

export interface HandoffCommandsCtx {
  canHandOff: boolean;
  handOff: () => void;
}

export function handoffCommands(ctx: HandoffCommandsCtx): Command[] {
  return [{ id: "handoff", title: "Hand off", group: "Session", keywords: "pull request pr branch ship", disabled: !ctx.canHandOff, run: ctx.handOff }];
}
