"use client";

import { forwardRef, type InputHTMLAttributes } from "react";

type TextFieldProps = InputHTMLAttributes<HTMLInputElement> & { label: string };

export const TextField = forwardRef<HTMLInputElement, TextFieldProps>(function TextField({ label, ...rest }, ref) {
  return (
    <label className="field">
      <span className="field-label">{label}</span>
      <input ref={ref} className="field-input" type="text" {...rest} />
    </label>
  );
});
