import type { ReactNode } from "react";
import "./states.css";

/*
 * One empty pattern and one error pattern for every panel (#1153, rolled out by #907).
 *
 *   <EmptyState icon="empty" title="No components yet" line="Pick an element to start." action={<button>…</button>} />
 *   <InlineError message="Couldn't load tokens." onRetry={reload} />
 *
 * Both fill the box they replace and centre their content in it, so a panel swaps its content for one of
 * these without changing size. Looks live in states.css (tokens only).
 */

export interface EmptyStateProps {
  /** `"empty"` draws the pixel open box (#780, the only place pixel icons are allowed per #908); any other
   *  node is rendered as is. Icons are decorative: they are hidden from assistive tech. */
  icon?: PixelIcon | ReactNode;
  title: ReactNode;
  /** One short supporting line under the title. */
  line?: ReactNode;
  /** A control (usually one button) that gets the panel out of its empty state. */
  action?: ReactNode;
  className?: string;
  "data-testid"?: string;
}

/** The 16-grid pixel icons an empty state may draw (#1340): one per kind of empty panel. */
export const PIXEL_ICONS = ["empty", "pointer", "history", "options", "note", "screen"] as const;
export type PixelIcon = (typeof PIXEL_ICONS)[number];

export function EmptyState({ icon, title, line, action, className, "data-testid": testId }: EmptyStateProps) {
  return (
    <div className={className ? `ip-state ip-state-empty ${className}` : "ip-state ip-state-empty"} data-testid={testId}>
      {typeof icon === "string" && (PIXEL_ICONS as readonly string[]).includes(icon) ? (
        <span className={`ip-state-icon ip-state-pixel ip-state-pixel-${icon}`} aria-hidden="true" data-testid="empty-state-pixel" />
      ) : icon != null && icon !== false ? (
        <span className="ip-state-icon" aria-hidden="true">{icon}</span>
      ) : null}
      <p className="ip-state-title">{title}</p>
      {line != null && line !== false ? <p className="ip-state-line">{line}</p> : null}
      {action != null && action !== false ? <div className="ip-state-action">{action}</div> : null}
    </div>
  );
}

export interface InlineErrorProps {
  message: ReactNode;
  onRetry: () => void;
  /** Defaults to "Retry". */
  retryLabel?: string;
  className?: string;
  "data-testid"?: string;
}

/**
 * An error shown in place of a panel's content. `role="alert"` announces it when it appears. The Retry button
 * sits in normal document order right after the message: no tabindex, no autofocus, so keyboard users reach it
 * where the content would have been and focus is never stolen.
 */
export function InlineError({ message, onRetry, retryLabel = "Retry", className, "data-testid": testId }: InlineErrorProps) {
  return (
    <div className={className ? `ip-state ip-state-error ${className}` : "ip-state ip-state-error"} data-testid={testId}>
      <p className="ip-state-message" role="alert">{message}</p>
      <button type="button" className="ip-state-retry" onClick={onRetry}>{retryLabel}</button>
    </div>
  );
}
