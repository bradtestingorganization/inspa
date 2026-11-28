/** Inspa overlay protocol: live presence on previews (#739). Re-exported by `../protocol.ts`; see its header for the rules. */

import { PROTOCOL_VERSION } from "./core.js";

/** A cursor on the page (#739): page coordinates, and the stamped element under it when there is one. */
export interface PointerCursor {
  x: number;
  y: number;
  /** `src` + index among the elements with that src (document order) + position in its box, 0..1. */
  anchor?: { src: string; n: number; fx: number; fy: number };
}

/** UI → app (#739): post `inspa:pointer` to this origin while the pointer moves (`on: false` stops). */
export interface WatchPointerMessage {
  type: "inspa:watch-pointer";
  version: typeof PROTOCOL_VERSION;
  on: boolean;
}

/** App → UI (#739): where the pointer is on the page; `null` when it left the page. */
export interface PointerMessage {
  type: "inspa:pointer";
  version: typeof PROTOCOL_VERSION;
  cursor: PointerCursor | null;
}

/** Someone else's cursor (#739). */
export interface PeerCursor extends PointerCursor {
  id: string;
  name: string;
  color: string;
}

/** UI → app (#739): draw these people's cursors (replaces the previous list; `[]` clears). */
export interface PeerCursorsMessage {
  type: "inspa:peer-cursors";
  version: typeof PROTOCOL_VERSION;
  cursors: PeerCursor[];
}

/** This file's messages by direction: ../protocol.ts builds `OverlayToUiMessage` / `UiToOverlayMessage` from these. */
export type PresenceToUiMessage = PointerMessage;
export type PresenceToOverlayMessage = WatchPointerMessage | PeerCursorsMessage;
