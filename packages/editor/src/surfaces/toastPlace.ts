/**
 * Where the toast stack sits (master doc › E12 Surfaces, SF-4): bottom left above the rail's end, never over the
 * composer. Its resting place is 72 px up, clear of the collapsed composer capsule. The composer grows upward when it
 * expands (an attachment, a target chip, a second line), so when the stack and the composer's box share columns the
 * stack rises to 8 px above the box's top, and comes back down when the box shrinks or moves away.
 *
 * All numbers are viewport pixels except the result, which is the stack's `bottom` inset in the editor host.
 */
export const TOASTS_BOTTOM = 72;
export const TOASTS_GAP = 8;

export interface Span {
  left: number;
  right: number;
}

export function toastsBottom(opts: {
  /** The editor host's bottom edge. */
  hostBottom: number;
  /** The stack's horizontal extent. */
  stack: Span;
  /** The composer's box (not its suggestions list); null when it isn't shown. */
  composer: (Span & { top: number }) | null;
}): number {
  const { hostBottom, stack, composer } = opts;
  if (!composer || stack.right <= composer.left || composer.right <= stack.left) return TOASTS_BOTTOM;
  return Math.max(TOASTS_BOTTOM, Math.ceil(hostBottom - composer.top + TOASTS_GAP));
}
