/**
 * Starred changes (#1378): a change in History can be starred with a one-line reason ("the
 * direction we agreed on"). Starred changes show on the session's card in the Sessions view.
 *
 * {@link StarForm} is the one-line form a History row shows after **Star** is picked from its
 * menu; {@link StarMark} is the star beside a starred change's title.
 */
import { useState, type FormEvent } from "react";
import { Icon } from "./Icon.js";

/** Longest reason the server keeps (core's `MAX_STAR_CHARS`). */
export const STAR_REASON_MAX = 200;

export function StarMark({ n, reason }: { n: number; reason: string }) {
  return (
    <span className="ip-history-star" title={`Starred: ${reason}`} data-testid={`history-star-${n}`}>
      <Icon name="star" />
      <span className="ip-sr-only">Starred: {reason}</span>
    </span>
  );
}

export interface StarFormProps {
  /** The change's number, for the labels. */
  n: number;
  /** The reason it already has, when it is starred. */
  reason?: string;
  disabled?: boolean;
  onSave: (reason: string) => void;
  onCancel: () => void;
}

export function StarForm({ n, reason, disabled, onSave, onCancel }: StarFormProps) {
  const [text, setText] = useState(reason ?? "");
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const clean = text.replace(/\s+/g, " ").trim();
    if (clean) onSave(clean);
  };
  return (
    <form className="ip-star-form" data-testid={`history-star-form-${n}`} onSubmit={submit}>
      <input
        type="text"
        className="ip-input"
        aria-label={`Why change ${n} matters`}
        placeholder="Why this change matters, in one line"
        value={text}
        maxLength={STAR_REASON_MAX}
        autoFocus
        disabled={disabled}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== "Escape") return;
          e.stopPropagation();
          onCancel();
        }}
      />
      <button type="submit" className="ip-toggle" disabled={disabled || !text.trim()}>
        Star change
      </button>
      <button type="button" className="ip-link-btn" disabled={disabled} onClick={onCancel}>
        Cancel
      </button>
    </form>
  );
}
