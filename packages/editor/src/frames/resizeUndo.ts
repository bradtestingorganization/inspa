/**
 * A frame's resize as one undo step (FR-1; master doc › E04 Frames, "drag the right or bottom edge to resize the
 * viewport (a toast says "Resized to W × H", with Undo)"). The last resize is kept here; its toast's Undo and ⌘Z both
 * put the old size back while it is still the frame's size (nothing resized it again since). ⌘Z is taken first
 * (capture) and stopped there only then, so the same press never also undoes a change to the code.
 */
import { isTextField } from "../keys.js";
import { toast } from "../surfaces/toasts.js";

export interface ResizeStep {
  id: string;
  from: { w: number; h: number };
  to: { w: number; h: number };
}

interface Held extends ResizeStep {
  resize: (id: string, w: number, h: number) => void;
  /** The frame's size now, or null when it is gone. */
  size: () => { w: number; h: number } | null;
  toast: number;
}

let last: Held | null = null;

/** The toast's words: "Resized to 1024 × 800". */
export function resizedText(w: number, h: number): string {
  return `Resized to ${Math.round(w)} × ${Math.round(h)}`;
}

/** Whether `step` is still the frame's last change: its size is the one the resize set. */
export function stillPending(step: ResizeStep, now: { w: number; h: number } | null): boolean {
  return !!now && now.w === step.to.w && now.h === step.to.h;
}

/** Undoes the last resize if it is still the frame's size; true when it did. */
export function undoResize(): boolean {
  const step = last;
  last = null;
  if (!step || !stillPending(step, step.size())) return false;
  step.resize(step.id, step.from.w, step.from.h);
  return true;
}

/** Records a resize the person just made, and says so in a toast with Undo. */
export function resized(step: ResizeStep, resize: Held["resize"], size: Held["size"]): void {
  const held: Held = { ...step, resize, size, toast: 0 };
  last = held;
  held.toast = toast(resizedText(step.to.w, step.to.h), {
    undo: () => {
      if (last === held) undoResize();
    },
  });
}

/** Forgets the last resize (tests). */
export function clearResize(): void {
  last = null;
}

let users = 0;
let off: (() => void) | null = null;

/** ⌘Z for the last resize, one listener however many frames use it; returns the release. */
export function listenResizeUndo(): () => void {
  if (users++ === 0) {
    const onKey = (e: KeyboardEvent) => {
      if (e.code !== "KeyZ" || !(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey || e.defaultPrevented) return;
      if (isTextField(e.target) || !last || !stillPending(last, last.size())) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      undoResize();
    };
    window.addEventListener("keydown", onKey, true);
    off = () => window.removeEventListener("keydown", onKey, true);
  }
  return () => {
    if (--users === 0) {
      off?.();
      off = null;
    }
  };
}
