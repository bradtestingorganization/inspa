/** The ids of the frames a run is editing now (written by Editing.tsx), so a frame header can show its spinner without the runs store. */
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";

const store = createStore<{ ids: ReadonlySet<string> }>(() => ({ ids: new Set() }));

export function setEditingFrames(ids: ReadonlySet<string>): void {
  const cur = store.getState().ids;
  if (cur.size === ids.size && [...ids].every((i) => cur.has(i))) return;
  store.setState({ ids });
}

export function useFrameEditing(frameId: string): boolean {
  return useStore(store, (s) => s.ids.has(frameId));
}
