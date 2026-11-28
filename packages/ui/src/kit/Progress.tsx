/**
 * Kit Progress (#132): a 4 px ink bar on the pressed fill, with a caption that names the work and the file
 * ("Writing option 2 of 3 · InvoiceDetail.tsx", never "Thinking"); master doc, Design system › Components › Toasts and
 * progress. Base UI Progress gives role="progressbar", aria-valuenow and labels the bar with the caption.
 * The bar is full width and scaled with transform (motion.css eases it), never sized by width; `value={null}` is
 * indeterminate: a sweep made of transform only, and still under prefers-reduced-motion.
 */
import { Progress as BaseProgress } from "@base-ui/react/progress";
import type { CSSProperties, ReactNode } from "react";

export interface ProgressProps {
  /** Done so far, from 0 to `max`; null while the amount is unknown. */
  value: number | null;
  max?: number;
  /** Names what is happening and where. Also the bar's accessible name. */
  caption?: ReactNode;
  /** The accessible name when there is no caption. */
  "aria-label"?: string;
  className?: string;
}

export function Progress({ value, max = 100, caption, "aria-label": label, className }: ProgressProps) {
  const fraction = value === null || max <= 0 ? null : Math.min(1, Math.max(0, value / max));
  const style = { width: "100%", ...(fraction === null ? {} : { "--ip-kit-progress": String(fraction) }) } as CSSProperties;
  return (
    <BaseProgress.Root value={value} max={max} aria-label={caption ? undefined : label} className={["ip-kit-progress", className].filter(Boolean).join(" ")}>
      <BaseProgress.Track className="ip-kit-progress-track">
        <BaseProgress.Indicator className="ip-kit-progress-bar" style={style} />
      </BaseProgress.Track>
      {caption ? <BaseProgress.Label className="ip-kit-progress-caption">{caption}</BaseProgress.Label> : null}
    </BaseProgress.Root>
  );
}
