/**
 * OV-9 text editing's state (master doc › E06 Overlay: "Double-click text to type in the live app. No handles while
 * typing."): which element's text is being typed into, or none. The overlay layer reads it to hide the selection's
 * handles and show the "Editing text" chip; `useDirectEdit` drives it from the frame's `inspa:text-*` messages.
 *
 * idle → begin(frameId, src) → idle again on commit, cancel or revert from that frame, or when the selection moves to
 * another element (a frame that never answers can't leave the canvas stuck "editing").
 */
import { createStore, type StoreApi } from "zustand/vanilla";
import type { OverlayStore } from "./selection.js";

export interface TextEditing {
  frameId: string;
  src: string;
}

export interface TextEditingState {
  editing: TextEditing | null;
  begin(frameId: string, src: string): void;
  /** The frame said typing is over for `src` (commit, cancel or revert). Another element's message changes nothing. */
  end(frameId: string, src: string): void;
  clear(): void;
}

export type TextEditingStore = StoreApi<TextEditingState>;

/** The chip's words while typing. The frame's overlay commits on ↵ or a click outside (Esc cancels there today). */
export const EDITING_TEXT_CHIP = "Editing text · ↵ keeps";

export function createTextEditingStore(overlay: OverlayStore): TextEditingStore {
  const store = createStore<TextEditingState>((set, get) => ({
    editing: null,
    begin: (frameId, src) => set({ editing: { frameId, src } }),
    end: (frameId, src) => {
      const e = get().editing;
      if (e && e.frameId === frameId && e.src === src) set({ editing: null });
    },
    clear: () => {
      if (get().editing) set({ editing: null });
    },
  }));
  overlay.subscribe((o, prev) => {
    if (o.selection === prev.selection) return;
    const e = store.getState().editing;
    if (!e) return;
    const first = o.selection[0];
    if (!first || first.frameId !== e.frameId || first.src !== e.src) store.getState().clear();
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
