/**
 * OV-9 text editing's state (master doc › E06 Overlay: "Double-click text to type in the live app. No handles while
 * typing."): which element's text is being typed into, or none. The overlay layer reads it to hide the selection's
 * handles and show the "Editing text" chip; `useDirectEdit` drives it from the frame's `inspa:text-*` messages.
 *
 * idle → begin(frameId, src) → idle again on commit, cancel or revert from that frame, or when the selection moves to
 * another element (a frame that never answers can't leave the canvas stuck "editing").
 *
 * Before typing begins the host looks up where the text is written (`GET /api/text`), which can take seconds on a busy
 * dev server (#1285). Meanwhile the lookup is `pending` (#1622, POL-Feel › Feedback and states): wait(frameId, src) on
 * the frame's `inspa:text-request`, settled by begin(), by settle() on a refusal or a failed read, and when the selection
 * moves. It only `shows` (the chip reads "Finding the text…") once it has run PENDING_SHOW_MS, so a quick lookup never
 * flashes.
 */
import { createStore, type StoreApi } from "zustand/vanilla";
import type { OverlayStore } from "./selection.js";

export interface TextEditing {
  frameId: string;
  src: string;
}

export interface PendingText extends TextEditing {
  /** The lookup has run longer than PENDING_SHOW_MS: the selection shows it is working. */
  shows: boolean;
}

export interface TextEditingState {
  editing: TextEditing | null;
  /** The host is looking up where this element's text is written, before typing can begin. */
  pending: PendingText | null;
  /** The frame offered `src`'s text for editing (`inspa:text-request`): the lookup starts. */
  wait(frameId: string, src: string): void;
  /** The lookup for `src` is over without typing (refused, or the read failed). Another element's changes nothing. */
  settle(frameId: string, src: string): void;
  /** Typing begins on `src` (`inspa:text-begin`); any lookup is over. */
  begin(frameId: string, src: string): void;
  /** The frame said typing is over for `src` (commit, cancel or revert). Another element's message changes nothing. */
  end(frameId: string, src: string): void;
  clear(): void;
}

export type TextEditingStore = StoreApi<TextEditingState>;

/** The chip's words while typing. The frame's overlay commits on ↵ or a click outside (Esc cancels there today). */
export const EDITING_TEXT_CHIP = "Editing text · ↵ keeps";

/** The chip's words while the host looks up where the text is written. */
export const FINDING_TEXT_CHIP = "Finding the text…";

/** A lookup shorter than this shows nothing (POL-Feel: no spinner, no flash, for quick work). */
export const PENDING_SHOW_MS = 300;

export function createTextEditingStore(overlay: OverlayStore): TextEditingStore {
  let showTimer: ReturnType<typeof setTimeout> | undefined;
  const stopTimer = () => {
    clearTimeout(showTimer);
    showTimer = undefined;
  };
  const store = createStore<TextEditingState>((set, get) => ({
    editing: null,
    pending: null,
    wait: (frameId, src) => {
      stopTimer();
      const pending: PendingText = { frameId, src, shows: false };
      set({ pending });
      showTimer = setTimeout(() => {
        showTimer = undefined;
        if (get().pending === pending) set({ pending: { ...pending, shows: true } });
      }, PENDING_SHOW_MS);
    },
    settle: (frameId, src) => {
      const p = get().pending;
      if (!p || p.frameId !== frameId || p.src !== src) return;
      stopTimer();
      set({ pending: null });
    },
    begin: (frameId, src) => {
      stopTimer();
      set({ editing: { frameId, src }, pending: null });
    },
    end: (frameId, src) => {
      const e = get().editing;
      if (e && e.frameId === frameId && e.src === src) set({ editing: null });
    },
    clear: () => {
      stopTimer();
      if (get().editing || get().pending) set({ editing: null, pending: null });
    },
  }));
  overlay.subscribe((o, prev) => {
    if (o.selection === prev.selection) return;
    const { editing, pending } = store.getState();
    const first = o.selection[0];
    const away = (t: TextEditing) => !first || first.frameId !== t.frameId || first.src !== t.src;
    if ((editing && away(editing)) || (pending && away(pending))) store.getState().clear();
  });
  return store;
}

const stores = new WeakMap<OverlayStore, TextEditingStore>();

/** The one text-editing store of an overlay store (made on first use), shared by the layer and `useDirectEdit`. */
export function textEditingOf(overlay: OverlayStore): TextEditingStore {
  let s = stores.get(overlay);
  if (!s) {
    s = createTextEditingStore(overlay);
    stores.set(overlay, s);
  }
  return s;
}
