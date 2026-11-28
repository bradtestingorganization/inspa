/**
 * Multi-select (#257): the inspector's shared values across several selected elements.
 */

/** The text the inspector shows for a property whose value differs between the selected elements. */
export const MIXED = "Mixed";

/**
 * Shared computed values across `styles` (one map per selected element, undefined
 * while it hasn't arrived). A property with the same value everywhere keeps it; one
 * that differs is left out of `style` and listed in `mixed`. Null until every map is in.
 */
export function sharedStyles(
  styles: ReadonlyArray<Record<string, string> | undefined>,
): { style: Record<string, string>; mixed: string[] } | null {
  if (!styles.length || styles.some((s) => !s)) return null;
  const maps = styles as ReadonlyArray<Record<string, string>>;
  const props = new Set(maps.flatMap((m) => Object.keys(m)));
  const style: Record<string, string> = {};
  const mixed: string[] = [];
  for (const p of props) {
    const first = maps[0]![p] ?? "";
    if (maps.every((m) => (m[p] ?? "") === first)) style[p] = first;
    else mixed.push(p);
  }
  return { style, mixed };
}

