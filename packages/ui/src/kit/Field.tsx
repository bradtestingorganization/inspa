/**
 * Kit Field (#22): a labelled text input from Base UI's Field (label, description and error wired to the input
 * with for/aria-describedby), with the design-system look from kit.css (master doc, Design system › Components ›
 * Fields): a 30 px fill, 3 px radius, no outline until focus, then the two-tone ring in --sel.
 */
import { Field as BaseField } from "@base-ui/react/field";
import type { ComponentPropsWithoutRef, ReactNode } from "react";

export interface FieldProps extends Omit<ComponentPropsWithoutRef<"input">, "className" | "size"> {
  /** The visible label. */
  label: ReactNode;
  /** A hint under the input, read with it. */
  description?: ReactNode;
  /** When set, the field is invalid and this message is shown and read with the input. */
  error?: ReactNode;
  /** `sm` for dense inspector rows (24 px). */
  size?: "sm" | "md";
  className?: string;
}

export function Field({ label, description, error, size = "md", className, disabled, ...rest }: FieldProps) {
  const invalid = error !== undefined && error !== null && error !== false;
  return (
    <BaseField.Root className={`ip-kit-field${className ? ` ${className}` : ""}`} invalid={invalid} disabled={disabled}>
      <BaseField.Label className="ip-kit-field-label">{label}</BaseField.Label>
      <BaseField.Control {...rest} className={`ip-kit-input${size === "sm" ? " ip-kit-input--sm" : ""}`} />
      {description && <BaseField.Description className="ip-kit-field-desc">{description}</BaseField.Description>}
      {invalid && (
        <BaseField.Error className="ip-kit-field-error" match>
          {error}
        </BaseField.Error>
      )}
    </BaseField.Root>
  );
}
