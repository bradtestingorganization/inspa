/**
 * Kit Kbd (#132): a keyboard hint, the master doc's `i-kbd` (Design system › Components): Mono 11/500 on --fill,
 * 3 px radius, a hairline under it. For shortcuts only: ⌘K, ⇧↵, F.
 */
import type { ComponentPropsWithoutRef, ReactNode } from "react";

export interface KbdProps extends Omit<ComponentPropsWithoutRef<"kbd">, "className"> {
  className?: string;
  children: ReactNode;
}

export function Kbd({ className, ...rest }: KbdProps) {
  return <kbd {...rest} className={["ip-kit-kbd", className].filter(Boolean).join(" ")} />;
}
