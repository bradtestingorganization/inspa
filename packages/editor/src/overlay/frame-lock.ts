/**
 * OV-11 on a whole frame (#561; master doc › E04 Frames, FR-11's "Lock from agents" row, and E06 OV-11): the frame
 * menu locks the frame's root element from agents, through the same host lock path L uses (`OverlayCommands.setLock`,
 * `/api/controls`). The root is the first element the frame's page stamps (`inspa:page-srcs` lists them in document
 * order, so the outermost comes first). Core refuses an agent edit on a locked element; nothing here enforces it.
 *
 * The polite live region is the overlay layer's own: it registers itself here per overlay store, so the frame menu
 * (outside the layer) says "Invoices locked from agents" in the same place L does.
 */
import { useContext, useMemo } from "react";
import { useStore } from "zustand";
import { createStore, type StoreApi } from "zustand/vanilla";
import type { FrameCommands } from "../frames/commands.js";
import { type OverlayCommands, useOverlayCommands } from "./commands.js";
import { isLocked, lockAnnounce } from "./locks.js";
import { OverlayContext, type OverlayStore } from "./selection.js";
import { useLocks } from "./useLockKeys.js";

/** The frame's root element: the first `data-inspa-src` its page reported, or null before the page has said. */
export function frameRootSrc(srcs: Readonly<Record<string, readonly string[]>>, frameId: string): string | null {
  return srcs[frameId]?.[0] ?? null;
}

/** Whether frame `frameId`'s root is locked from agents now. */
export function frameLocked(
  srcs: Readonly<Record<string, readonly string[]>>,
  frameId: string,
  locks: readonly string[],
  keyOf?: (src: string) => string,
): boolean {
  const root = frameRootSrc(srcs, frameId);
  return !!root && isLocked(locks, root, keyOf);
}

/** What the live region says when the frame has no page to lock yet. */
export function noRootAnnounce(frameName: string): string {
  return `${frameName} has no page to lock yet`;
}

const announcers = new WeakMap<OverlayStore, (text: string) => void>();

/** The overlay layer's live region for `store` (one per editor). Returns the unregister. */
export function registerLockAnnouncer(store: OverlayStore, say: (text: string) => void): () => void {
  announcers.set(store, say);
  return () => {
    if (announcers.get(store) === say) announcers.delete(store);
  };
}

/**
 * Toggles frame `frameId`'s root lock: locks it when it's unlocked, else unlocks it, then says so. Resolves to the new
 * state, or null when there is nothing to lock (no page yet, or no host lock path).
 */
export async function toggleFrameLock(
  store: OverlayStore,
  commands: Pick<OverlayCommands, "setLock" | "locks" | "lockKeyOf">,
  frameId: string,
  frameName: string,
): Promise<boolean | null> {
  const say = (text: string) => announcers.get(store)?.(text);
  const root = frameRootSrc(store.getState().srcs, frameId);
  if (!commands.setLock) return null;
  if (!root) {
    say(noRootAnnounce(frameName));
    return null;
  }
  const locked = !isLocked(commands.locks?.get() ?? [], root, commands.lockKeyOf);
  try {
    await commands.setLock(root, locked);
  } catch {
    say(locked ? `Couldn't lock ${frameName} from agents` : `Couldn't unlock ${frameName}`);
    return null;
  }
  say(lockAnnounce(frameName, locked));
  return locked;
}

type Srcs = Readonly<Record<string, readonly string[]>>;
/** Read when no overlay store is provided (a frame menu mounted alone, in tests): no page has reported. */
const NO_PAGES: StoreApi<{ srcs: Srcs }> = createStore(() => ({ srcs: {} as Srcs }));

/**
 * The frame menu's lock (FR-11): `commands` with `lockFromAgents` filled from the overlay's lock path when the host
 * left that slot out, and whether frame `frameId`'s root is locked now (the row then reads "Unlock from agents").
 */
export function useFrameLock(commands: FrameCommands, frameId: string, frameName: string): { commands: FrameCommands; locked: boolean } {
  const overlay = useOverlayCommands();
  const store = useContext(OverlayContext);
  const locks = useLocks(overlay);
  const srcs = useStore((store ?? NO_PAGES) as StoreApi<{ srcs: Srcs }>, (s) => s.srcs);
  const locked = frameLocked(srcs, frameId, locks, overlay.lockKeyOf);
  const merged = useMemo<FrameCommands>(() => {
    if (commands.lockFromAgents || !store || !overlay.setLock) return commands;
    return {
      ...commands,
      lockFromAgents: (id: string) => void toggleFrameLock(store, overlay, id, id === frameId ? frameName : id),
    };
  }, [commands, store, overlay, frameId, frameName]);
  return { commands: merged, locked };
}
