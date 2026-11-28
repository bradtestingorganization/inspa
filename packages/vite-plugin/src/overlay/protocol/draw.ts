/** Inspa overlay protocol: Draw on the page (#734). Re-exported by `../protocol.ts`; see its header for the rules. */

import { PROTOCOL_VERSION } from "./core.js";

/** One visible stamped element (#734), for hit-testing drawn marks: its viewport rect in CSS px. */
export interface MarkBox {
  src: string;
  tag: string;
  component?: string;
  usage?: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

/** UI → app (#734): send `inspa:boxes` (answered to this origin only). */
export interface GetBoxesMessage {
  type: "inspa:get-boxes";
  version: typeof PROTOCOL_VERSION;
  requestId: string;
}

/** App → UI (#734): the page's visible stamped elements, document order (outer before inner). */
export interface BoxesMessage {
  type: "inspa:boxes";
  version: typeof PROTOCOL_VERSION;
  requestId: string;
  scrollX: number;
  scrollY: number;
  /** The frame's viewport size in CSS px. */
  width: number;
  height: number;
  boxes: MarkBox[];
  /** True when the page had more visible stamped elements than the overlay sends. */
  truncated?: boolean;
}

/** This file's messages by direction: ../protocol.ts builds `OverlayToUiMessage` / `UiToOverlayMessage` from these. */
export type DrawToUiMessage = BoxesMessage;
export type DrawToOverlayMessage = GetBoxesMessage;
