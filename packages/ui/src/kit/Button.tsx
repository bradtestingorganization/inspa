/**
 * Kit Button (#22): Base UI's button with the design-system look from kit.css (master doc, Design system ›
 * Components › Buttons). A fill, no outline; primary is ink, never blue; 30 px (24 small, 38 large), 3 px radius.
 * Hover and press change colour in the same frame: nothing on a control animates.
 */
import { Button as BaseButton } from "@base-ui/react/button";
import type { ComponentPropsWithoutRef, ReactNode } from "react";

export type ButtonVariant = "secondary" | "primary" | "ghost" | "danger";
export type ButtonSize = "sm" | "md" | "lg";

export interface ButtonProps extends Omit<ComponentPropsWithoutRef<"button">, "className"> {
  /** `secondary` (the default fill), `primary` (one per region, ink), `ghost` (Cancel, quiet actions), `danger`. */
  variant?: ButtonVariant;
  size?: ButtonSize;
  /** A square icon-only button. Give it an `aria-label` (and a Tooltip with its shortcut). */
  icon?: boolean;
  /** Keep a disabled button in the tab order (it still never acts). */
  focusableWhenDisabled?: boolean;
  className?: string;
  children?: ReactNode;
}

export function Button({ variant = "secondary", size = "md", icon = false, className, type = "button", ...rest }: ButtonProps) {
  const cls = ["ip-kit-btn", `ip-kit-btn--${variant}`, size !== "md" && `ip-kit-btn--${size}`, icon && "ip-kit-btn--icon", className]
    .filter(Boolean)
    .join(" ");
  // POL-Feel: "icon-only buttons have labels" (#563). An icon button with no accessible name says so in dev.
  if (import.meta.env.DEV && icon && !rest["aria-label"] && !rest["aria-labelledby"])
    console.warn("kit Button: an icon-only button needs an aria-label (or use IconButton, which adds the label and its tooltip).");
  return <BaseButton {...rest} type={type} className={cls} />;
}
