/**
 * Kit IconButton (#294): an icon-only kit Button with its label, tooltip and shortcut in one (master doc, Design
 * system › Components › Menus and tooltips: "Every icon-only button has a tooltip with its shortcut"; Polish › Feel
 * and speed: "Shortcuts are taught. Tooltips show the key"). `label` is the button's accessible name and its tooltip;
 * `shortcut` is the key shown in the tooltip and the button's `aria-keyshortcuts`. 30 px square (24 small, 38 large).
 */
import type { ReactNode } from "react";
import { Button, type ButtonProps } from "./Button.js";
import { Tooltip, type TooltipProps } from "./Tooltip.js";

export interface IconButtonProps extends Omit<ButtonProps, "icon" | "children" | "aria-label"> {
  /** What the button does, in a few words: "Add", "Focus screen". Its accessible name and its tooltip. */
  label: string;
  /** The glyph: an inline stroke svg, `aria-hidden`. */
  icon: ReactNode;
  /** The key that does the same thing: "A", "⌘K". Shown in the tooltip. */
  shortcut?: string;
  side?: TooltipProps["side"];
  delay?: number;
}

export function IconButton({ label, icon, shortcut, side, delay, ...rest }: IconButtonProps) {
  return (
    <Tooltip
      content={label}
      {...(shortcut ? { shortcut } : {})}
      {...(side ? { side } : {})}
      {...(delay !== undefined ? { delay } : {})}
    >
      <Button {...rest} icon aria-label={label}>
        {icon}
      </Button>
    </Tooltip>
  );
}
