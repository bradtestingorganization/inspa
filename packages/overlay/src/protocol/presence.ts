/**
 * Inspa overlay protocol: live presence on previews (#739). Re-exported by `../protocol.ts`; see its header for the rules.
 *
 * The message shapes are zod schemas in `@inspa/protocol` (packages/protocol/src/overlay/presence.ts) and their types
 * are re-exported here. This file keeps what the overlay runs: the constants and the helpers.
 */

export type {
  PeerCursor,
  PeerCursorsMessage,
  PeerSelection,
  PeerSelectionsMessage,
  PointerCursor,
  PointerMessage,
  PresenceToOverlayMessage,
  PresenceToUiMessage,
  WatchPointerMessage,
} from "@inspa/protocol";
