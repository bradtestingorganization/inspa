/**
 * Kit Popover (#899): a non-modal floating panel anchored to its trigger. Base UI handles
 * Escape, outside-click dismissal, focus moving in on open and back to the trigger on close.
 */
import { Popover as BasePopover } from "@base-ui/react/popover";
import type { ReactElement, ReactNode, RefObject } from "react";

export interface PopoverProps {
  /** The button that toggles the popover (rendered as-is, with aria-expanded / aria-haspopup added). */
  trigger: ReactElement;
  children: ReactNode;
  /** Controlled open state; omit both to let the popover manage itself. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Heading shown at the top and used as the popup's accessible name. */
  title?: ReactNode;
  /** Accessible name when there is no visible title. */
  "aria-label"?: string;
  className?: string;
  side?: "top" | "bottom" | "left" | "right";
  align?: "start" | "center" | "end";
  /** Element to focus when it opens (default: the first tabbable one). */
  initialFocus?: RefObject<HTMLElement | null>;
}

export function Popover({ trigger, children, open, onOpenChange, title, className, side = "bottom", align = "start", initialFocus, ...rest }: PopoverProps) {
  return (
    <BasePopover.Root {...(open !== undefined ? { open } : {})} onOpenChange={(o) => onOpenChange?.(o)}>
      <BasePopover.Trigger render={trigger} />
      <BasePopover.Portal>
        <BasePopover.Positioner className="ip-kit-positioner" side={side} align={align} sideOffset={6}>
          <BasePopover.Popup
            className={`ip-kit-popup ip-kit-popover${className ? ` ${className}` : ""}`}
            aria-label={rest["aria-label"]}
            {...(initialFocus ? { initialFocus } : {})}
          >
            {title && <BasePopover.Title className="ip-kit-popover-title">{title}</BasePopover.Title>}
            {children}
          </BasePopover.Popup>
        </BasePopover.Positioner>
      </BasePopover.Portal>
    </BasePopover.Root>
  );
}
