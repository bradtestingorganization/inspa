/**
 * Kit Menu and ContextMenu (#899): Base UI's accessible menus (roving focus, typeahead, Escape,
 * focus return) with the kit look from kit.css. Pass the items as data; the trigger is your own
 * button element, so it keeps its classes and label.
 */
import { ContextMenu as BaseContextMenu } from "@base-ui/react/context-menu";
import { Menu as BaseMenu } from "@base-ui/react/menu";
import { useCallback, useRef, useState, type ReactElement, type ReactNode } from "react";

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

/**
 * One click from an open Menu to the next, with no animation (docs/polish.md "Menus, popovers": opening a second menu
 * while one is open does not animate, and nothing blocks the next click). Each mounted Menu registers its trigger here.
 * When one closes on an outside press over another registered trigger, both popups skip their transition
 * ([data-kit-instant], motion.css), and the press reaches that trigger one of two ways:
 * - the open Menu's modal backdrop is on top and takes the press (switching used to cost two clicks): the closing Menu
 *   hands off and opens the other one itself;
 * - the trigger is stacked above the backdrop (the element bar) and gets the press: it opens its own Menu on the same
 *   mousedown, so the closing Menu only marks that open instant. Handing off here too would open it and then let the
 *   trigger's own press toggle it shut again.
 * Base UI's own [data-instant] already covers the grouped cases (menubar, keyboard opens, tooltip groups).
 */
const triggers = new Map<Element, () => void>();
/** The trigger just handed to, until the press that did it ends: its own outside-press (the same press's mousedown) must not close it. */
let handedTo: Element | null = null;
const endPress = () => {
  handedTo = null;
};
const untilPressEnds = () => {
  window.addEventListener("pointerup", endPress, { once: true, capture: true });
  window.addEventListener("pointercancel", endPress, { once: true, capture: true });
};
/**
 * The trigger the press reached directly: its Menu's next open is instant. Base UI opens a trigger's Menu a frame after
 * the mousedown, which can be after the pointerup, so this lasts until that open uses it, the next press starts, or a
 * second passes (a press that never opened anything).
 */
let pressedInto: Element | null = null;
let pressedIntoExpiry: ReturnType<typeof setTimeout> | undefined;
const forgetPressedInto = () => {
  pressedInto = null;
  clearTimeout(pressedIntoExpiry);
};
function markPressedInto(el: Element) {
  forgetPressedInto();
  pressedInto = el;
  window.addEventListener("pointerdown", forgetPressedInto, { once: true, capture: true }); // window capture runs before Base UI's document listeners
  pressedIntoExpiry = setTimeout(forgetPressedInto, 1000);
}

/** The enabled registered trigger (other than `own`) under the press, if any. */
function triggerUnder(event: Event | undefined, own: Element | null): Element | undefined {
  if (!(event instanceof MouseEvent) || typeof document.elementsFromPoint !== "function") return undefined; // PointerEvent is a MouseEvent; jsdom has no hit testing
  for (const hit of document.elementsFromPoint(event.clientX, event.clientY)) {
    for (const el of triggers.keys()) {
      if (el !== own && el.contains(hit) && !el.matches(":disabled, [aria-disabled='true'], [data-disabled]")) return el;
    }
  }
  return undefined;
}

export function Menu({ trigger, items, side = "bottom", align = "start", ...rest }: MenuProps) {
  const [open, setOpen] = useState(false);
  const [instant, setInstant] = useState(false);
  const own = useRef<Element | null>(null);
  const isOpen = useRef(false);
  const registerTrigger = useCallback((el: Element | null) => {
    own.current = el;
    if (!el) return;
    triggers.set(el, () => {
      isOpen.current = true;
      setInstant(true);
      setOpen(true);
    });
    return () => {
      triggers.delete(el);
    };
  }, []);
  const onOpenChange = (next: boolean, details: BaseMenu.Root.ChangeEventDetails) => {
    if (!next && details.reason === "outside-press" && handedTo !== null && handedTo === own.current) {
      details.cancel();
      return;
    }
    if (next === isOpen.current) return; // the same press seen twice (pointerdown, then mousedown)
    const to = !next && details.reason === "outside-press" ? triggerUnder(details.event, own.current) : undefined;
    const target = details.event?.target;
    const direct = to !== undefined && target instanceof Node && to.contains(target);
    const pressed = next && pressedInto !== null && pressedInto === own.current;
    if (pressed) forgetPressedInto();
    isOpen.current = next;
    setInstant(next ? pressed : to !== undefined);
    setOpen(next);
    if (!to) return;
    if (direct) {
      markPressedInto(to);
    } else {
      handedTo = to;
      untilPressEnds();
      triggers.get(to)?.();
    }
  };
  return (
    <BaseMenu.Root open={open} onOpenChange={onOpenChange}>
      <BaseMenu.Trigger ref={registerTrigger} render={trigger} />
      <BaseMenu.Portal>
        <BaseMenu.Positioner className="ip-kit-positioner" side={side} align={align} sideOffset={4}>
          <BaseMenu.Popup className="ip-kit-popup ip-kit-menu" aria-label={rest["aria-label"]} data-kit-instant={instant ? "" : undefined}>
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
