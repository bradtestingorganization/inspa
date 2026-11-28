/**
 * Skeleton placeholders (#1152, for #907): panels show neutral bars, not spinners, while they load.
 *
 *   <SkeletonRows count={6} />            six 28px rows (the panel row height, --ip-control-md)
 *   <SkeletonRows count={4} rowHeight={36} />
 *   <Skeleton width="60%" height={12} />  one bar
 *
 * No layout shift: the rows container takes exactly `count × rowHeight` (block-size set inline, no
 * gaps, margins or padding in skeleton.css), so swapping it for `count` real rows of the same height
 * keeps the panel the same size. The container carries `aria-busy` and a "Loading" label; the bars
 * are `aria-hidden`. The shimmer is CSS only (skeleton.css), uses the motion tokens (#744) and does
 * not run under `prefers-reduced-motion: reduce`.
 */
import type { CSSProperties } from "react";

/** Default row height: the panel row / control height token. */
export const SKELETON_ROW_HEIGHT = "var(--ip-control-md)";

/** Bar widths cycled down the rows so the placeholder reads as a list, not a solid block. */
const WIDTHS = ["88%", "72%", "80%", "60%", "84%", "68%"];

type Size = number | string;
const css = (v: Size) => (typeof v === "number" ? `${v}px` : v);

export interface SkeletonRowsProps {
  count: number;
  /** Row height in px (or any CSS length). Defaults to the panel row height, var(--ip-control-md). */
  rowHeight?: Size;
  /** Accessible name for the busy region. */
  label?: string;
  className?: string;
}

export function SkeletonRows({ count, rowHeight, label = "Loading", className }: SkeletonRowsProps) {
  const n = Math.max(0, Math.floor(count));
  const row = rowHeight === undefined ? SKELETON_ROW_HEIGHT : css(rowHeight);
  const style = { "--ip-skel-row": row, blockSize: `calc(${n} * var(--ip-skel-row))` } as CSSProperties;
  return (
    <div
      className={className ? `ip-skeleton-rows ${className}` : "ip-skeleton-rows"}
      style={style}
      aria-busy="true"
      aria-label={label}
      role="status"
      data-testid="skeleton-rows"
    >
      {Array.from({ length: n }, (_, i) => (
        <div key={i} className="ip-skeleton-row" aria-hidden="true">
          <span className="ip-skeleton" style={{ inlineSize: WIDTHS[i % WIDTHS.length] }} />
        </div>
      ))}
    </div>
  );
}

export interface SkeletonProps {
  width: Size;
  height: Size;
  className?: string;
}

/** A single placeholder bar, hidden from assistive tech (its busy container announces the loading). */
export function Skeleton({ width, height, className }: SkeletonProps) {
  return (
    <span
      className={className ? `ip-skeleton ${className}` : "ip-skeleton"}
      style={{ inlineSize: css(width), blockSize: css(height) }}
      aria-hidden="true"
      data-testid="skeleton"
    />
  );
}
