/**
 * The element bar (E06 Overlay; classic ElementBar.tsx, the direct-edit actions): a small bar over the canvas for the
 * selected element: Edit text, Move up, Move down, Duplicate, Delete, Lock. Each is the same action as its key and
 * shows only when the host can do it. It never shows in Interact mode or with nothing selected.
 */
import { useOverlay, type OverlayStore } from "./selection.js";
import type { OverlayCommands } from "./commands.js";
import type { DirectEdit } from "./useDirectEdit.js";

export function ElementBar({
  store,
  commands,
  edit,
  locked,
  onLock,
}: {
  store: OverlayStore;
  commands: OverlayCommands;
  edit: DirectEdit;
  locked: boolean;
  onLock: () => void;
}) {
  const sel = useOverlay((s) => s.selection);
  const interact = useOverlay((s) => s.interact);
  const first = sel[0];
  if (!first || interact) return null;
  const btn = (label: string, keys: string, run: (() => void) | undefined) =>
    run && (
      <button
        type="button"
        className="ip-kit-btn ip-kit-btn--ghost ip-kit-btn--sm ed-pop"
        title={`${label} ${keys}`.trim()}
        onClick={run}
        data-testid={`editor-elbar-${label.toLowerCase().replace(/ /g, "-")}`}
      >
        {label}
      </button>
    );
  void store;
  return (
    <div className="ed-pop ed-element-bar" role="toolbar" aria-label={`${first.name} actions`} data-testid="editor-element-bar">
      {commands.editText && edit.isText(first) && btn("Edit text", "↵", () => edit.editText(first.frameId, first.src, first.usage))}
      {btn("Move up", "⌘↑", commands.reorder && (() => edit.reorder(true)))}
      {btn("Move down", "⌘↓", commands.reorder && (() => edit.reorder(false)))}
      {btn("Duplicate", "⌘D", commands.structure && (() => edit.structure("duplicate")))}
      {btn("Delete", "⌫", commands.structure && (() => edit.structure("delete")))}
      {btn(locked ? "Unlock" : "Lock", "L", commands.setLock && onLock)}
    </div>
  );
}
