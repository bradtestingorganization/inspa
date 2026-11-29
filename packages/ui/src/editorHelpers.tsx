import type { ReactNode } from "react";
import { currentLiveCheck, showScreenCheck } from "./designCheckBus.js";
import { groupKey } from "./design.js";
import { type LayerNode, PROTOCOL_VERSION, type UiToOverlayMessage } from "./protocol.js";
import type { CanvasMode } from "./shell/CanvasArea.js";

/** The System tab's health summary: open the screen's design check (its chip's popover, values outlined on the page). */
export function openScreenCheck(): void {
  const check = currentLiveCheck();
  if (check) showScreenCheck(check);
}

export function modeMessage(mode: CanvasMode): UiToOverlayMessage {
  // Plain `on` for Select/Interact so older overlays understand it; `design` falls back to edit there.
  return mode === "design"
    ? { type: "inspa:mode", version: PROTOCOL_VERSION, on: true, mode: "design" }
    : { type: "inspa:mode", version: PROTOCOL_VERSION, on: mode === "edit" };
}

/** A frame of one of the canvas's screens (the canvas stays under a focused screen's editor), other than the editor's own. */
export function isOtherCanvasFrame(source: MessageEventSource): boolean {
  if (typeof document === "undefined") return false;
  for (const f of document.querySelectorAll<HTMLIFrameElement>(".ip-home iframe")) {
    if (f.contentWindow === source) return true;
  }
  return false;
}

export function originOf(url: string): string | null {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

/** Renders what a ref holds when it renders: a part of the tree built after the JSX that places it. */
export function RefSlot({ slot }: { slot: { current: ReactNode } }) {
  return <>{slot.current}</>;
}

/** Is this element hidden: the fresher state the Inspector knows (`fresh`), else the layer tree's. */
export function hiddenIn(el: { src: string; usage?: string }, fresh: ReadonlyMap<string, boolean>, nodes: readonly LayerNode[] | null): boolean {
  const key = groupKey(el);
  const o = fresh.get(key);
  if (o !== undefined) return o;
  const find = (list: readonly LayerNode[]): LayerNode | undefined => {
    for (const n of list) {
      if (groupKey(n) === key) return n;
      const sub = find(n.children);
      if (sub) return sub;
    }
    return undefined;
  };
  return !!(nodes && find(nodes)?.hidden);
}
