/**
 * The composer's text field, with its own copy of the text (perf, founder: "it's super laggy").
 *
 * The prompt is the editor's state (App.tsx reads it everywhere), and setting it re-renders the whole editor: on a
 * laptop that is longer than the gap between two keys. Here each key shows at once from this field's own state, and
 * the editor is told in a transition (`onText`), which React renders when the main thread is free and folds into one
 * render while keys keep coming. A prompt set from outside (a recipe, a mention or token pick, cleared after Send)
 * comes back in `value` and replaces what is shown.
 *
 * Before a key reaches the editor's `onKeyDown` (Enter sends, ↑ / ↓ walk the history, both read the prompt), the text
 * typed so far is committed at once (flushSync) and the editor's handler of that render is called, so a key never acts
 * on a prompt that is a few characters behind.
 */
import { type ChangeEvent, type InputHTMLAttributes, type KeyboardEvent, type Ref, startTransition, useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";

export interface PromptInputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "value" | "onChange" | "ref"> {
  /** The editor's prompt. */
  value: string;
  /** Tell the editor the prompt changed; `urgent` when it must be in this render (a key it is about to handle). */
  onText: (value: string, urgent: boolean) => void;
  /** After the field's own text changed (mentions read the caret): the editor's onChange, minus setting the prompt. */
  onChange?: (e: ChangeEvent<HTMLInputElement>) => void;
  ref?: Ref<HTMLInputElement | null>;
}

export function PromptInput({ value, onText, onChange, onKeyDown, ref, ...rest }: PromptInputProps) {
  const [text, setText] = useState(value);
  const [shown, setShown] = useState(value);
  /** Texts typed here that the editor has not shown back yet, oldest first. */
  const typed = useRef<string[]>([]);
  // The editor's prompt changed: our own typing coming back (ignore it, the field is ahead), or set from outside.
  if (value !== shown) {
    setShown(value);
    if (!typed.current.includes(value) && value !== text) setText(value);
  }
  useLayoutEffect(() => {
    // Committed: what was typed up to this value has been shown back; a value from outside drops what was typed.
    const i = typed.current.lastIndexOf(value);
    typed.current = i >= 0 && value !== text ? typed.current.slice(i + 1) : [];
  }, [value]);
  const latest = useRef({ onKeyDown, onText, text, value });
  useLayoutEffect(() => {
    latest.current = { onKeyDown, onText, text, value };
  });
  const input = useRef<HTMLInputElement>(null);
  useImperativeHandle(ref, () => input.current!, []);
  return (
    <input
      {...rest}
      ref={input}
      value={text}
      onChange={(e) => {
        const v = e.target.value;
        typed.current.push(v);
        if (typed.current.length > 64) typed.current.splice(0, typed.current.length - 64);
        setText(v);
        startTransition(() => onText(v, false));
        onChange?.(e);
      }}
      onKeyDown={(e: KeyboardEvent<HTMLInputElement>) => {
        // Only the keys the editor acts on with the prompt (send, history, mentions): a letter just types.
        if (ACTING_KEYS.has(e.key)) commitNow(e.currentTarget.value);
        latest.current.onKeyDown?.(e);
      }}
      onBlur={(e) => {
        // Leaving the field (a click on Send, the omnibar): the editor has the whole text first.
        commitNow(e.currentTarget.value);
        rest.onBlur?.(e);
      }}
    />
  );

  function commitNow(now: string) {
    if (now === latest.current.value) return;
    flushSync(() => latest.current.onText(now, true));
  }
}

const ACTING_KEYS = new Set(["Enter", "ArrowUp", "ArrowDown", "Tab", "Escape"]);
