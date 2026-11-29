/**
 * OV-11's key (master doc › E14 SY-1): L locks the selected element from agents, or unlocks it. It honours
 * `defaultPrevented` and text fields, and does nothing when the host has no `setLock` slot. The locks themselves are
 * the host's (`OverlayCommands.locks`): this hook only asks for a change and says it in the live region.
 */
import { useEffect, useSyncExternalStore } from "react";
import { isTextField } from "../keys.js";
import type { OverlayCommands } from "./commands.js";
import { lockAnnounce, lockKey } from "./locks.js";
import type { OverlayStore } from "./selection.js";

const NO_LOCKS: readonly string[] = [];
const noFeed = () => () => {};
const noLocks = () => NO_LOCKS;

/** The host's locks list, live (empty when the host feeds none). */
export function useLocks(commands: OverlayCommands): readonly string[] {
  const feed = commands.locks;
  return useSyncExternalStore(feed ? feed.subscribe : noFeed, feed ? feed.get : noLocks, feed ? feed.get : noLocks);
}

export function useLockKeys(overlay: OverlayStore, commands: OverlayCommands, locks: readonly string[], announce: (text: string) => void): void {
  useEffect(() => {
    const setLock = commands.setLock;
    if (!setLock) return;
    const onKey = (e: KeyboardEvent) => {
      if (isTextField(e.target)) return;
      const s = overlay.getState();
      const act = lockKey(e, s.selection, s.interact, locks, commands.lockKeyOf);
      if (!act) return;
      e.preventDefault();
      const name = s.selection[0]!.name;
      void Promise.all(act.srcs.map((src) => setLock(src, act.locked))).then(
        () => announce(lockAnnounce(name, act.locked)),
        () => announce(act.locked ? `Couldn't lock ${name} from agents` : `Couldn't unlock ${name}`),
      );
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [overlay, commands, locks, announce]);
}
