/**
 * Kit Checkbox (#131): Base UI's Checkbox with the design-system look from kit.css (master doc, Design system ›
 * Components › Fields and toggles, `i-check`): a 3 px-radius box on --fill-on, ink when checked with an --on-ink
 * check mark, a dash when indeterminate. The label sits beside it in Interface 13/18 and is part of the hit target.
 * Hover changes colour in the same frame and nothing on the control animates; focus is the two-tone ring.
 */
import { Checkbox as BaseCheckbox } from "@base-ui/react/checkbox";
import type { ReactNode } from "react";

export interface CheckboxProps {
  /** Controlled state. Leave it out (and use `defaultChecked`) for an uncontrolled checkbox. */
  checked?: boolean;
  defaultChecked?: boolean;
  onCheckedChange?: (checked: boolean) => void;
  /** Mixed: neither checked nor unchecked (read as aria-checked="mixed"). A click reports `true`. */
  indeterminate?: boolean;
  /** The visible label beside the checkbox. Without one, give the checkbox an `aria-label`. */
  label?: ReactNode;
  "aria-label"?: string;
  disabled?: boolean;
  /** Submitted with a form when checked. */
  name?: string;
  id?: string;
  className?: string;
}

export function Checkbox({ label, className, onCheckedChange, indeterminate, ...rest }: CheckboxProps) {
  const control = (
    <BaseCheckbox.Root
      {...rest}
      indeterminate={indeterminate ?? false}
      className={`ip-kit-check${className && label === undefined ? ` ${className}` : ""}`}
      onCheckedChange={(next) => onCheckedChange?.(next)}
    >
      <BaseCheckbox.Indicator className="ip-kit-check-mark">
        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          {indeterminate ? <path d="M4.5 8h7" /> : <path d="M4 8.5l2.5 2.5L12 5.5" />}
        </svg>
      </BaseCheckbox.Indicator>
    </BaseCheckbox.Root>
  );
  if (label === undefined) return control;
  return (
    <label className={`ip-kit-toggle-row${className ? ` ${className}` : ""}`} {...(rest.disabled ? { "data-disabled": "" } : {})}>
      {control}
      <span className="ip-kit-toggle-label">{label}</span>
    </label>
  );
}
