/**
 * IN-13 Field (master doc › E09 Inspector, #547): the kit's `.v-f`, 28 px, the label inside on the left, then the
 * value, then the unit on the right. Its logic is ./fieldModel.ts.
 *
 * - States: rest, focused (real focus on its input), off-token (`.v-f--warn`, "off-token" in the unit) and Mixed
 *   (`.v-f--mixed`).
 * - Drag the label to scrub; ↑ ↓ step token to token, ⇧ by 10 px; ↵ commits, Esc reverts to the value it had when
 *   it took focus. Typing a token name completes it inline (the rest of the name selected, so typing on replaces it).
 * - Optimistic: every step, scrub and completion calls `onPreview` in the same task as the input (the host posts
 *   `inspa:style-preview` to the frame), and ↵ or blur calls `onCommit`. A commit that fails (false, or a rejection)
 *   springs back to the value it had and shows the note.
 * - ⌥-click, or a click on the token, calls `onPick` (the token picker, IN-14). The token is a pill: a plain click on
 *   it while the field isn't focused opens the picker instead of a caret (Tab, a drag or a double-click still edit
 *   the text in place).
 * - IN-9: an off-token value at rest names the nearest token under the field, with Match (`onMatch`) to use it.
 *
 * Layout only in ./field.css; the look is the kit's.
 */
