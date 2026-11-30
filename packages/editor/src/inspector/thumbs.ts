/**
 * IN-11 Used on's thumbnails (#233, P0-8 blast radius): each screen's picture is its snapshot tile, from the same
 * source the canvas draws its frames' tiles with (SH-3; the host's is the engine's `/api/canvas/shot`, what classic
 * CanvasShot showed). That source hands out a new URL after each hot reload, so the thumbnails re-shoot after an edit.
 *
 * The inspector sits outside the canvas's level-of-detail provider, so the source comes to it as a prop of
 * <Inspector> and down through this context, and each thumbnail subscribes to its own frame only: a new tile for one
 * screen re-renders that one thumbnail, never the inspector.
 */
import { createContext, useCallback, useContext, useSyncExternalStore } from "react";
import { NO_SNAPSHOTS, type SnapshotSource } from "../snapshots.js";

export const ThumbsContext = createContext<SnapshotSource>(NO_SNAPSHOTS);

/** Screen `frameId`'s latest snapshot tile, or null while it has none. */
export function useThumb(frameId: string): string | null {
  const source = useContext(ThumbsContext);
  const subscribe = useCallback((cb: () => void) => source.subscribe((id) => id === frameId && cb()), [source, frameId]);
  const read = () => source.get(frameId);
  return useSyncExternalStore(subscribe, read, read);
}
