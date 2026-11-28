/**
 * The dock's focus chip (Ink Dock): in focus the dock starts with an ink button naming the focused screen, with the
 * Esc key that leaves focus. A click on it leaves focus too. It is the only tool in the dock with a text label.
 */
import { Icon } from "../Icon.js";
import "../dock-focus.css";

export function DockFocusChip({ name, onExit }: { name: string; onExit: () => void }) {
  return (
    <button type="button" className="ip-dock-focus" data-testid="dock-focus" title={`${name}: back to the whole canvas (Esc)`} onClick={onExit}>
      <Icon name="screen" />
      <span className="ip-dock-focus-name">{name}</span>
      <span className="ip-sr-only">, leave focus</span>
      <kbd className="ip-dock-focus-key" aria-hidden="true">
        Esc
      </kbd>
    </button>
  );
}
