/** The open page's own size, typed: width and height beside Phone, Tablet and Desktop. ↵ or leaving a field sets it, Esc puts it back. */
import { useState, type KeyboardEvent } from "react";
import { parseSide, sizeText } from "./sizes.js";

export function SizeFields({ w, h, onSize }: { w: number; h: number; onSize: (w: number, h: number) => void }) {
  return (
    <div className="pg-size" role="group" aria-label={`Custom size, ${sizeText(w, h)}`}>
      <Side label="Width" testId="open-page-w" value={w} onSet={(v) => onSize(v, h)} />
      <span aria-hidden="true">×</span>
      <Side label="Height" testId="open-page-h" value={h} onSet={(v) => onSize(w, v)} />
    </div>
  );
}

function Side({ label, value, onSet, testId }: { label: string; value: number; onSet: (v: number) => void; testId: string }) {
  const [text, setText] = useState<string | null>(null);
  const typed = text === null ? value : parseSide(text);
  const done = () => {
    setText(null);
    if (typed !== null && typed !== value) onSet(typed);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    const step = e.key === "ArrowUp" ? 1 : e.key === "ArrowDown" ? -1 : 0;
    if (step) {
      e.preventDefault();
      setText(String(parseSide(String((typed ?? value) + step * (e.shiftKey ? 10 : 1)))));
    } else if (e.key === "Enter") {
      e.preventDefault();
      done();
      e.currentTarget.select();
    } else if (e.key === "Escape" && text !== null) {
      // The first Esc is the field's: the page stays open.
      e.preventDefault();
      e.stopPropagation();
      setText(null);
    }
  };
  return (
    <input
      type="text"
      inputMode="numeric"
      autoComplete="off"
      aria-label={`${label} in px`}
      data-testid={testId}
      value={text ?? value}
      onChange={(e) => setText(e.target.value)}
      onFocus={(e) => e.target.select()}
      onBlur={done}
      onKeyDown={onKeyDown}
    />
  );
}
