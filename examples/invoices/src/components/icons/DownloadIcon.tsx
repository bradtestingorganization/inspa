import type { SVGProps } from "react";

/** Icon (#473): an arrow into a tray. 16px, drawn in `currentColor`. */
export function DownloadIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="0 0 16 16" width={16} height={16} fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" {...props}>
      <path d="M8 2.5v7.5" />
      <path d="M5 7l3 3 3-3" />
      <path d="M2.75 11v1.75c0 .4.35.75.75.75h9c.4 0 .75-.35.75-.75V11" />
    </svg>
  );
}
