"use client";

import type { ButtonHTMLAttributes } from "react";

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & { tone?: "primary" | "quiet" };

/** The shared button: everything it is not told about goes straight to the <button>. */
export function Button({ tone = "quiet", children, ...rest }: ButtonProps) {
  return (
    <button type="button" className={`button button-${tone}`} {...rest}>
      {children}
    </button>
  );
}
