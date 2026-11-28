import type { ReactNode } from "react";
import "./StateMessage.css";

export interface StateMessageProps {
  title: string;
  description?: string;
  /** `danger` for errors (announced to screen readers); `neutral` for empty states. */
  tone?: "neutral" | "danger";
  action?: ReactNode;
}

/** Centered message for empty and error states, built only from tokens. */
export function StateMessage({ title, description, tone = "neutral", action }: StateMessageProps) {
  return (
    <div className={`state-message state-message--${tone}`} role={tone === "danger" ? "alert" : "status"}>
      <p className="state-message__title">{title}</p>
      {description && <p className="state-message__description">{description}</p>}
      {action && <div className="state-message__action">{action}</div>}
    </div>
  );
}
