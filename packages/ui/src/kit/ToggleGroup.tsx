/**
 * Kit ToggleGroup (#899): the segmented control (one choice of a few) with arrow-key movement
 * between options. Looks like `.ip-seg` so it sits next to the existing segmented controls.
 */
import { Toggle } from "@base-ui/react/toggle";
import { ToggleGroup as BaseToggleGroup } from "@base-ui/react/toggle-group";
import type { ReactNode } from "react";

export interface ToggleOption<V extends string> {
  value: V;
  label: ReactNode;
  /** Accessible name when the label is an icon. */
  "aria-label"?: string;
  disabled?: boolean;
}

export interface ToggleGroupProps<V extends string> {
  value: V;
  onValueChange: (value: V) => void;
  options: ReadonlyArray<ToggleOption<V>>;
  "aria-label": string;
  className?: string;
}

/** Single choice: pressing the pressed option keeps it (a segmented control never goes empty). */
export function ToggleGroup<V extends string>({ value, onValueChange, options, className, ...rest }: ToggleGroupProps<V>) {
  return (
    <BaseToggleGroup
      className={`ip-kit-seg${className ? ` ${className}` : ""}`}
      aria-label={rest["aria-label"]}
      value={[value]}
      onValueChange={(next) => {
        const v = next[0];
        if (v !== undefined) onValueChange(v as V);
      }}
    >
      {options.map((o) => (
        <Toggle key={o.value} value={o.value} className="ip-kit-seg-item" aria-label={o["aria-label"]} {...(o.disabled ? { disabled: true } : {})}>
          {o.label}
        </Toggle>
      ))}
    </BaseToggleGroup>
  );
}
