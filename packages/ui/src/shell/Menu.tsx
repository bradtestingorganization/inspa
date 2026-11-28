/**
 * Menu (Ink, ui-revamp §10.1–§10.2): a quiet trigger that opens one floating surface of controls.
 *
 * The children are ordinary controls (toggles, buttons) and stay mounted while the menu is closed, hidden by
 * CSS, so their state, test ids and keyboard shortcuts do not depend on the menu being open.
 * It closes on Escape (focus returns to the trigger), on a press outside it, and when the window loses focus
 * (a click in the app's frame). With `closeOnSelect` it also closes when one of its buttons is pressed.
 */
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Icon } from "../Icon.js";

export interface MenuProps {
  /** What the menu is for; read before the value by screen readers and used as the group's name. */
  label: string;
  /** The trigger's visible content: the current value. */
  value: ReactNode;
  children: ReactNode;
  testId?: string;
  /** Which edge of the trigger the surface lines up with. */
  align?: "start" | "end";
  /** Close when a button inside is pressed (single-choice menus). */
  closeOnSelect?: boolean;
  disabled?: boolean;
  /** Extra class on the trigger (e.g. a chip look). */
  triggerClass?: string;
  /** Hide the chevron (icon-only triggers). */
  plain?: boolean;
  title?: string;
  /** `data-state` on the trigger, for chips that carry a status colour. */
  state?: string;
  /** Told when the menu opens or closes (#1376: the design check draws on the page only while it is open). */
  onOpenChange?: (open: boolean) => void;
}

export function Menu({ label, value, children, testId, align = "start", closeOnSelect, disabled, triggerClass, plain, title, state, onOpenChange }: MenuProps) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLSpanElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const id = useId();
  const changed = useRef(onOpenChange);
  changed.current = onOpenChange;
  const wasOpen = useRef(open);
  useEffect(() => {
    if (wasOpen.current !== open) changed.current?.(open);
    wasOpen.current = open;
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const down = (e: Event) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      setOpen(false);
      trigger.current?.focus();
    };
    const blur = () => setOpen(false);
    document.addEventListener("pointerdown", down, true);
    document.addEventListener("keydown", key, true);
    window.addEventListener("blur", blur);
    return () => {
      document.removeEventListener("pointerdown", down, true);
      document.removeEventListener("keydown", key, true);
      window.removeEventListener("blur", blur);
    };
  }, [open]);
  return (
    <span className="ip-menu" ref={root} data-open={open || undefined}>
      <button
        ref={trigger}
        type="button"
        className={triggerClass ? `ip-menu-trigger ${triggerClass}` : "ip-menu-trigger"}
        aria-haspopup="true"
        aria-expanded={open}
        aria-controls={id}
        disabled={disabled}
        title={title}
        {...(state ? { "data-state": state } : {})}
        {...(testId ? { "data-testid": testId } : {})}
        onClick={() => setOpen((o) => !o)}
      >
        <span className="ip-sr-only">{label} </span>
        {value}
        {!plain && <Icon name="chevron-down" />}
      </button>
      <div
        id={id}
        className="ip-menu-pop"
        data-align={align}
        role="group"
        aria-label={`${label} menu`}
        onClick={(e) => {
          // `data-menu-close` on one control closes a menu that otherwise stays open (#1376: Audit and
          // Stress open a panel where the check popover is).
          const t = e.target as HTMLElement;
          // A button that opens a menu of its own (a dropdown inside this one) is not a choice: it keeps this one open.
          const pressed = t.closest("button");
          if ((closeOnSelect && pressed && !pressed.hasAttribute("aria-haspopup")) || t.closest("[data-menu-close]")) setOpen(false);
        }}
      >
        {children}
      </div>
    </span>
  );
}

/**
 * Draw `children` inside the element with id `slot` when it exists (e.g. the top bar's view menu slot), else in
 * place. Lets a control keep its state and wiring where it is owned and still sit at the level it acts on.
 */
export function InSlot({ slot, children }: { slot: string; children: ReactNode }) {
  const [el, setEl] = useState<HTMLElement | null>(() => (typeof document === "undefined" ? null : document.getElementById(slot)));
  useEffect(() => {
    setEl(document.getElementById(slot));
  });
  return el ? createPortal(children, el) : <>{children}</>;
}
