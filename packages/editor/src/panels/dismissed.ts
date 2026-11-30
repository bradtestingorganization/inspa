/**
 * Dismissed Checks findings (master doc › E08 Panels, PN-8; founder, 30 Nov): "Dismiss (×) hides a finding for this
 * project and takes it off the badge; Show dismissed at the end of the list brings it back". A finding is named by its
 * row id (`kind|src|prop`, stable across reloads), and the dismissed ids are kept per project in this browser, so they
 * stay dismissed after a reload. Dismissing writes no code. Storage can be missing or throw (a private window,
 * blocked site data): then dismissals last for this window only. One editor per window.
 */
import { useEffect } from "react";
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";
import { useSession } from "../stores.js";

const KEY = "inspa.editor.checks-dismissed:";

type Storage = Pick<globalThis.Storage, "getItem" | "setItem" | "removeItem">;

function storage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

/** The ids dismissed in `project`, or none (no project, nothing stored, storage blocked or a bad value). */
export function readDismissed(project: string | null, store: Storage | null = storage()): string[] {
  if (!project || !store) return [];
  try {
    const v = JSON.parse(store.getItem(KEY + project) ?? "[]") as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

export function writeDismissed(project: string | null, ids: readonly string[], store: Storage | null = storage()): void {
  if (!project || !store) return;
  try {
    if (ids.length) store.setItem(KEY + project, JSON.stringify(ids));
    else store.removeItem(KEY + project);
  } catch {
    // Not remembered; the dismissal still holds for this window.
  }
}

export interface DismissedChecks {
  project: string | null;
  ids: ReadonlySet<string>;
  /** Read the project's dismissed ids (on open, and when the project changes). */
  open: (project: string | null) => void;
  dismiss: (id: string) => void;
  restore: (id: string) => void;
}

export function createDismissedStore(store: () => Storage | null = storage) {
  return createStore<DismissedChecks>((set, get) => {
    const save = (ids: ReadonlySet<string>) => {
      set({ ids });
      writeDismissed(get().project, [...ids], store());
    };
    return {
      project: null,
      ids: new Set(),
      open: (project) => {
        if (project === get().project) return;
        set({ project, ids: new Set(readDismissed(project, store())) });
      },
      dismiss: (id) => {
        if (get().ids.has(id)) return;
        save(new Set([...get().ids, id]));
      },
      restore: (id) => {
        if (!get().ids.has(id)) return;
        const next = new Set(get().ids);
        next.delete(id);
        save(next);
      },
    };
  });
}

export const dismissedChecks = createDismissedStore();

/** The open project's dismissed ids, loaded from this browser when the project is known or changes. */
export function useDismissed(): ReadonlySet<string> {
  const project = useSession((s) => s.project);
  useEffect(() => dismissedChecks.getState().open(project), [project]);
  return useStore(dismissedChecks, (s) => s.ids);
}

/** The rows still listed and counted: every one not dismissed. */
export function activeRows<T extends { id: string }>(rows: readonly T[], dismissed: ReadonlySet<string>): T[] {
  return rows.filter((r) => !dismissed.has(r.id));
}
