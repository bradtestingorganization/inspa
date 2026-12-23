/**
 * What is typed after a double-click on text and before the page is ready to take it (the host is still looking up where
 * the words are written). Kept in order and handed over when typing begins, so no letter is lost or read as a shortcut.
 */
import { isTextField } from "../keys.js";

export interface TypedAhead {
  /** The new text so far; absent when nothing was typed. */
  typed?: string;
  /** ↵ or Esc came after it: keep the text and stop. */
  done?: true;
}

export interface TypeAhead {
  stop: () => TypedAhead;
}

/** Listens until `stop`, or until `wanted` says the text is no longer the one being opened. `from`: typed already. */
export function typeAhead(wanted: () => boolean, from: TypedAhead = {}): TypeAhead {
  let { typed, done } = from;
  // The page opens with all its text selected, so the first letter replaces it. ⌘A selects it all again.
  let all = false;
  const onKey = (e: KeyboardEvent) => {
    if (!wanted()) return void stop();
    if (e.isComposing || isTextField(e.target)) return;
    const mod = e.metaKey || e.ctrlKey;
    if (mod && e.key.toLowerCase() === "a") all = true;
    else if (mod || (e.altKey && e.key.length > 1)) return;
    else if (e.key === "Enter" || e.key === "Escape") {
      if (typed === undefined) return;
      done = true;
    } else if (e.key === "Backspace") {
      if (!done) typed = all ? "" : (typed ?? "").slice(0, -1);
      all = false;
    } else if (e.key.length === 1) {
      if (!done) typed = (all ? "" : (typed ?? "")) + e.key;
      all = false;
    } else return;
    e.preventDefault();
    e.stopImmediatePropagation();
  };
  const stop = (): TypedAhead => {
    window.removeEventListener("keydown", onKey, true);
    return { ...(typed !== undefined ? { typed } : {}), ...(done ? { done } : {}) };
  };
  window.addEventListener("keydown", onKey, true);
  return { stop };
}
