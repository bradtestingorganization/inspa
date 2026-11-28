import type { HTMLAttributes } from "react";

// A Server Component that hands its remaining props to the element it renders, as most design-system
// components do: the element then knows where it is written (here) and where it is used (the caller).
export function Callout({ tone = "note", ...rest }: { tone?: "note" | "warn" } & HTMLAttributes<HTMLParagraphElement>) {
  return <p className={`callout callout-${tone}`} {...rest} />;
}
