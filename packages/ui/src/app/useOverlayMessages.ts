import { type MutableRefObject, useEffect } from "react";
import { isOtherCanvasFrame } from "../editorHelpers.js";
import { isInspaMessage, PROTOCOL_VERSION, type UiToOverlayMessage } from "../protocol.js";
import { dispatchMessage, type MessageHandlers } from "./dispatch.js";

/**
 * The overlay's messages (#263): place which canvas frame spoke, then hand the message to the
 * features' handlers. Moved out of App.tsx (#558) with no behaviour change: it is called where the
 * effect sat, and keeps the effect's dependency list (`keepDataState`, `mirrorSelection`, `seenUrl`
 * and `syncRoute` re-subscribe the listener as they did there).
 */
export function useOverlayMessages({
  appOrigin,
  frameWindows,
  boardShownRef,
  activeRef,
  echoes,
  setActiveFrame,
  sendTo,
  setSelectedNode,
  anyFrameHandlers,
  messageHandlers,
  keepDataState,
  mirrorSelection,
  seenUrl,
  syncRoute,
}: {
  appOrigin: string | null;
  frameWindows: () => Array<Window | null>;
  /** The board is shown: a frame of the app on it is not the canvas. */
  boardShownRef: MutableRefObject<boolean>;
  /** The breakpoint frame the selection lives in. */
  activeRef: MutableRefObject<number>;
  /** Frames whose next select is our own echo. */
  echoes: MutableRefObject<Set<number>>;
  setActiveFrame: (idx: number) => void;
  sendTo: (win: Window | null | undefined, msg: UiToOverlayMessage) => void;
  setSelectedNode: (id: string | null) => void;
  /** The handlers that take a message from any canvas frame, before the active frame's filter. */
  anyFrameHandlers: MutableRefObject<MessageHandlers>;
  /** Every feature's message handlers, merged at the end of each render. */
  messageHandlers: MutableRefObject<MessageHandlers>;
  keepDataState: unknown;
  mirrorSelection: unknown;
  seenUrl: unknown;
  syncRoute: unknown;
}): void {
  useEffect(() => {
    if (!appOrigin) return;
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== appOrigin) return;
      const msg = event.data;
      if (!isInspaMessage(msg)) return;
      // Which frame spoke (#263). One frame (or a message we can't place): it's the active one.
      const wins = frameWindows();
      const idx = event.source ? wins.indexOf(event.source as Window) : -1;
      // Focused on the canvas, the canvas's other screens are the same app, in frames of their own: not this editor's.
      if (idx < 0 && event.source && isOtherCanvasFrame(event.source)) return;
      // A frame of the app on the board (the Original tile, #336): not the canvas, so its route,
      // tree and selection mustn't move the canvas.
      if (event.source && idx < 0 && boardShownRef.current) return;
      const fromActive = idx < 0 || idx === activeRef.current;
      const source = idx >= 0 ? wins[idx] : wins[activeRef.current];
      // Messages a feature takes from any frame, whichever is active (the asset drop, #314).
      if (dispatchMessage(anyFrameHandlers.current, msg, { source, idx, wins, fromActive, sender: event.source })) return;
      if (!fromActive) {
        // Another breakpoint frame: it reports its own clicks (and our echoes); the rest of
        // its chatter (tree, computed style, drags…) waits until the designer selects there.
        if (msg.type === "inspa:select") {
          if (echoes.current.delete(idx) || msg.restored) return;
          activeRef.current = idx;
          setActiveFrame(idx);
          sendTo(source, { type: "inspa:get-tree", version: PROTOCOL_VERSION });
        } else if (msg.type === "inspa:select-missing") {
          echoes.current.delete(idx);
          return;
        } else if (msg.type !== "inspa:ready" && msg.type !== "inspa:deselect" && msg.type !== "inspa:route") {
          return;
        }
      } else if (idx >= 0 && echoes.current.has(idx) && (msg.type === "inspa:select" || msg.type === "inspa:select-missing")) {
        // The active frame re-selecting what we asked it to (e.g. after the layout changed).
        echoes.current.delete(idx);
        if (msg.type === "inspa:select") setSelectedNode(typeof msg.nodeId === "string" ? msg.nodeId : null);
        return;
      }
      dispatchMessage(messageHandlers.current, msg, { source, idx, wins, fromActive, sender: event.source });
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [appOrigin, frameWindows, keepDataState, mirrorSelection, sendTo, seenUrl, syncRoute]);
}
