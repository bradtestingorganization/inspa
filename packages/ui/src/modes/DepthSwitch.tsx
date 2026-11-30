import { useSyncExternalStore, type ReactNode } from "react";
import { depthFlags, depthStore, type Depth, type DepthFlags, type DepthStore } from "./depth.js";
import { fileDepth, shipsCodeStore, type FileDepth, type ShipsCodeStore } from "./fileDepth.js";

/** The depth the open file shows; re-renders when its facts change (it is linked to a repo). */
export function useDepth(store: DepthStore = depthStore): Depth {
  return useSyncExternalStore(store.subscribe, store.get, store.get);
}

/** What the current depth shows (`depthFlags`). */
export function useDepthFlags(store: DepthStore = depthStore): Readonly<DepthFlags> {
  return depthFlags(useDepth(store));
}

/** The person's "I ship code" setting; re-renders when it changes. */
export function useShipsCode(ships: ShipsCodeStore = shipsCodeStore): boolean {
  return useSyncExternalStore(ships.subscribe, ships.get, ships.get);
}

/**
 * The open file's depth from facts (#722; Decisions › "Files, not modes"): linked to a repo (`DepthStore.repoLinked`)
 * plus the person's "I ship code".
 */
export function useFileDepth(store: DepthStore = depthStore, ships: ShipsCodeStore = shipsCodeStore): FileDepth {
  const repoLinked = useSyncExternalStore(store.subscribe, store.repoLinked, store.repoLinked);
  return fileDepth({ repoLinked, shipsCode: useShipsCode(ships) });
}

type ShowFlag = { [K in keyof DepthFlags]: DepthFlags[K] extends boolean ? K : never }[keyof DepthFlags];

/** Renders `children` only when the current depth shows `flag` (`<DepthGate flag="layers"><LayersPanel/></DepthGate>`). */
export function DepthGate({ flag, children, store }: { flag: ShowFlag; children: ReactNode; store?: DepthStore }) {
  return useDepthFlags(store)[flag] ? <>{children}</> : null;
}
