/**
 * Kit Tooltip (#899): a short label on hover or keyboard focus. Wrap the app (or a toolbar) in <TooltipProvider> so
 * neighbouring tooltips open without delay. Base UI gives the trigger no aria-describedby, so the tooltip text is not
 * its accessible name or description: an icon-only trigger needs its own label (IconButton does both).
 * With `shortcut` (#294) the label is followed by the key as a kit Kbd on the ink chip (master doc, Design system ›
 * Components › Menus and tooltips: "Focus screen F"), and the trigger gets `aria-keyshortcuts`.
 */
import { Tooltip as BaseTooltip } from "@base-ui/react/tooltip";
import type { ReactElement, ReactNode } from "react";
import { Kbd } from "./Kbd.js";

export function TooltipProvider({ children, delay = 500 }: { children: ReactNode; delay?: number }) {
  return <BaseTooltip.Provider delay={delay}>{children}</BaseTooltip.Provider>;
}

export interface TooltipProps {
  /** The element the tooltip describes (rendered as-is). */
  children: ReactElement;
  content: ReactNode;
  /** The key that does the same thing, as the app shows it: "F", "⌘K", "⇧↵". Shown after the label. */
  shortcut?: string;
  side?: "top" | "bottom" | "left" | "right";
  delay?: number;
}

const MODIFIERS: Record<string, string> = { "⌘": "Meta", "⇧": "Shift", "⌥": "Alt", "⌃": "Control" };
const KEYS: Record<string, string> = {
  "↵": "Enter", "⏎": "Enter", "⌫": "Backspace", "⌦": "Delete", "⎋": "Escape", "⇥": "Tab", Esc: "Escape",
  "↑": "ArrowUp", "↓": "ArrowDown", "←": "ArrowLeft", "→": "ArrowRight",
  // WAI-ARIA: the plus key is spelled "Plus" ("+" separates keys); the minus sign shows as U+2212 but is "-".
  "+": "Plus", "−": "-",
};

/**
 * The `aria-keyshortcuts` value for a shortcut as the app shows it: "⌘K" is "Meta+K", "⇧↵" is "Shift+Enter", "+" is
 * "Plus". A shortcut already in ARIA spelling ("Control+Shift+K") passes through.
 */
function ariaKeyshortcuts(shortcut: string): string {
  const s = shortcut.trim();
  if (/^[A-Za-z]+\+./.test(s)) return s;
  const mods: string[] = [];
  let i = 0;
  while (i < s.length && MODIFIERS[s[i]!]) mods.push(MODIFIERS[s[i++]!]!);
  const key = s.slice(i);
  return [...mods, KEYS[key] ?? key].filter(Boolean).join("+");
}

export function Tooltip({ children, content, shortcut, side = "top", delay }: TooltipProps) {
  return (
    <BaseTooltip.Root>
      <BaseTooltip.Trigger
        render={children}
        {...(delay !== undefined ? { delay } : {})}
        {...(shortcut ? { "aria-keyshortcuts": ariaKeyshortcuts(shortcut) } : {})}
      />
      <BaseTooltip.Portal>
        <BaseTooltip.Positioner className="ip-kit-positioner ip-kit-tooltip-positioner" side={side} sideOffset={6}>
          <BaseTooltip.Popup className="ip-kit-tooltip">
            {content}
            {shortcut ? <Kbd>{shortcut}</Kbd> : null}
          </BaseTooltip.Popup>
        </BaseTooltip.Positioner>
      </BaseTooltip.Portal>
    </BaseTooltip.Root>
  );
}
