/**
 * The host side of OV-11, the lock mark (#561, master doc › E06 Overlay): the new editor's locks from agents, over the
 * existing agent-controls API (`GET /api/controls`, `PUT /api/controls { lock | unlock }`). It feeds the editor a
 * read-only list of lock keys (`file:line`, the server's `lockKey`, `lockKeyOf` here) and implements
 * `OverlayCommands.setLock`. Core refuses an agent edit on a locked element; nothing here enforces it.
 */
import type { OverlayCommands } from "@inspa/editor";
import { useEffect, useState } from "react";
import { type ControlsApi, lockKeyOf } from "../api/controls.js";

export interface HostLocks extends Pick<OverlayCommands, "setLock" | "locks" | "lockKeyOf"> {
  /** Ask the server again (the window came back into focus: Settings or another window may have changed them). */
  refresh(): Promise<void>;
}

const NONE: readonly string[] = [];

/** The locks commands on `api`, or none of them when the server has no agent controls. */
export function createHostLocks(api: ControlsApi): HostLocks {
  let locks: readonly string[] = NONE;
  const listeners = new Set<() => void>();
  const set = (next: readonly string[]) => {
    if (next.length === locks.length && next.every((k, i) => k === locks[i])) return;
    locks = next;
    for (const l of listeners) l();
  };
  const refresh = async () => {
    if (!api.getControls) return;
    try {
      set((await api.getControls()).locks ?? NONE);
    } catch {
      // No agent controls on this server: no locks to show.
    }
  };
  const save = api.saveControls;
  return {
    refresh,
    lockKeyOf,
    locks: {
      get: () => locks,
      subscribe: (l) => {
        listeners.add(l);
        return () => listeners.delete(l);
      },
    },
    setLock: save
      ? async (src, locked) => {
          const key = lockKeyOf(src);
          const info = await save(locked ? { lock: key } : { unlock: key });
          set(info.locks ?? NONE);
        }
      : undefined,
  };
}

/** The editor's locks for one host: read once, and again when the window comes back into focus. */
export function useHostLocks(api: ControlsApi): HostLocks {
  const [locks] = useState(() => createHostLocks(api));
  useEffect(() => {
    void locks.refresh();
    const onFocus = () => void locks.refresh();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [locks]);
  return locks;
}
