/**
 * The camera's zoom presets (master doc › E03 Canvas, SH-2): ⌘+ / ⌘− and the navigator's − and + step through them.
 * The camera ticket (#405) owns this module and grows it (soft bounds, the F flight, per-person persistence); the
 * navigator (#406) only needs the presets and the step, so these two names and their signatures are the contract.
 */

/** 4, 10, 25, 50, 75, 100, 150, 200 and 400%. */
export const ZOOM_PRESETS: readonly number[] = [0.04, 0.1, 0.25, 0.5, 0.75, 1, 1.5, 2, 4];

/** Zooms within this of a preset count as on it (a fit at 99.99% steps to 150%, not to 100%). */
const EPS = 1e-3;

/**
 * The next preset up (`dir` 1) or down (-1) from `zoom`: strictly past it, so 56% steps to 75% or 50% and 100% to 150%
 * or 75%. At either end it stays on the last preset.
 */
export function stepZoom(zoom: number, dir: 1 | -1): number {
  if (dir > 0) {
    for (const p of ZOOM_PRESETS) if (p > zoom * (1 + EPS)) return p;
    return ZOOM_PRESETS[ZOOM_PRESETS.length - 1]!;
  }
  for (let i = ZOOM_PRESETS.length - 1; i >= 0; i--) if (ZOOM_PRESETS[i]! < zoom * (1 - EPS)) return ZOOM_PRESETS[i]!;
  return ZOOM_PRESETS[0]!;
}
