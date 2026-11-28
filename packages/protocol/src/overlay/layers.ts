/** Overlay protocol: layers tree. */

import { z } from "zod";
import { VersionSchema } from "./version.js";

/** A layers-tree row without its children (see `LayerNode`). */
export const LayerNodeFieldsSchema = z.object({
  /** Stable while the DOM node lives; use it with `inspa:select-node` / `inspa:hover-node`. */
  id: z.string(),
  kind: z.enum(["component", "element"]),
  /** Readable label: the component name, or the tag plus a short text (`th "Customer"`). */
  label: z.string(),
  /** `data-inspa-component`. */
  component: z.string(),
  tag: z.string(),
  src: z.string(),
  usage: z.string().optional(),
  /** First ~40 chars of the element's visible text, whitespace collapsed (#350); absent when it has none. */
  text: z.string().optional(),
  /** The element is hidden (`display: none`, e.g. by the Inspector's Hide, #404); absent when it is shown. */
  hidden: z.literal(true).optional(),
  /** #1754: the selection tokens of `src` and `usage`, by location, when the page can make them (see `InspaElementInfo.tokens`). */
  tokens: z.record(z.string(), z.string()).optional(),
});

/**
 * One row of the layers tree (#235). `component` rows are the root elements of
 * a component instance: the stamp's component differs from the nearest stamped
 * ancestor's, or the element carries a call site (`usage`). Every other stamped
 * element is an `element` row.
 *
 * The one type here not wholly inferred: declaration files cannot spell a recursive schema's inferred type (tsc
 * elides it to `any`), so the fields are inferred from `LayerNodeFieldsSchema` and only `children` is written out.
 */
export interface LayerNode extends z.infer<typeof LayerNodeFieldsSchema> {
  children: LayerNode[];
}
export const LayerNodeSchema: z.ZodType<LayerNode> = LayerNodeFieldsSchema.extend({
  children: z.lazy(() => z.array(LayerNodeSchema)),
});

/** App → UI (#235): the page's layers tree, sent only to the origin that asked with `inspa:get-tree`. */
export const TreeMessageSchema = z.object({
  type: z.literal("inspa:tree"),
  version: VersionSchema,
  /** Top-level nodes, in document order. */
  nodes: z.array(LayerNodeSchema),
  /** `id` of the selected element, or null. */
  selected: z.string().nullable(),
  /** Multi-select (#257): ids of every selected element, when more than one is. */
  selectedIds: z.array(z.string()).optional(),
  /** True when the page had more stamped elements than the overlay sends (`MAX_LAYER_NODES`). */
  truncated: z.boolean().optional(),
});
export type TreeMessage = z.infer<typeof TreeMessageSchema>;

/** UI → app (#235): send `inspa:tree` now and after every DOM change, to this origin. */
export const GetTreeMessageSchema = z.object({
  type: z.literal("inspa:get-tree"),
  version: VersionSchema,
});
export type GetTreeMessage = z.infer<typeof GetTreeMessageSchema>;

/** UI → app (#235): select the tree node `id`, exactly like a click on it (scrolled into view). */
export const SelectNodeMessageSchema = z.object({
  type: z.literal("inspa:select-node"),
  version: VersionSchema,
  id: z.string(),
  /** Multi-select (#257): add the node to the selection, or remove it if it is already selected (a shift-click). */
  toggle: z.boolean().optional(),
});
export type SelectNodeMessage = z.infer<typeof SelectNodeMessageSchema>;

/** UI → app (#235): outline the tree node `id` like a hover (`null` removes it). Nothing is posted back. */
export const HoverNodeMessageSchema = z.object({
  type: z.literal("inspa:hover-node"),
  version: VersionSchema,
  id: z.string().nullable(),
});
export type HoverNodeMessage = z.infer<typeof HoverNodeMessageSchema>;

/** This family's messages by direction: `./index.ts` builds `OverlayToUiMessage` / `UiToOverlayMessage` from these. */
export const LayersToUiMessageSchema = TreeMessageSchema;
export type LayersToUiMessage = z.infer<typeof LayersToUiMessageSchema>;
export const LayersToOverlayMessageSchema = z.discriminatedUnion("type", [GetTreeMessageSchema, SelectNodeMessageSchema, HoverNodeMessageSchema]);
export type LayersToOverlayMessage = z.infer<typeof LayersToOverlayMessageSchema>;
