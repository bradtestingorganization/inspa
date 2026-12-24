/**
 * OV-11 on a whole frame (#561; master doc › E04 Frames, FR-11's "Lock from agents" row, and E06 OV-11): the frame
 * menu locks the page from agents, through the same host lock path L uses (`OverlayCommands.setLock`,
 * `/api/controls`). A lock covers what is inside, so it goes on the page's own component (`OverlayCommands.pageSrc`),
 * never on the shell every page has. When the host doesn't know it, on the first element the frame's page stamps
 * (`inspa:page-srcs` lists them in document order). Core refuses an agent edit on a locked element; nothing here
 * enforces it.
 */
import { useContext, useMemo } from "react";
import { useStore } from "zustand";
import { createStore, type StoreApi } from "zustand/vanilla";
import type { Frame } from "../doc.js";
import type { FrameCommands } from "../frames/commands.js";
import { useViewApi } from "../stores.js";
import { toast } from "../surfaces/toasts.js";
import { type OverlayCommands, useOverlayCommands } from "./commands.js";
import { isLocked, lockAnnounce } from "./locks.js";
import { OverlayContext, type OverlayStore } from "./selection.js";
import { useLocks } from "./useLockKeys.js";

type Srcs = Readonly<Record<string, readonly string[]>>;

/** The page's root element: its first, which is the shell every page has; null before the page has said. */
export function frameRootSrc(srcs: Srcs, frameId: string): string | null {
  return srcs[frameId]?.[0] ?? null;
}

/** The lock that covers the whole page, of those the menu can set: on its component `page`, or on its root element. */
function lockOn(srcs: Srcs, frameId: string, page: string | null, locks: readonly string[], keyOf?: (src: string) => string): string | null {
  return [page, frameRootSrc(srcs, frameId)].find((s) => !!s && isLocked(locks, s, keyOf)) ?? null;
}

/** Whether frame `frameId`'s page is locked from agents now. */
export function frameLocked(srcs: Srcs, frameId: string, page: string | null, locks: readonly string[], keyOf?: (src: string) => string): boolean {
  return lockOn(srcs, frameId, page, locks, keyOf) !== null;
}

/** What the toast says when the page of the frame didn't load. */
export function noRootAnnounce(frameName: string): string {
  return `${frameName} didn't load, so it isn't locked. Open it and try again`;
}

/** How long a page that isn't running gets to load. */
const LOAD_MS = 15_000;

function until(store: OverlayStore, ready: (srcs: Srcs) => boolean, ms: number): Promise<void> {
  if (ready(store.getState().srcs)) return Promise.resolve();
  return new Promise((done) => {
    const end = () => {
      off();
      clearTimeout(timer);
      done();
    };
    const off = store.subscribe((s) => ready(s.srcs) && end());
    const timer = setTimeout(end, ms);
  });
}

/**
 * Toggles frame `frameId`'s root lock: locks it when it's unlocked, else unlocks it, then says so. Resolves to the new
 * state, or null when there is nothing to lock (the page didn't load, or no host lock path). A page that is only a
 * picture now (the canvas is zoomed out) is started first with `run`, when its root has to be read from it.
 */
export async function toggleFrameLock(
  store: OverlayStore,
  commands: Pick<OverlayCommands, "setLock" | "locks" | "lockKeyOf">,
  frameId: string,
  frameName: string,
  page: string | null = null,
  run?: () => void,
): Promise<boolean | null> {
  if (!commands.setLock) return null;
  if (!page && run && !store.getState().srcs[frameId]?.length) {
    run();
    await until(store, (s) => !!s[frameId]?.length, LOAD_MS);
  }
  const { srcs } = store.getState();
  const held = lockOn(srcs, frameId, page, commands.locks?.get() ?? [], commands.lockKeyOf);
  const root = held ?? page ?? frameRootSrc(srcs, frameId);
  if (!root) {
    toast(noRootAnnounce(frameName));
    return null;
  }
  const locked = !held;
  try {
    await commands.setLock(root, locked);
  } catch {
    toast(locked ? `Couldn't lock ${frameName} from agents` : `Couldn't unlock ${frameName}`);
    return null;
  }
  // The shell is every page's, and so is a lock on it.
  toast(lockAnnounce(root === page ? frameName : "Every page", locked));
  return locked;
}

/** Read when no overlay store is provided (a frame menu mounted alone, in tests): no page has reported. */
const NO_PAGES: StoreApi<{ srcs: Srcs }> = createStore(() => ({ srcs: {} as Srcs }));

/**
 * The frame menu's lock (FR-11): `commands` with `lockFromAgents` filled from the overlay's lock path when the host
 * left that slot out, and whether frame `frameId`'s root is locked now (the row then reads "Unlock from agents").
 */
export function useFrameLock(
  commands: FrameCommands,
  { id: frameId, name: frameName, route }: Pick<Frame, "id" | "name" | "route">,
): { commands: FrameCommands; locked: boolean } {
  const overlay = useOverlayCommands();
  const store = useContext(OverlayContext);
  const view = useViewApi();
  const locks = useLocks(overlay);
  const srcs = useStore((store ?? NO_PAGES) as StoreApi<{ srcs: Srcs }>, (s) => s.srcs);
  const page = overlay.pageSrc?.(route) ?? null;
  const locked = frameLocked(srcs, frameId, page, locks, overlay.lockKeyOf);
  const merged = useMemo<FrameCommands>(() => {
    if (commands.lockFromAgents || !store || !overlay.setLock) return commands;
    return {
      ...commands,
      lockFromAgents: (id: string) =>
        void toggleFrameLock(store, overlay, id, id === frameId ? frameName : id, id === frameId ? page : null, () => view.getState().select(id)),
    };
  }, [commands, store, overlay, view, frameId, frameName, page]);
  return { commands: merged, locked };
}
