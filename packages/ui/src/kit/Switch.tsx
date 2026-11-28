/**
 * Kit Switch (#131): Base UI's Switch with the design-system look from kit.css (master doc, Design system ›
 * Components › Fields and toggles, `i-toggle`): a 28 x 16 track on --fill-on, ink when on (primary is ink, never
 * blue), a paper thumb. The label sits beside it in Interface 13/18 and is part of the hit target. Hover changes
 * colour in the same frame and nothing on the control animates; focus is the two-tone ring.
 */
import { Switch as BaseSwitch } from "@base-ui/react/switch";
import type { ReactNode } from "react";

export interface SwitchProps {
  /** Controlled state. Leave it out (and use `defaultChecked`) for an uncontrolled switch. */
  checked?: boolean;
  defaultChecked?: boolean;
  onCheckedChange?: (checked: boolean) => void;
  /** The visible label beside the switch. Without one, give the switch an `aria-label`. */
  label?: ReactNode;
  "aria-label"?: string;
  disabled?: boolean;
  /** Submitted with a form when on. */
  name?: string;
  id?: string;
  className?: string;
}

export function Switch({ label, className, onCheckedChange, ...rest }: SwitchProps) {
  const control = (
    <BaseSwitch.Root
      {...rest}
      className={`ip-kit-switch${className && label === undefined ? ` ${className}` : ""}`}
      onCheckedChange={(next) => onCheckedChange?.(next)}
    >
      <BaseSwitch.Thumb className="ip-kit-switch-thumb" />
    </BaseSwitch.Root>
  );
  if (label === undefined) return control;
  return (
    <label className={`ip-kit-toggle-row${className ? ` ${className}` : ""}`} {...(rest.disabled ? { "data-disabled": "" } : {})}>
      {control}
      <span className="ip-kit-toggle-label">{label}</span>
    </label>
  );
}
