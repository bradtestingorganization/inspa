/** Focus, at the right end of a screen's name line: opens that page, or drawn screen, alone. */
import { tip } from "../surfaces/tips.js";

export function ExpandButton({ name, keys, onClick }: { name: string; keys?: string; onClick: () => void }) {
  return (
    <button
      type="button"
      className="ed-expand"
      aria-label={`Focus on ${name}`}
      {...tip("Focus", keys)}
      data-testid="editor-frame-expand"
      onPointerDown={(e) => e.stopPropagation()}
      onClick={onClick}
    >
      <svg viewBox="0 0 16 16" aria-hidden="true">
        <path d="M9.5 3H13v3.5M13 3L9.2 6.8M6.5 13H3V9.5M3 13l3.8-3.8" />
      </svg>
    </button>
  );
}
