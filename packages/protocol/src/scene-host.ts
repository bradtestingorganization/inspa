/**
 * The draft host's postMessage protocol (master doc › E16, DR-7): one sandboxed iframe per draft loads its renderer
 * once; the editor sends the scene once (`init`) and every later change as a `patch` of scene ops. No file, no HMR,
 * no remount. Messages carry `host: 1` (this protocol's version, separate from the overlay's) and their `type`
 * starts with `inspa:draft-`; a receiver ignores anything else, or a version it doesn't know.
 */
import { z } from "zod";
import { SceneJsonSchema, SceneOpSchema } from "./scene.js";

export const DRAFT_HOST_VERSION = 1;
const v = z.literal(DRAFT_HOST_VERSION);

/** Editor → host: the whole scene, once, and the selection to show. */
export const DraftInitMessageSchema = z.object({
  type: z.literal("inspa:draft-init"),
  host: v,
  scene: SceneJsonSchema,
  selection: z.array(z.string()).default([]),
  /** The project's design tokens as CSS custom properties (`--color-accent`: "#2b59ff"), which the host sets on its root. */
  tokens: z.record(z.string(), z.string()).optional(),
});
/** Editor → host: scene ops in order. `seq` counts patches from 1; the host answers `applied` with the last it took. */
export const DraftPatchMessageSchema = z.object({
  type: z.literal("inspa:draft-patch"),
  host: v,
  seq: z.number().int().positive(),
  ops: z.array(SceneOpSchema),
});
/** Editor → host: which layers to outline. The selection lives in the editor; the host only draws it. */
export const DraftSelectMessageSchema = z.object({
  type: z.literal("inspa:draft-select"),
  host: v,
  ids: z.array(z.string()),
});
export const DraftToHostMessageSchema = z.discriminatedUnion("type", [
  DraftInitMessageSchema,
  DraftPatchMessageSchema,
  DraftSelectMessageSchema,
]);
export type DraftToHostMessage = z.infer<typeof DraftToHostMessageSchema>;

/** Host → editor: the renderer loaded and waits for `init`. */
export const DraftReadyMessageSchema = z.object({ type: z.literal("inspa:draft-ready"), host: v });
/** Host → editor: patches up to `seq` are drawn. `error` names the first op that was refused (the rest were skipped). */
export const DraftAppliedMessageSchema = z.object({
  type: z.literal("inspa:draft-applied"),
  host: v,
  seq: z.number().int().nonnegative(),
  error: z.string().optional(),
});
/** Host → editor: a layer was clicked inside the draft. */
export const DraftPickMessageSchema = z.object({
  type: z.literal("inspa:draft-pick"),
  host: v,
  id: z.string().nullable(),
  additive: z.boolean().optional(),
});
export const DraftToEditorMessageSchema = z.discriminatedUnion("type", [
  DraftReadyMessageSchema,
  DraftAppliedMessageSchema,
  DraftPickMessageSchema,
]);
export type DraftToEditorMessage = z.infer<typeof DraftToEditorMessageSchema>;