import "./field.css";
import { useEffect, useId, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import {
  completeToken,
  fieldText,
  isMixed,
  isOffToken,
  MIXED,
  parseTyped,
  pxOf,
  sameValue,
  scrubValue,
  stepValue,
  type FieldValue,
  type Token,
} from "./fieldModel.js";
import { suggestFor } from "./tokenPickerModel.js";

export interface FieldProps {
  /** The label inside the field: "X", "W", "Gap". */
  label: string;
  /** What it says to a screen reader: "Padding X". Defaults to the label. */
  name?: string;
  value: FieldValue;
  /** The tokens that fit the field (space tokens for padding), for stepping and completion. */
  tokens?: readonly Token[];
  /** The unit on the right ("px"); an off-token value says "off-token" there instead. */
  unit?: string;
  /** Same frame as the input: show this value on the frame. */
  onPreview?: (v: FieldValue) => void;
  /** Write it. False or a rejection springs the field back with a note. */
  onCommit?: (v: FieldValue) => Promise<boolean | void> | boolean | void;
  /** Esc, or a failed write: put the frame back as it was. */
  onRevert?: () => void;
  /** ⌥-click or a click on the token: open the token picker. */
  onPick?: () => void;
  /** Match (IN-9): use the nearest token for an off-token value. Without it the field only warns. */
  onMatch?: (t: Token) => void;
  testId?: string;
}

const NOTE_MS = 2400;

export function Field({ label, name, value, tokens = [], unit, onPreview, onCommit, onRevert, onPick, onMatch, testId }: FieldProps) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  // The value being edited: null at rest (the field shows `value`). `base` is the value when the edit began.
  const [draft, setDraft] = useState<FieldValue | null>(null);
  const [text, setText] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [spring, setSpring] = useState(false);
  const base = useRef<FieldValue>(value);
  const scrub = useRef<{ id: number; x: number; px: number } | null>(null);
  // A write in flight: a blur while it is out doesn't write it again.
  const pending = useRef(false);
  // A primary press on the token pill while the field wasn't focused: where it began, so a click opens the picker.
  const pillPress = useRef<{ x: number; y: number } | null>(null);
  const shown = draft ?? value;
  const mixed = isMixed(shown);
  const off = isOffToken(shown, tokens);
  // At rest only: mid-edit the field is still moving, so the suggestion would chase it.
  const match = off && onMatch && draft === null && text === null ? suggestFor(shown, tokens) : null;

  useEffect(() => {
    if (!note) return;
    const t = setTimeout(() => setNote(null), NOTE_MS);
    return () => clearTimeout(t);
  }, [note]);
  useEffect(() => {
    if (!spring) return;
    const t = setTimeout(() => setSpring(false), 240);
    return () => clearTimeout(t);
  }, [spring]);

  const begin = () => {
    if (draft === null) base.current = value;
  };
  const preview = (v: FieldValue) => {
    begin();
    setDraft(v);
    setText(null);
    onPreview?.(v);
  };
  const revert = () => {
    const had = draft !== null;
    setDraft(null);
    setText(null);
    if (had) onRevert?.();
  };
  const commit = (v: FieldValue | null = draft) => {
    if (pending.current) return;
    setText(null);
    if (v === null || isMixed(v) || sameValue(v, base.current)) {
      setDraft(null);
      return;
    }
    const back = () => {
      setDraft(null);
      setSpring(true);
      setNote("Couldn't save that. It's back as it was.");
      onRevert?.();
    };
    let r: ReturnType<NonNullable<FieldProps["onCommit"]>>;
    try {
      r = onCommit?.(v);
    } catch {
      back();
      return;
    }
    if (r === false) return back();
    if (r && typeof (r as Promise<unknown>).then === "function") {
      pending.current = true;
      void (r as Promise<boolean | void>)
        .then(
          (ok) => (ok === false ? back() : setDraft(null)),
          () => back(),
        )
        .finally(() => (pending.current = false));
      return;
    }
    setDraft(null);
  };

  const onKey = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      e.preventDefault();
      const from = text !== null ? (parseTyped(text, tokens) ?? shown) : shown;
      preview(stepValue(from, tokens, e.key === "ArrowUp" ? 1 : -1, e.shiftKey));
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (text !== null) {
        const typed = parseTyped(text, tokens);
        if (typed) {
          begin();
          onPreview?.(typed);
        }
        commit(typed);
      } else commit();
    } else if (e.key === "Escape") {
      // Esc mid-edit reverts the field and stops there; at rest it falls through (it clears the selection).
      if (draft === null && text === null) return;
      e.preventDefault();
      e.stopPropagation();
      revert();
    }
  };

  const onChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    begin();
    const typed = e.target.value;
    const native = e.nativeEvent as InputEvent;
    const deleting = typeof native.inputType === "string" && native.inputType.startsWith("delete");
    const done = deleting ? null : completeToken(typed, tokens);
    if (done && done.name.toLowerCase().startsWith(typed.toLowerCase()) && done.name.length > typed.length) {
      const full = typed + done.name.slice(typed.length);
      setText(full);
      setDraft({ token: done });
      onPreview?.({ token: done });
      requestAnimationFrame(() => input.current?.setSelectionRange(typed.length, full.length));
      return;
    }
    setText(typed);
    const v = parseTyped(typed, tokens);
    if (v && pxOf(v) !== null) {
      setDraft(v);
      onPreview?.(v);
    }
  };

  const onLabelDown = (e: ReactPointerEvent<HTMLSpanElement>) => {
    if ((e.button ?? 0) !== 0) return;
    const px = pxOf(shown);
    if (px === null) return;
    e.preventDefault();
    begin();
    scrub.current = { id: e.pointerId, x: e.clientX, px };
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // A synthetic pointer: moves over the label still scrub.
    }
  };
  const onLabelMove = (e: ReactPointerEvent<HTMLSpanElement>) => {
    const s = scrub.current;
    if (!s || s.id !== e.pointerId) return;
    preview(scrubValue(s.px, e.clientX - s.x, e.shiftKey));
  };
  const onLabelUp = (e: ReactPointerEvent<HTMLSpanElement>) => {
    if (scrub.current?.id !== e.pointerId) return;
    scrub.current = null;
    commit();
  };

  const cls = ["v-f", "ed-f", mixed && "v-f--mixed", off && "v-f--warn"].filter(Boolean).join(" ");
  const isToken = !isMixed(shown) && "token" in shown;
  return (
    <div className="ed-f-wrap">
      <label
        className={cls}
        htmlFor={id}
        data-testid={testId}
        data-state={mixed ? "mixed" : off ? "off-token" : isToken ? "token" : "raw"}
        data-spring={spring ? "" : undefined}
        onPointerDownCapture={(e) => {
          if (e.altKey && onPick) {
            e.preventDefault();
            onPick();
          }
        }}
        onMouseDownCapture={(e) => {
          if (e.altKey && onPick) e.preventDefault();
        }}
        onClickCapture={(e) => {
          // The ⌥-click opened the picker: the label's click mustn't take focus back to the input.
          if (e.altKey && onPick) e.preventDefault();
        }}
      >
        <span
          className="k ed-f-k"
          aria-hidden="true"
          onPointerDown={onLabelDown}
          onPointerMove={onLabelMove}
          onPointerUp={onLabelUp}
          onPointerCancel={onLabelUp}
        >
          {label}
        </span>
        <input
          ref={input}
          id={id}
          className={isToken ? "tk" : undefined}
          aria-label={name ?? label}
          spellCheck={false}
          autoComplete="off"
          value={text ?? (mixed ? "" : fieldText(shown))}
          placeholder={mixed ? "Mixed" : undefined}
          onChange={onChange}
          onKeyDown={onKey}
          data-dirty={text !== null || draft !== null ? "" : undefined}
          onFocus={begin}
          onBlur={() => (text !== null || draft !== null ? commit(text !== null ? parseTyped(text, tokens) : draft) : undefined)}
          onDoubleClick={isToken && onPick ? onPick : undefined}
          onPointerDown={(e) => {
            pillPress.current = null;
            if (!isToken || !onPick || e.altKey || e.button !== 0 || document.activeElement === e.currentTarget) return;
            // Keep the caret out until we know it's a click on the pill and not a drag.
            e.preventDefault();
            pillPress.current = { x: e.clientX, y: e.clientY };
          }}
          onPointerUp={(e) => {
            const press = pillPress.current;
            pillPress.current = null;
            if (!press) return;
            if (Math.hypot(e.clientX - press.x, e.clientY - press.y) < 4) onPick?.();
            else input.current?.focus();
          }}
        />
        {(off || unit) && <span className="u">{off ? "off-token" : unit}</span>}
      </label>
      {match && onMatch && (
        <p className="ed-f-match" data-testid={testId ? `${testId}-match` : undefined}>
          <span className="ed-f-match-n" title={`Nearest token: ${match.name}`}>
            <span className="ed-f-vh">Nearest token </span>
            <span className="tk">{match.name}</span>
          </span>
          <button type="button" className="v-tb v-tb--sm" aria-label={`Match ${match.name}`} onClick={() => onMatch(match)}>
            Match
          </button>
        </p>
      )}
      {note && (
        <p className="ed-f-note" role="status" data-testid={testId ? `${testId}-note` : undefined}>
          {note}
        </p>
      )}
    </div>
  );
}

export { MIXED };
