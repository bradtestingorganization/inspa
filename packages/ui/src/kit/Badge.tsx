/**
 * Kit Badge (#132): a status word on its soft fill (master doc, Design system › Components › Chips, badges, people).
 * Status is always a word plus a colour, never a colour alone, so a badge with no text throws.
 * ok ("Merged", with the live dot), sel ("In review"), warn ("Off-system"), danger ("Failed"), note ("3 comments"),
 * scratch (the hatched badge: not in the repo), neutral (the plain fill). 20 px tall, 3 px radius, 11/600.
 */
import { Children, isValidElement, type ComponentPropsWithoutRef, type ReactNode } from "react";

export type BadgeVariant = "neutral" | "ok" | "sel" | "warn" | "danger" | "note" | "scratch";

export interface BadgeProps extends Omit<ComponentPropsWithoutRef<"span">, "className" | "children"> {
  variant?: BadgeVariant;
  /** The live dot before the word, in the badge's colour ("● Merged"). */
  dot?: boolean;
  className?: string;
  /** The word. Required: a badge with no text is a colour alone. */
  children: ReactNode;
}

/** The text a node renders: strings and numbers, through fragments and elements. */
export function textOf(node: ReactNode): string {
  return Children.toArray(node)
    .map((n) => (typeof n === "string" || typeof n === "number" ? String(n) : isValidElement<{ children?: ReactNode }>(n) ? textOf(n.props.children) : ""))
    .join("");
}

export function Badge({ variant = "neutral", dot = false, className, children, ...rest }: BadgeProps) {
  if (!textOf(children).trim()) throw new Error("Badge needs a word: status is a word plus a colour, never a colour alone.");
  const cls = ["ip-kit-badge", `ip-kit-badge--${variant}`, className].filter(Boolean).join(" ");
  return (
    <span {...rest} className={cls}>
      {dot ? <span className="ip-kit-dot" aria-hidden="true" /> : null}
      {children}
    </span>
  );
}
