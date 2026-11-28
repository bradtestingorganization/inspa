/**
 * Kit Chip (#221): the master doc's `i-chip` (Design system › Components › Chips, badges, people). A name from the
 * user's code in Mono 11/500, 24 px tall, 3 px radius. `component` (the default) is the selection's soft blue with a
 * 1 px blue line ("<StatusPill> StatusPill.tsx:7"); `token` is a token name on the plain fill with no line
 * ("color.danger-soft"). It names something; it is not a control, so it never reacts to hover.
 */
import type { ComponentPropsWithoutRef, ReactNode } from "react";

export type ChipVariant = "component" | "token";

export interface ChipProps extends Omit<ComponentPropsWithoutRef<"span">, "className" | "children"> {
  variant?: ChipVariant;
  className?: string;
  /** The name as the code writes it: `<InvoiceTable>`, `StatusPill.tsx:7`, `color.danger-soft`. */
  children: ReactNode;
}

export function Chip({ variant = "component", className, ...rest }: ChipProps) {
  return <span {...rest} className={["ip-kit-chip", `ip-kit-chip--${variant}`, className].filter(Boolean).join(" ")} />;
}
