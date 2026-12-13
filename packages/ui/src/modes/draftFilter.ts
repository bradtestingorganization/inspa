/**
 * Drafts or screens (#1935; master doc › PF-Features FR-19, audit #1782): a canvas can carry many explore sets (they
 * outlive the session, DX-12), so the drafts mode lets a person show only drafts or only real screens.
 *
 * - `all`: everything, as before.
 * - `screens`: explore drafts leave the canvas; the camera stays where it is (CS-1: nothing the person did not ask for
 *   moves the view).
 * - `drafts`: real screens stay but dim, so the drafts read first.
 *
 * The filter is view state of this window, not of the file: it is never saved and never reaches the daemon. The
 * Screens panel's filter chip (editor lane) calls `setDraftFilter`; the drafts host reads `useDraftFilter()`.
 */
import { useSyncExternalStore } from "react";

export type DraftFilter = "all" | "drafts" | "screens";
export const DRAFT_FILTERS: readonly DraftFilter[] = ["all", "drafts", "screens"];
/** The filter chip's words, in the order the chip shows them. */
export const DRAFT_FILTER_LABELS: Readonly<Record<DraftFilter, string>> = { all: "All", drafts: "Drafts", screens: "Screens" };

export const isDraftFilter = (v: unknown): v is DraftFilter => v === "all" || v === "drafts" || v === "screens";

/** How a frame shows under a filter: drawn as is, dimmed, or off the canvas. */
export type DraftFilterView = "shown" | "dim" | "hidden";

/**
 * What a filter does to one frame. `draft` is any draft (explore draft, screen draft, take, blank draft, proposal);
 * otherwise the frame is a real screen of the app. Only explore drafts leave the canvas under `screens` (the ticket's
 * scope); real screens dim under `drafts`.
 */
export function draftFilterView(filter: DraftFilter, frame: { explore: boolean; draft: boolean }): DraftFilterView {
  if (filter === "screens") return frame.explore ? "hidden" : "shown";
  if (filter === "drafts") return frame.draft || frame.explore ? "shown" : "dim";
  return "shown";
}

export interface DraftFilterStore {
  get(): DraftFilter;
  set(filter: DraftFilter): void;
  subscribe(listener: () => void): () => void;
}

export function createDraftFilterStore(initial: DraftFilter = "all"): DraftFilterStore {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    set(next) {
      if (!isDraftFilter(next) || next === value) return;
      value = next;
      for (const l of [...listeners]) l();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

/** The window's filter, shared by the Screens panel's chip and the drafts host. */
export const draftFilterStore: DraftFilterStore = createDraftFilterStore();

/** Show all, only drafts, or only screens. The hook the Screens panel's filter chip calls. */
export const setDraftFilter = (filter: DraftFilter): void => draftFilterStore.set(filter);

/**
 * The same as a window event (`detail` is the filter), for a part that can't import this module, like the host's
 * other window events (`inspa:drafts-changed`).
 */
export const DRAFT_FILTER_EVENT = "inspa:draft-filter";
if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
  window.addEventListener(DRAFT_FILTER_EVENT, (e) => {
    const filter = (e as CustomEvent<unknown>).detail;
    if (isDraftFilter(filter)) setDraftFilter(filter);
  });
}

/** The current filter, re-rendering when it changes. */
export function useDraftFilter(store: DraftFilterStore = draftFilterStore): DraftFilter {
  return useSyncExternalStore(store.subscribe, store.get, store.get);
}
