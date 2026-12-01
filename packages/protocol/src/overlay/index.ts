/**
 * The postMessage protocol between the overlay (inside the user's app, usually in an iframe) and the editor (the
 * parent window), as zod schemas. The TypeScript types are inferred from the schemas, so the two never drift.
 *
 * Every message carries `version` (currently 1). A receiver must ignore messages whose `type` does not start with
 * `inspa:` or whose `version` it does not know. New optional fields may be added without a version bump; removing
 * or changing a field requires bumping `PROTOCOL_VERSION`.
 *
 * The messages are grouped in families, one file each (`./core.ts`, `./selection.ts`, …). Every family ends with
 * its `<Family>ToUiMessage` (app → editor) and `<Family>ToOverlayMessage` (editor → app) unions, and
 * `OverlayToUiMessage` / `UiToOverlayMessage` below are built from those. What each message does in the overlay is
 * documented beside the overlay's code (`packages/vite-plugin/src/overlay/protocol.ts`).
 *
 * Object schemas strip keys they do not know on `parse`, as the receivers ignore them today; use `safeParse` on
 * anything that comes from another window.
 */

import { z } from "zod";
import { A11yToOverlayMessageSchema, A11yToUiMessageSchema } from "./a11y.js";
import { AnchorsToOverlayMessageSchema, AnchorsToUiMessageSchema } from "./anchors.js";
import { AuditToOverlayMessageSchema, AuditToUiMessageSchema } from "./audit.js";
import { CanvasToOverlayMessageSchema, CanvasToUiMessageSchema } from "./canvas.js";
import { CoreToOverlayMessageSchema, CoreToUiMessageSchema } from "./core.js";
import { DrawToOverlayMessageSchema, DrawToUiMessageSchema } from "./draw.js";
import { EditsToOverlayMessageSchema, EditsToUiMessageSchema } from "./edits.js";
import { DataGapsToUiMessageSchema } from "./data-gaps.js";
import { DataWritesToOverlayMessageSchema, DataWritesToUiMessageSchema } from "./data-writes.js";
import { FrameErrorToUiMessageSchema } from "./frame-error.js";
import { LayersToOverlayMessageSchema, LayersToUiMessageSchema } from "./layers.js";
import { FidelityToOverlayMessageSchema } from "./fidelity.js";
import { PresenceToOverlayMessageSchema, PresenceToUiMessageSchema } from "./presence.js";
import { RequestsToOverlayMessageSchema, RequestsToUiMessageSchema } from "./requests.js";
import { RoutesToOverlayMessageSchema, RoutesToUiMessageSchema } from "./routes.js";
import { SelectionToOverlayMessageSchema, SelectionToUiMessageSchema } from "./selection.js";
import { LandedToOverlayMessageSchema } from "./landed.js";
import { StateRecipeToOverlayMessageSchema, StateRecipeToUiMessageSchema } from "./state-recipe.js";
import { StatesToOverlayMessageSchema } from "./states.js";
import { StylesToOverlayMessageSchema, StylesToUiMessageSchema } from "./styles.js";
import { ThemesToOverlayMessageSchema, ThemesToUiMessageSchema } from "./themes.js";
import { TokensToOverlayMessageSchema, TokensToUiMessageSchema } from "./tokens.js";

export * from "./constants.js";
export * from "./version.js";
export * from "./core.js";
export * from "./selection.js";
export * from "./routes.js";
export * from "./requests.js";
export * from "./styles.js";
export * from "./states.js";
export * from "./landed.js";
export * from "./state-recipe.js";
export * from "./fidelity.js";
export * from "./themes.js";
export * from "./a11y.js";
export * from "./edits.js";
export * from "./layers.js";
export * from "./canvas.js";
export * from "./audit.js";
export * from "./tokens.js";
export * from "./anchors.js";
export * from "./presence.js";
export * from "./draw.js";
export * from "./frame-error.js";
export * from "./data-gaps.js";
export * from "./data-writes.js";

/** Every message the overlay posts to the editor (app → UI). */
export const OverlayToUiMessageSchema = z.discriminatedUnion("type", [
  CoreToUiMessageSchema,
  SelectionToUiMessageSchema,
  RoutesToUiMessageSchema,
  RequestsToUiMessageSchema,
  StylesToUiMessageSchema,
  ThemesToUiMessageSchema,
  A11yToUiMessageSchema,
  EditsToUiMessageSchema,
  LayersToUiMessageSchema,
  CanvasToUiMessageSchema,
  AuditToUiMessageSchema,
  TokensToUiMessageSchema,
  AnchorsToUiMessageSchema,
  PresenceToUiMessageSchema,
  DrawToUiMessageSchema,
  FrameErrorToUiMessageSchema,
  DataGapsToUiMessageSchema,
  DataWritesToUiMessageSchema,
  StateRecipeToUiMessageSchema,
]);
export type OverlayToUiMessage = z.infer<typeof OverlayToUiMessageSchema>;

/** Every message the editor posts to the overlay (UI → app). */
export const UiToOverlayMessageSchema = z.discriminatedUnion("type", [
  CoreToOverlayMessageSchema,
  SelectionToOverlayMessageSchema,
  RoutesToOverlayMessageSchema,
  RequestsToOverlayMessageSchema,
  StylesToOverlayMessageSchema,
  StatesToOverlayMessageSchema,
  ThemesToOverlayMessageSchema,
  FidelityToOverlayMessageSchema,
  A11yToOverlayMessageSchema,
  EditsToOverlayMessageSchema,
  LayersToOverlayMessageSchema,
  CanvasToOverlayMessageSchema,
  AuditToOverlayMessageSchema,
  TokensToOverlayMessageSchema,
  AnchorsToOverlayMessageSchema,
  PresenceToOverlayMessageSchema,
  DrawToOverlayMessageSchema,
  StateRecipeToOverlayMessageSchema,
  DataWritesToOverlayMessageSchema,
  LandedToOverlayMessageSchema,
]);
export type UiToOverlayMessage = z.infer<typeof UiToOverlayMessageSchema>;

/** A message of either direction. A few types (`inspa:style-preview`, `inspa:check-hover`, `inspa:insert-cancel`) go both ways. */
export const InspaMessageSchema = z.union([OverlayToUiMessageSchema, UiToOverlayMessageSchema]);
export type InspaMessage = z.infer<typeof InspaMessageSchema>;
