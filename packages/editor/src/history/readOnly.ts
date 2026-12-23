/**
 * Read-only while viewing a History step (master doc › E12 SF-10: "Click: the canvas shows the app as it was then,
 * read-only, with a 'Viewing 13:30 · Back to now' banner"; SF-6). The frames already have a read-only cover
 * (ViewingCover.tsx). This is the rest of the editor: while viewing, the commands that write the code are left out, so
 * the inspector's fields, the element bar and the direct-edit keys (Delete, ⌘D, ⌘↑/↓, ↵ on text) are read-only by the
 * same rule they already follow when a host doesn't offer a command ("Left out, fields are read-only"). The composer
 * keeps its text but doesn't send (Composer.tsx). History's own actions (Revert this change, Follow up, Run it now) stay:
 * each is a new step on now (SF-10), never an edit of the step being viewed.
 */

/** The editor commands that write the code from the inspector or the canvas (no agent). */
export const EDITOR_WRITES = [
  "writeStyle",
  "setProp",
  "setAttr",
  "revertElement",
  "createComponent",
  "detachInstance",
  "editSlot",
  "addVariant",
  "swapComponent",
  "editText",
  "libraryEdits",
  "deletes",
] as const;

/** The overlay commands that write the code: styles, moves, text, structure and order. */
export const OVERLAY_WRITES = ["setStyle", "move", "text", "editText", "structure", "reorder"] as const;

/** `commands` without `keys` while `viewing`; the same object otherwise, so nothing re-renders when nothing changed. */
export function readOnlyWhile<T extends object>(viewing: boolean, commands: T, keys: readonly string[]): T {
  if (!viewing) return commands;
  const out = { ...commands } as Record<string, unknown>;
  for (const k of keys) delete out[k];
  return out as T;
}

export const VIEWING_PAST_REASON = "Viewing the past";

export type ViewingAction = "select" | "send" | "directEdit" | "frameMenu" | "restore";

/** T-HI-03: while viewing the past, canvas selection, composer send, direct edits and frame menus are refused; Restore stays allowed. */
export function canMutateWhileViewing(viewing: boolean, action: ViewingAction): { ok: true } | { ok: false; reason: typeof VIEWING_PAST_REASON } {
  if (!viewing || action === "restore") return { ok: true };
  return { ok: false, reason: VIEWING_PAST_REASON };
}

/** The inspector's one line while viewing. */
export function viewingNote(at: string): string {
  return `Viewing ${at} · read-only. Back to now to edit`;
}

/** The composer's placeholder while viewing: the text stays, sending waits for Back to now. */
export function viewingPlaceholder(at: string): string {
  return `Viewing ${at} · Back to now to ask the agent`;
}
