/**
 * <Icon> (#1154, for #900): the only way the UI draws a Lucide icon.
 *
 *   <Icon name="select" />            16px, the default
 *   <Icon name="zoom-in" size={20} /> 20px, the only other size
 *
 * Stroke 1.5, `currentColor` (so it takes the button's text token, e.g. --ip-text or --ip-muted) and
 * `aria-hidden`: the icon is decoration and the button around it carries the name (its aria-label and
 * tooltip, #900). `name` is an action id from icons.ts, not a Lucide name.
 */
import { memo } from "react";
import { ICONS, type IconName } from "./icons";

export type IconSize = 16 | 20;

export const ICON_STROKE = 1.5;

export interface IconProps {
  name: IconName;
  size?: IconSize;
  className?: string;
}

/** Memoised (perf): its props are three primitives, and a selection or a keystroke re-rendered hundreds of them. */
export const Icon = memo(function Icon({ name, size = 16, className }: IconProps) {
  const { icon: Glyph } = ICONS[name];
  return (
    <Glyph
      size={size}
      strokeWidth={ICON_STROKE}
      absoluteStrokeWidth={false}
      color="currentColor"
      aria-hidden="true"
      focusable="false"
      className={className ? `ip-icon ${className}` : "ip-icon"}
      data-icon={name}
    />
  );
});
