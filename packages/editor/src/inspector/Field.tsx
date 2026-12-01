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
import { liquid, prefersReducedMotion } from "@inspa/kit/motion";
import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import {
  completeToken,
  createScrub,
  displayValue,
  isMixed,
  isOffToken,
  MIXED,
  parseTyped,
  pxOf,
  resolvedText,
  sameValue,
  scaleOf,
  stepValue,
  tokenLabel,
  type FieldValue,
  type Token,
} from "./fieldModel.js";
import { placeThumb } from "./segThumb.js";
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
  /** Snap (IN-9, V3-07 "Nearest is … · Snap"): use the nearest token for an off-token value. Without it the field only warns. */
  onMatch?: (t: Token) => void;
  /** An edit began here (its section is the last edited one, V3-07 › Sections). */
  onEdited?: () => void;
  testId?: string;
}

const NOTE_MS = 2400;

export function Field({ label, name, value, tokens = [], unit, onPreview, onCommit, onRevert, onPick, onMatch, onEdited, testId }: FieldProps) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const chipRef = useRef<HTMLSpanElement>(null);
  const reduced = prefersReducedMotion();
  // The value being edited: null at rest (the field shows `value`). `base` is the value when the edit began.
  const [draft, setDraft] = useState<FieldValue | null>(null);
  const [text, setText] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [spring, setSpring] = useState(false);
  const base = useRef<FieldValue>(value);
  // A scrub (V3-07 › Scrub, MO-INS-10): from where it began, the drag's model, and whether it has moved yet.
  const scrub = useRef<{ id: number; x: number; model: ReturnType<typeof createScrub>; moved: boolean; step: number } | null>(null);
  const [scrubbing, setScrubbing] = useState(false);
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
    // V3-07 Keys: ⌘⇧T opens the token picker for the focused field.
    if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === "t" && onPick) {
      e.preventDefault();
      onPick();
      return;
    }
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
    // The completion is spelled as the field shows names (without the dashes) unless the typing has them.
    const spelled = done ? (typed.startsWith("--") ? done.name : tokenLabel(done.name)) : "";
    if (done && spelled.toLowerCase().startsWith(typed.toLowerCase()) && spelled.length > typed.length) {
      const full = typed + spelled.slice(typed.length);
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

  // V3-07 › Scrub: drag the field sideways, one token step per 12 px (⌥ for raw px); Esc during the drag glides back to
  // the start value. A press that never moves is a click (the chip opens the picker; the key does nothing).
  const startScrub = (e: ReactPointerEvent<HTMLElement>, el: HTMLElement) => {
    if ((e.button ?? 0) !== 0 || pxOf(shown) === null) return false;
    begin();
    scrub.current = { id: e.pointerId, x: e.clientX, model: createScrub(shown, tokens), moved: false, step: 0 };
    try {
      el.setPointerCapture(e.pointerId);
    } catch {
      // A synthetic pointer: moves over the field still scrub.
    }
    return true;
  };
  const moveScrub = (e: ReactPointerEvent<HTMLElement>) => {
    const s = scrub.current;
    if (!s || s.id !== e.pointerId) return;
    const dx = e.clientX - s.x;
    if (!s.moved && Math.abs(dx) < 4) return;
    if (!s.moved) {
      s.moved = true;
      pillPress.current = null;
      setScrubbing(true);
    }
    const next = s.model.move(dx, e.altKey);
    const step = s.model.step(dx);
    if (step !== s.step) {
      s.step = step;
      // MO-INS-10: each step is felt, a 1-frame scale 1 → 1.02 → 1 on the chip (snap).
      const c = chipRef.current;
      if (c && !reduced) void liquid.morph(c, scaled(c.getBoundingClientRect(), 1.02), { spring: "snap" });
    }
    if (!sameValue(next, draft ?? base.current)) preview(next);
  };
  const endScrub = (e: ReactPointerEvent<HTMLElement>) => {
    const s = scrub.current;
    if (s?.id !== e.pointerId) return false;
    scrub.current = null;
    setScrubbing(false);
    if (s.moved) commit();
    return s.moved;
  };
  // Esc mid-scrub: back to where it started; the release that follows writes nothing.
  useEffect(() => {
    if (!scrubbing) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || !scrub.current) return;
      e.preventDefault();
      e.stopPropagation();
      scrub.current = null;
      setScrubbing(false);
      revert();
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  });

  const cls = ["v-f", "ed-f", mixed && "v-f--mixed", off && "v-f--warn"].filter(Boolean).join(" ");
  const isToken = !isMixed(shown) && "token" in shown;
  const kind = mixed ? "mixed" : isToken ? "token" : "variable" in shown ? "variable" : "raw";
  const typing = text !== null;
  const resolved = resolvedText(shown);
  const scale = scaleOf(tokens);
  const at = isToken ? scale.findIndex((t) => t.name === (shown as { token: Token }).token.name) : -1;
  // MO-INS-9: a new value morphs the chip's width to the new name (FLIP on snap; its text counter-scales and
  // crossfades); each keystroke retargets it.
  const chipRect = useRef<DOMRect | null>(null);
  const shownText = isMixed(shown) ? "" : displayValue(shown);
  useLayoutEffect(() => {
    const c = chipRef.current;
    const before = chipRect.current;
    chipRect.current = c ? c.getBoundingClientRect() : null;
    if (!c || !before || reduced || scrub.current) return;
    const now = chipRect.current!;
    if (Math.abs(now.width - before.width) < 0.5 || Math.abs(now.top - before.top) > 1) return;
    void liquid.morph(c, { left: now.left, top: now.top, width: before.width, height: now.height }, { spring: "snap", radius: 4 });
  }, [shownText, reduced]);
  useEffect(() => {
    if (draft !== null) onEdited?.();
    // Only when an edit begins.
  }, [draft !== null]);
  return (
    <div className="ed-f-wrap">
      <label
        className={cls}
        htmlFor={id}
        data-testid={testId}
        data-state={mixed ? "mixed" : off ? "off-token" : isToken ? "token" : "raw"}
        data-value-kind={kind}
        data-token={isToken ? (shown as { token: Token }).token.name : undefined}
        data-off-token={match ? "" : undefined}
        data-typing={typing ? "" : undefined}
        data-scrubbing={scrubbing ? "" : undefined}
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
          onPointerDown={(e) => {
            if (startScrub(e, e.currentTarget)) e.preventDefault();
          }}
          onPointerMove={moveScrub}
          onPointerUp={endScrub}
          onPointerCancel={endScrub}
        >
          {label}
        </span>
        <span
          className="ed-val"
          onPointerDown={(e) => {
            pillPress.current = null;
            if (e.altKey || e.button !== 0 || document.activeElement === input.current) return;
            // At rest a press on the value (its chip or the text) may become a scrub (a drag) or, on a token, a click
            // that opens the picker: keep the caret out until it is known which.
            const scrubs = startScrub(e, e.currentTarget);
            if (!scrubs && (!isToken || !onPick)) return;
            e.preventDefault();
            pillPress.current = { x: e.clientX, y: e.clientY };
          }}
          onPointerMove={moveScrub}
          onPointerCancel={endScrub}
          onPointerUp={(e) => {
            if (endScrub(e)) return;
            const press = pillPress.current;
            pillPress.current = null;
            if (!press) return;
            if (Math.hypot(e.clientX - press.x, e.clientY - press.y) < 4 && isToken && onPick) onPick();
            else input.current?.focus();
          }}
        >
          <input
            ref={input}
            id={id}
            className={isToken || kind === "variable" ? "tk" : undefined}
            aria-label={name ?? label}
            spellCheck={false}
            autoComplete="off"
            value={text ?? (mixed ? "" : displayValue(shown))}
            placeholder={mixed ? "Mixed" : undefined}
            onChange={onChange}
            onKeyDown={onKey}
            data-dirty={text !== null || draft !== null ? "" : undefined}
            onFocus={begin}
            onBlur={() => (text !== null || draft !== null ? commit(text !== null ? parseTyped(text, tokens) : draft) : undefined)}
            onDoubleClick={isToken && onPick ? onPick : undefined}
          />
          {!typing && (isToken || kind === "variable") && (
            <span ref={chipRef} className="ed-tok" aria-hidden="true" onDoubleClick={isToken && onPick ? onPick : undefined}>
              <span key={displayValue(shown)} className="ed-xfade" data-counter="">
                {displayValue(shown)}
              </span>
            </span>
          )}
        </span>
        {off ? (
          <span className="u">off-token</span>
        ) : resolved !== null ? (
          <span className="u ed-res" key={resolved}>
            {resolved}
          </span>
        ) : (
          unit && <span className="u">{unit}</span>
        )}
        {scrubbing && scale.length > 1 && <Ticks count={scale.length} at={at} reduced={reduced} />}
      </label>
      {match && onMatch && (
        <p className="ed-f-match" data-testid={testId ? `${testId}-match` : undefined}>
          <span className="ed-f-match-n" title={`Nearest is ${tokenLabel(match.name)}`}>
            Nearest is <span className="tk">{tokenLabel(match.name)}</span>
            {resolvedText({ token: match }) !== null && <span className="ed-res"> {resolvedText({ token: match })}</span>}
          </span>
          <button type="button" className="v-tb v-tb--sm" aria-label={`Snap to ${tokenLabel(match.name)}`} onClick={() => onMatch(match)}>
            Snap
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

/** `r` grown by `k` about its centre: where a 1-frame press-out starts (MO-INS-10). */
function scaled(r: DOMRect, k: number) {
  return { left: r.left - (r.width * (k - 1)) / 2, top: r.top - (r.height * (k - 1)) / 2, width: r.width * k, height: r.height * k };
}

/**
 * MO-INS-10: while scrubbing, ticks under the field show the scale; the marker on the current step glides there
 * (snap). Under reduced motion it jumps.
 */
function Ticks({ count, at, reduced }: { count: number; at: number; reduced: boolean }) {
  const row = useRef<HTMLSpanElement>(null);
  const was = useRef<number | null>(null);
  useLayoutEffect(() => {
    const r = row.current;
    const marker = r?.querySelector<HTMLElement>('[data-glide="scrub-tick"]');
    const tick = at >= 0 ? r?.querySelectorAll<HTMLElement>(".t")[at] : undefined;
    if (!marker || !tick) return;
    placeThumb(marker, tick, was.current !== null && was.current !== at && !reduced, reduced);
    was.current = at;
  }, [at, reduced]);
  return (
    <span ref={row} className="ed-ticks" aria-hidden="true">
      <span className="ed-tick-mark" data-glide="scrub-tick" />
      {Array.from({ length: count }, (_, i) => (
        <span key={i} className={i === at ? "t on" : "t"} />
      ))}
    </span>
  );
}

export { MIXED };
