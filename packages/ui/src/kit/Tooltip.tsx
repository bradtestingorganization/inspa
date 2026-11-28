/**
 * Kit Tooltip (#899): a short label on hover or keyboard focus, with the trigger described by it.
 * Wrap the app (or a toolbar) in <TooltipProvider> so neighbouring tooltips open without delay.
 */
import { Tooltip as BaseTooltip } from "@base-ui/react/tooltip";
import type { ReactElement, ReactNode } from "react";

export function TooltipProvider({ children, delay = 500 }: { children: ReactNode; delay?: number }) {
  return <BaseTooltip.Provider delay={delay}>{children}</BaseTooltip.Provider>;
}

export interface TooltipProps {
  /** The element the tooltip describes (rendered as-is). */
  children: ReactElement;
  content: ReactNode;
  side?: "top" | "bottom" | "left" | "right";
  delay?: number;
}

export function Tooltip({ children, content, side = "top", delay }: TooltipProps) {
  return (
    <BaseTooltip.Root>
      <BaseTooltip.Trigger render={children} {...(delay !== undefined ? { delay } : {})} />
      <BaseTooltip.Portal>
        <BaseTooltip.Positioner className="ip-kit-positioner ip-kit-tooltip-positioner" side={side} sideOffset={6}>
          <BaseTooltip.Popup className="ip-kit-tooltip">{content}</BaseTooltip.Popup>
        </BaseTooltip.Positioner>
      </BaseTooltip.Portal>
    </BaseTooltip.Root>
  );
}
