/**
 * Kit ScrollArea (#899): native scrolling with a thin themed overlay scrollbar.
 */
import { ScrollArea as BaseScrollArea } from "@base-ui/react/scroll-area";
import type { CSSProperties, ReactNode } from "react";

export interface ScrollAreaProps {
  children: ReactNode;
  className?: string;
  style?: CSSProperties;
  /** Accessible name; set it when the viewport should be a focusable, named region. */
  "aria-label"?: string;
}

export function ScrollArea({ children, className, style, ...rest }: ScrollAreaProps) {
  return (
    <BaseScrollArea.Root className={`ip-kit-scroll${className ? ` ${className}` : ""}`} {...(style ? { style } : {})}>
      <BaseScrollArea.Viewport className="ip-kit-scroll-viewport" {...(rest["aria-label"] ? { "aria-label": rest["aria-label"], role: "region" } : {})}>
        {children}
      </BaseScrollArea.Viewport>
      <BaseScrollArea.Scrollbar className="ip-kit-scrollbar" orientation="vertical">
        <BaseScrollArea.Thumb className="ip-kit-scroll-thumb" />
      </BaseScrollArea.Scrollbar>
      <BaseScrollArea.Scrollbar className="ip-kit-scrollbar" orientation="horizontal">
        <BaseScrollArea.Thumb className="ip-kit-scroll-thumb" />
      </BaseScrollArea.Scrollbar>
    </BaseScrollArea.Root>
  );
}
