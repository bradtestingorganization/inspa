/**
 * Writes honour the scope chip (master doc › E09 Inspector, IN-3; #547): where a field's edit lands for the size and
 * theme the chip says. Pure, so it is unit tested without a DOM.
 *
 * - Tailwind: the class gets the size's prefixes (`md:`, `md:max-lg:`) and, for a dark frame or "Light and dark",
 *   the `dark:` variant: "Light and dark" writes both the plain class and its `dark:` twin.
 * - CSS: a media query for the size (`(min-width: 768px)`, `(min-width: 768px) and (max-width: 1023px)`) and whether
 *   the rule is the dark theme's.
 * - A value that already differs per size is never flattened without asking: an "All sizes" write of a utility the
 *   element also sets under a size prefix says so first (`flattens`).
 */
import { sizeOptions, type Scope, type SizeAt, type Theme } from "./scope.js";

/** The Tailwind size prefix the scope writes, "" for all sizes. */
export function sizePrefix(scope: Scope, size: SizeAt): string {
  if (scope.size === "all") return "";
  return sizeOptions(size, true).find((o) => o.id === scope.size)?.prefix ?? "";
}

/** The classes a Tailwind write puts on the element for `cls` ("px-3"), in the scope's size and theme. */
export function scopedClasses(cls: string, scope: Scope, size: SizeAt, theme: Theme): string[] {
  const sp = sizePrefix(scope, size);
  if (scope.theme === "both") return [`${sp}${cls}`, `${sp}dark:${cls}`];
  return [theme === "dark" ? `${sp}dark:${cls}` : `${sp}${cls}`];
}

/**
 * The Tailwind variants a write sends as each change's `state` (`/api/tailwind-edit`, core `ClassChange.state`), one
 * per class {@link scopedClasses} writes: `["md"]`, `["md:max-lg"]`, `["", "dark"]` for "Light and dark". "" is the
 * plain class (no `state`). core puts the variant on the utility and replaces only the utility with the same
 * variants, so an `md:` write leaves the base class alone.
 */
export function tailwindStates(scope: Scope, size: SizeAt, theme: Theme): string[] {
  return scopedClasses("", scope, size, theme).map((v) => v.replace(/:$/, ""));
}

export interface CssScope {
  /** The media query's condition, or null for every size. */
  media: string | null;
  /** The themes the rule is written for. */
  themes: Theme[];
}

/** Where a CSS write lands for the scope: the media query for the size, and the themes. */
export function cssScope(scope: Scope, size: SizeAt, theme: Theme): CssScope {
  const themes: Theme[] = scope.theme === "both" ? ["light", "dark"] : [theme];
  if (scope.size === "all") return { media: null, themes };
  const min = size.width > 0 ? `(min-width: ${size.width}px)` : null;
  const max = scope.size === "only" && size.next ? `(max-width: ${size.next.width - 1}px)` : null;
  const media = [min, max].filter(Boolean).join(" and ") || null;
  return { media, themes };
}

/** A class's variant prefixes and its utility: "md:dark:px-3" is ["md", "dark"] and "px-3". */
export function splitVariants(cls: string): { variants: string[]; utility: string } {
  const parts = cls.split(":");
  return { utility: parts.pop() ?? "", variants: parts };
}

/** Tailwind's size variants, and the max- ones the "only" scope writes. */
const SIZE_VARIANT = /^(min-|max-)?(sm|md|lg|xl|2xl|\[\d+px\]|\d+)$/;

/**
 * Whether an All-sizes write of the utility family `family` ("px-", "bg-") would flatten a value the element sets
 * per size: it has the family under a size prefix. The inspector asks before such a write.
 */
export function flattens(classes: readonly string[], family: string, scope: Scope): boolean {
  if (scope.size !== "all") return false;
  return classes.some((c) => {
    const { variants, utility } = splitVariants(c);
    return utility.startsWith(family) && variants.some((v) => SIZE_VARIANT.test(v));
  });
}
