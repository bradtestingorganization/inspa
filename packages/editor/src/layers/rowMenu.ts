/**
 * A Layers row's own short menu (master doc › E12 SF-3: "rail rows have their own short menus with the same verbs as
 * their buttons"). Each item is a verb the row already has, under the same name and key: Enter selects, ⇧ Click adds,
 * the "like this" chip's "Select them all", the eye's Hide and Show, and ⌥⇧↑ / ⌥⇧↓ to move. An item without a
 * handler is left out by the menu, never shown disabled.
 */
import type { MenuItem } from "../surfaces/menu.js";

export function layerRowItems(h: {
  select?: (() => void) | undefined;
  addToSelection?: (() => void) | undefined;
  selectLikeThis?: (() => void) | undefined;
  toggleHidden?: (() => void) | undefined;
  hidden: boolean;
  moveUp?: (() => void) | undefined;
  moveDown?: (() => void) | undefined;
}): MenuItem[] {
  return [
    { id: "select", label: "Select", keys: "↵", run: h.select },
    { id: "add", label: "Add to selection", keys: "⇧ Click", run: h.addToSelection },
    { id: "like", label: "Select them all", run: h.selectLikeThis },
    { id: "hide", label: h.hidden ? "Show" : "Hide", group: true, run: h.toggleHidden },
    { id: "up", label: "Move up", keys: "⌥⇧↑", group: true, run: h.moveUp },
    { id: "down", label: "Move down", keys: "⌥⇧↓", run: h.moveDown },
  ];
}
