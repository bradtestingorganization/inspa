/** Window sizes: xl from 1440 px wide, lg from 1280, md below; short under 760 px tall. windowSize.ts writes them on the root. */
export type SizeClass = "xl" | "lg" | "md";

export function sizeClass(width: number): SizeClass {
  return width >= 1440 ? "xl" : width >= 1280 ? "lg" : "md";
}

export function isShort(height: number): boolean {
  return height < 760;
}
