/** Overlay protocol: theme detection and forcing. */

import { z } from "zod";
import { VersionSchema } from "./version.js";

/** Where a theme attribute or class goes (#289). */
export const ThemeTargetSchema = z.enum(["html", "body"]);
export type ThemeTarget = z.infer<typeof ThemeTargetSchema>;

/** One way the app switches themes (#289), with the values its stylesheets use. */
export const ThemeMechanismSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("media"), values: z.array(z.string()) }),
  z.object({ kind: z.literal("attribute"), name: z.string(), target: ThemeTargetSchema, values: z.array(z.string()) }),
  z.object({ kind: z.literal("class"), target: ThemeTargetSchema, values: z.array(z.string()) }),
]);
export type ThemeMechanism = z.infer<typeof ThemeMechanismSchema>;

/** App → UI (#289): how the app themes itself, and what's forced. */
export const ThemesMessageSchema = z.object({
  type: z.literal("inspa:themes"),
  version: VersionSchema,
  mechanisms: z.array(ThemeMechanismSchema),
  /** Themes to offer, `light` first; empty when the app has no theme mechanism. */
  themes: z.array(z.string()),
  /** The theme the overlay is forcing, or null (the system theme). */
  forced: z.string().nullable(),
  /**
   * The theme the page shows (the forced one, else the app's own: its theme attribute/class, else the scheme its
   * media rules see); null when it has no theme mechanism. Older overlays leave it out.
   */
  current: z.string().nullable().optional(),
  /** The person used the app's own switch while another theme was forced: `current` is what they picked. */
  picked: z.boolean().optional(),
  /** Each custom property's value as currently rendered (`--color-surface` → `#16181d`). */
  properties: z.record(z.string(), z.string()),
});
export type ThemesMessage = z.infer<typeof ThemesMessageSchema>;

/** UI → app (#289): force a theme in the canvas (one of `inspa:themes`' list), or `null` for the system theme. */
export const ForceThemeMessageSchema = z.object({
  type: z.literal("inspa:force-theme"),
  version: VersionSchema,
  theme: z.string().nullable(),
});
export type ForceThemeMessage = z.infer<typeof ForceThemeMessageSchema>;

/** This family's messages by direction: `./index.ts` builds `OverlayToUiMessage` / `UiToOverlayMessage` from these. */
export const ThemesToUiMessageSchema = ThemesMessageSchema;
export type ThemesToUiMessage = z.infer<typeof ThemesToUiMessageSchema>;
export const ThemesToOverlayMessageSchema = ForceThemeMessageSchema;
export type ThemesToOverlayMessage = z.infer<typeof ThemesToOverlayMessageSchema>;
