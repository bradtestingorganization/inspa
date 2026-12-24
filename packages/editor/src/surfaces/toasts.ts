/**
 * Toasts (master doc › E12 Surfaces, SF-4): what just happened. Bottom left above the rail's end, never over the
 * composer. Past tense, no full stop. Each stays 5 s, its timer paused while the pointer is on the stack; three at
 * most, the oldest goes when a fourth arrives. An optional Undo runs once and closes the toast.
 *
 * `toast()` is the one way in, exported for other slices; the clock is injectable so tests never wait.
 */
import { undoRouter } from "../undo/undoRouter.js";

export const TOAST_MS = 5000;
/** V3-11 SF-4: a toast with Undo or an action stays 8 s, time to reach it. */
export const TOAST_ACTION_MS = 8000;
export const MAX_TOASTS = 3;

export interface Toast {
  id: number;
  text: string;
  undo?: () => void;
  /** One other action in place of Undo ("See changes" on a landed run, C11): runs once and closes the toast. */
  action?: ToastAction;
}

export interface ToastAction {
  label: string;
  run: () => void;
}

export interface ToastOptions {
  /** Takes back what the toast says. ⌘Z does the same, also once the toast has gone. */
  undo?: () => void;
  /** Does it again after that Undo (⌘⇧Z). */
  redo?: () => void;
  /** What it says is a step of the session, which ⌘Z knows by itself. */
  isStep?: boolean;
  action?: ToastAction;
  /** How long it stays, in ms, when not the default (DX-6: a throw-away's Undo stays 10 s). */
  ms?: number;
}

export interface ToastClock {
  now: () => number;
  setTimeout: (fn: () => void, ms: number) => unknown;
  clearTimeout: (t: unknown) => void;
}

const REAL_CLOCK: ToastClock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (t) => clearTimeout(t as ReturnType<typeof setTimeout>),
};

/** No full stop: a trailing one is dropped (an ellipsis stays). */
export function toastText(text: string): string {
  const t = text.trim();
  return t.endsWith(".") && !t.endsWith("..") ? t.slice(0, -1) : t;
}

export interface ToastQueue {
  toast: (text: string, opts?: ToastOptions) => number;
  dismiss: (id: number) => void;
  /** Runs a toast's Undo and closes it. */
  undo: (id: number) => void;
  /** Runs a toast's action and closes it. */
  act: (id: number) => void;
  /** The pointer is on the stack: every timer stops where it is. */
  pause: () => void;
  resume: () => void;
  list: () => readonly Toast[];
  subscribe: (fn: () => void) => () => void;
}

export function createToastQueue(clock: ToastClock = REAL_CLOCK): ToastQueue {
  let toasts: Toast[] = [];
  let next = 1;
  let paused = false;
  /** Per toast: the time it has left, and when its running timer started (null while paused). */
  const left = new Map<number, { ms: number; started: number | null; timer: unknown }>();
  const subs = new Set<() => void>();
  const emit = () => {
    for (const fn of subs) fn();
  };
  const arm = (id: number) => {
    const l = left.get(id);
    if (!l) return;
    l.started = clock.now();
    l.timer = clock.setTimeout(() => dismiss(id), l.ms);
  };
  const dismiss = (id: number) => {
    const l = left.get(id);
    if (l && l.started !== null) clock.clearTimeout(l.timer);
    left.delete(id);
    const before = toasts.length;
    toasts = toasts.filter((t) => t.id !== id);
    if (toasts.length !== before) emit();
  };
  return {
    toast(text, opts) {
      const id = next++;
      toasts = [...toasts, { id, text: toastText(text), ...(opts?.undo ? { undo: opts.undo } : {}), ...(opts?.action ? { action: opts.action } : {}) }];
      left.set(id, { ms: opts?.ms ?? (opts?.undo || opts?.action ? TOAST_ACTION_MS : TOAST_MS), started: null, timer: undefined });
      if (!paused) arm(id);
      while (toasts.length > MAX_TOASTS) dismiss(toasts[0]!.id);
      emit();
      return id;
    },
    dismiss,
    undo(id) {
      const t = toasts.find((x) => x.id === id);
      dismiss(id);
      t?.undo?.();
    },
    act(id) {
      const t = toasts.find((x) => x.id === id);
      dismiss(id);
      t?.action?.run();
    },
    pause() {
      if (paused) return;
      paused = true;
      const now = clock.now();
      for (const l of left.values()) {
        if (l.started === null) continue;
        clock.clearTimeout(l.timer);
        l.ms = Math.max(0, l.ms - (now - l.started));
        l.started = null;
      }
    },
    resume() {
      if (!paused) return;
      paused = false;
      for (const id of left.keys()) arm(id);
    },
    list: () => toasts,
    subscribe(fn) {
      subs.add(fn);
      return () => {
        subs.delete(fn);
      };
    },
  };
}

/** The editor's toasts: one queue per page, so any slice can call `toast()` without a store in hand. */
export const toasts = createToastQueue();

/** Shows a toast ("Option B picked", with an optional Undo or one action) and returns its id. */
export function toast(text: string, opts?: ToastOptions): number {
  if (!opts?.undo || opts.isStep) return toasts.toast(text, opts);
  const known = undoRouter.whenUndone(opts.undo, () => undefined);
  const undo = known ? opts.undo : undoRouter.add({ undo: opts.undo, ...(opts.redo ? { redo: opts.redo } : {}) });
  const id = toasts.toast(text, { ...opts, undo });
  undoRouter.whenUndone(undo, () => toasts.dismiss(id));
  return id;
}
