/**
 * MO-HI-5 (master doc › V3-10 History › Motion): the Viewing banner's "text crossfades when the distance changes
 * ('2 turns' → '3 turns'); its width morphs (FLIP)". The banner slot measures the banner after every change and asks
 * this which move to make from the last measure:
 * - another banner kind took the place: the slot's kind morph (one surface changes shape);
 * - the same banner, new words, a new width: a width morph on glide, its words crossfading on the fade;
 * - the same banner still entering: nothing, the enter is already moving it and a morph would cut it short.
 */
export interface BannerMeasure {
  readonly kind: string;
  readonly text: string;
  readonly width: number;
}

export type BannerMove = "none" | "kind" | "width";

export function bannerMove(prev: BannerMeasure | null, next: BannerMeasure, entering: boolean): BannerMove {
  if (!prev || prev.width <= 0) return "none";
  if (prev.kind !== next.kind) return "kind";
  if (entering || prev.text === next.text) return "none";
  return Math.abs(prev.width - next.width) >= 0.5 ? "width" : "none";
}
