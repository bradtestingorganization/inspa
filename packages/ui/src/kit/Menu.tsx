/**
 * Kit Menu and ContextMenu (#899): Base UI's accessible menus (roving focus, typeahead, Escape,
 * focus return) with the kit look from kit.css. Pass the items as data; the trigger is your own
 * button element, so it keeps its classes and label.
 */
import { ContextMenu as BaseContextMenu } from "@base-ui/react/context-menu";
import { Menu as BaseMenu } from "@base-ui/react/menu";
import type { ReactElement, ReactNode } from "react";

export type MenuEntry =
  | {
      label: ReactNode;
      onSelect: () => void;
      disabled?: boolean;
      /** Red text for destructive actions (Delete). */
      danger?: boolean;
      /** A keyboard hint shown on the right, e.g. `⌘D`. */
      shortcut?: string;
    }
  | { separator: true };

function Items({ items }: { items: MenuEntry[] }) {
  return (
    <>
      {items.map((it, i) =>
        "separator" in it ? (
          <BaseMenu.Separator key={`sep-${i}`} className="ip-kit-menu-sep" />
        ) : (
          <BaseMenu.Item key={i} className="ip-kit-menu-item" disabled={it.disabled} data-danger={it.danger ? "" : undefined} onClick={it.onSelect}>
            <span className="ip-kit-menu-label">{it.label}</span>
            {it.shortcut && <kbd className="ip-kit-menu-kbd">{it.shortcut}</kbd>}
          </BaseMenu.Item>
        ),
      )}
    </>
  );
}

export interface MenuProps {
  /** The button that opens the menu (rendered as-is, with ARIA added). */
  trigger: ReactElement;
  items: MenuEntry[];
  /** Accessible name of the menu list; defaults to the trigger's. */
  "aria-label"?: string;
  side?: "top" | "bottom" | "left" | "right";
  align?: "start" | "center" | "end";
}

export function Menu({ trigger, items, side = "bottom", align = "start", ...rest }: MenuProps) {
  return (
    <BaseMenu.Root>
      <BaseMenu.Trigger render={trigger} />
      <BaseMenu.Portal>
        <BaseMenu.Positioner className="ip-kit-positioner" side={side} align={align} sideOffset={4}>
          <BaseMenu.Popup className="ip-kit-popup ip-kit-menu" aria-label={rest["aria-label"]}>
            <Items items={items} />
          </BaseMenu.Popup>
        </BaseMenu.Positioner>
      </BaseMenu.Portal>
    </BaseMenu.Root>
  );
}

export interface ContextMenuProps {
  /** The area that opens the menu on right-click / long-press / Shift+F10. */
  children: ReactNode;
  items: MenuEntry[];
  "aria-label"?: string;
  className?: string;
}

export function ContextMenu({ children, items, className, ...rest }: ContextMenuProps) {
  return (
    <BaseContextMenu.Root>
      <BaseContextMenu.Trigger className={className}>{children}</BaseContextMenu.Trigger>
      <BaseContextMenu.Portal>
        <BaseContextMenu.Positioner className="ip-kit-positioner">
          <BaseContextMenu.Popup className="ip-kit-popup ip-kit-menu" aria-label={rest["aria-label"]}>
            <Items items={items} />
          </BaseContextMenu.Popup>
        </BaseContextMenu.Positioner>
      </BaseContextMenu.Portal>
    </BaseContextMenu.Root>
  );
}
