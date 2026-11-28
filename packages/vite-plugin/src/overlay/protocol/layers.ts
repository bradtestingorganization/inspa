/** Inspa overlay protocol: layers tree. Re-exported by `../protocol.ts`; see its header for the rules. */

import { PROTOCOL_VERSION } from "./core.js";

/**
 * One row of the layers tree (#235). `component` rows are the root elements of
 * a component instance: the stamp's component differs from the nearest stamped
 * ancestor's, or the element carries a call site (`usage`). Every other stamped
 * element is an `element` row.
 */
export interface LayerNode {
  /** Stable while the DOM node lives; use it with `inspa:select-node` / `inspa:hover-node`. */
  id: string;
  kind: "component" | "element";
  /** Readable label: the component name, or the tag plus a short text (`th "Customer"`). */
  label: string;
  /** `data-inspa-component`. */
  component: string;
  tag: string;
  src: string;
  usage?: string;
  /** First ~40 chars of the element's visible text, whitespace collapsed (#350); absent when it has none. */
  text?: string;
  /** The element is hidden (`display: none`, e.g. by the Inspector's Hide, #404); absent when it is shown. */
  hidden?: true;
  /** #1754: the selection tokens of `src` and `usage`, by location, when the page can make them (see `InspaElementInfo.tokens`). */
  tokens?: Record<string, string>;
  children: LayerNode[];
}

/** App → UI (#235): the page's layers tree, sent only to the origin that asked with `inspa:get-tree`. */
export interface TreeMessage {
  type: "inspa:tree";
  version: typeof PROTOCOL_VERSION;
  /** Top-level nodes, in document order. */
  nodes: LayerNode[];
  /** `id` of the selected element, or null. */
  selected: string | null;
  /** Multi-select (#257): ids of every selected element, when more than one is. */
  selectedIds?: string[];
  /** True when the page had more stamped elements than the overlay sends (`MAX_LAYER_NODES`). */
  truncated?: boolean;
}

/** UI → app (#235): send `inspa:tree` now and after every DOM change, to this origin. */
export interface GetTreeMessage {
  type: "inspa:get-tree";
  version: typeof PROTOCOL_VERSION;
}

/** UI → app (#235): select the tree node `id`, exactly like a click on it (scrolled into view). */
export interface SelectNodeMessage {
  type: "inspa:select-node";
  version: typeof PROTOCOL_VERSION;
  id: string;
  /** Multi-select (#257): add the node to the selection, or remove it if it is already selected (a shift-click). */
  toggle?: boolean;
}

/** UI → app (#235): outline the tree node `id` like a hover (`null` removes it). Nothing is posted back. */
export interface HoverNodeMessage {
  type: "inspa:hover-node";
  version: typeof PROTOCOL_VERSION;
  id: string | null;
}

/** This file's messages by direction: ../protocol.ts builds `OverlayToUiMessage` / `UiToOverlayMessage` from these. */
export type LayersToUiMessage = TreeMessage;
export type LayersToOverlayMessage = GetTreeMessage | SelectNodeMessage | HoverNodeMessage;
