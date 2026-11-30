/**
 * The reply field with the @ list (master doc › E13 People, PP-6): an @ at the start of a word opens the session's
 * people and the agent; ↑ ↓ move, ↵ or Tab pick, Esc closes the list. ↵ without a list sends.
 */
import { useRef, useState, type KeyboardEvent } from "react";
import { applyMention, mentionAt, mentionOptions } from "./mentions.js";
import { useSession } from "../stores.js";
import { authorsOf, useThreads } from "./threads.js";

export function MentionField({
  value,
  onChange,
  onSend,
  placeholder,
  label,
  disabled,
}: {
  value: string;
  onChange: (v: string) => void;
  onSend: () => void;
  placeholder: string;
  label: string;
  disabled?: boolean;
}) {
  const people = useSession((s) => s.people);
  const notes = useThreads((s) => s.notes);
  const you = useThreads((s) => s.you);
  const [caret, setCaret] = useState(0);
  const [on, setOn] = useState(0);
  const [shut, setShut] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const at = shut ? null : mentionAt(value, caret);
  const options = at ? mentionOptions(people, authorsOf(notes), at.query, you) : [];
  const open = !!at && options.length > 0;

  const pick = (word: string) => {
    if (!at) return;
    const r = applyMention(value, at.start, caret, word);
    onChange(r.text);
    setCaret(r.caret);
    requestAnimationFrame(() => input.current?.setSelectionRange(r.caret, r.caret));
  };
  const key = (e: KeyboardEvent<HTMLInputElement>) => {
    if (open) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        setOn((i) => (i + (e.key === "ArrowDown" ? 1 : options.length - 1)) % options.length);
      } else if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        pick(options[Math.min(on, options.length - 1)]!.word);
      } else if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setShut(true);
      }
      return;
    }
    if (e.key === "Enter" && !e.nativeEvent.isComposing) {
      e.preventDefault();
      onSend();
    }
  };
  return (
    <div className="ed-men-wrap">
      <input
        ref={input}
        className="v-thread-f"
        value={value}
        placeholder={placeholder}
        aria-label={label}
        aria-expanded={open}
        aria-haspopup="listbox"
        disabled={disabled}
        data-testid="thread-field"
        onChange={(e) => {
          onChange(e.target.value);
          setCaret(e.target.selectionStart ?? e.target.value.length);
          setShut(false);
          setOn(0);
        }}
        onKeyDown={key}
        onKeyUp={(e) => ["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key) && setCaret(e.currentTarget.selectionStart ?? 0)}
        onClick={(e) => setCaret(e.currentTarget.selectionStart ?? 0)}
      />
      {open && (
        <div className="v-menu ed-men" role="listbox" aria-label="Mention" data-testid="mention-list">
          {options.map((o, i) => (
            <button
              key={o.word}
              type="button"
              role="option"
              aria-selected={i === on}
              className={`v-li${i === on ? " v-li--on" : ""}`}
              data-testid="mention-option"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => pick(o.word)}
            >
              <span>@{o.word}</span>
              {o.role && <span className="r">{o.agent ? o.role : o.role}</span>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
