/**
 * Where the toast stack sits (master doc › V3-11 Surfaces, SF-4): centred on the composer, 8 px above whichever of
 * the composer capsule/card and the run stack sits highest. Resting fallback 72 px when no composer is present.
 *
 * All numbers are viewport pixels except `bottom` (distance from host bottom) and `centerX` (host-local X center).
 */
export const TOASTS_BOTTOM = 72;
export const TOASTS_GAP = 8;
export const TOASTS_MARGIN = 12;

export interface Span {
  left: number;
  right: number;
}

export interface Box extends Span {
  top: number;
}

export function toastsPlace(opts: {
  host: { width: number; height: number; bottom: number; left?: number };
  stackSize: { width: number; height: number };
  composer: Box | null;
  card: Box | null;
  runStack: Box | null;
}): { centerX: number; bottom: number } {
  const { host, stackSize, composer, card, runStack } = opts;
  const tops = [composer?.top, card?.top, runStack?.top].filter((v): v is number => v !== undefined && Number.isFinite(v));
  const highest = tops.length ? Math.min(...tops) : null;
  const bottom = highest !== null ? Math.max(TOASTS_GAP, Math.ceil(host.bottom - highest + TOASTS_GAP)) : TOASTS_BOTTOM;

  const hostLeft = host.left ?? 0;
  const compCenter = composer ? (composer.left + composer.right) / 2 - hostLeft : host.width / 2;
  const half = stackSize.width / 2;
  const minCenter = TOASTS_MARGIN + half;
  const maxCenter = Math.max(minCenter, host.width - TOASTS_MARGIN - half);
  const centerX = Math.max(minCenter, Math.min(compCenter, maxCenter));

  return { centerX, bottom };
}

export function toastsBottom(opts: { hostBottom: number; stack: Span; composer: (Span & { top: number }) | null }): number {
  const { hostBottom, stack, composer } = opts;
  if (!composer || stack.right <= composer.left || composer.right <= stack.left) return TOASTS_BOTTOM;
  return Math.max(TOASTS_BOTTOM, Math.ceil(hostBottom - composer.top + TOASTS_GAP));
}
