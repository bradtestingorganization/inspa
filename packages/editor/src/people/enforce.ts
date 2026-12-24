/**
 * Roles, enforced (master doc › E13 People, PP-10): the editor asks the host for every change through `commands`, so a
 * role that can't do something simply doesn't get the command, and the fields and buttons that need it fall back to
 * their read-only state ("Left out, fields are read-only"). The host's daemon enforces the same again (Cloud's relay
 * refuses a reviewer's edit); this is what the person sees.
 */
import type { EditorCommands } from "../stores.js";
import type { OverlayCommands } from "../overlay/commands.js";
import { can, type Role } from "./roles.js";

/** Commands that change the design or the canvas without an agent: direct edits (Editor and Host only). */
const EDITS = [
  "libraryEdits",
  "deletes",
  "writeStyle",
  "setAttr",
  "revertElement",
  "createComponent",
  "detachInstance",
  "editSlot",
  "addVariant",
  "planSwap",
  "swapComponent",
  "editText",
  "setProp",
  "move",
  "resize",
  "rename",
  "setTheme",
  "addSized",
  "spreadStates",
  "spreadSizes",
  "spreadGrid",
  "spreadThemes",
  "deletePinned",
  "designState",
  "pinState",
  "rerecordState",
  "makeReal",
  "remove",
  "blank",
  "duplicateAsDraft",
  "lockFromAgents",
  "newFlow",
  "removeFlow",
  "removeFlowStep",
  "addPages",
  "addFirstPage",
  "addPreviewUrl",
  "startDraft",
  "pointAtRoute",
  "undo",
  "redo",
  "gotoStep",
] as const;
/** Picking an option, a take or an explore draft over its peers (Editor and Host only). */
const PICKS = ["pickTake", "pickExplore", "bringBack"] as const;
/** Create PR. */
const HANDOFFS = ["loadHandoff", "sendHandoff", "connectGithub", "sendToEngineers"] as const;
/** Library and Layers writes through the rail. */
const PANEL_EDITS = ["moveElement", "insertComponent", "addVariant"] as const;
/** Overlay direct edits. */
const OVERLAY_EDITS = ["setStyle", "move", "text", "editText", "structure", "reorder"] as const;

function without<T extends object>(o: T, keys: readonly string[]): T {
  const copy = { ...o } as Record<string, unknown>;
  for (const k of keys) delete copy[k];
  return copy as T;
}

/** The commands a role gets: everything for the host and editors, less for the rest. */
export function restrictCommands(role: Role, commands: EditorCommands): EditorCommands {
  const drop: string[] = [];
  if (!can(role, "edit")) drop.push(...EDITS);
  if (!can(role, "pick")) drop.push(...PICKS);
  if (!can(role, "handoff")) drop.push(...HANDOFFS);
  if (!can(role, "prompt")) drop.push("prompt");
  const next = drop.length ? without(commands, drop) : commands;
  if (!can(role, "edit") && next.panels) return { ...next, panels: without(next.panels, PANEL_EDITS) };
  return next;
}

export function restrictOverlay(role: Role, overlay: OverlayCommands | undefined): OverlayCommands | undefined {
  return overlay && !can(role, "edit") ? without(overlay, OVERLAY_EDITS) : overlay;
}
