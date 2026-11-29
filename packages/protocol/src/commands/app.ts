/**
 * Commands: facts about the user's app as a whole (cli `routes/app-viewports.ts` over core `app-viewports.ts`).
 *
 * `app.viewports` (#441, master doc › E04 Frames): the app's breakpoints, read from its Tailwind config or its CSS,
 * the size presets, and whether it has a dark mode. The frame's size chip (FR-5) lists the breakpoints then the
 * presets; its theme chip (FR-6) is shown only when `darkMode.has` is true. Project-wide: the element-scoped
 * `tokens.breakpoints` (`GET /api/breakpoints?src=`) is a different command and stays as it is.
 *
 * Schemas only, no exported types: `@inspa/core` exports the same shapes as TypeScript types (`AppViewports`).
 */

import { z } from "zod";
import { defineCommand, NoRequestSchema } from "./command.js";

/** One breakpoint of the app, deduped by width; the most trusted source is kept (config, then theme, token, media). */
export const AppBreakpointSchema = z.object({
  /** The screen's name (`md`, `tablet`); a plain `@media` query has none. */
  name: z.string().min(1).optional(),
  /** In CSS px (`em`/`rem` × 16), rounded. */
  width: z.number().int().positive(),
  /** Tailwind v3 config `screens`, Tailwind v4 `@theme --breakpoint-*` (or its defaults), a `@media` width, or a `--breakpoint-*` property. */
  source: z.enum(["tailwind-config", "tailwind-theme", "css-media", "css-token"]),
  /** Root-relative file it was read from. */
  file: z.string(),
});

/** A size the chip offers after the app's breakpoints: Phone 390, Tablet 834, Desktop 1440. */
export const AppViewportPresetSchema = z.object({ name: z.string().min(1), width: z.number().int().positive() });

/** Whether the app has a dark mode and what turns it on. `has: false`: no theme chip. */
export const AppDarkModeSchema = z.object({
  has: z.boolean(),
  /** `.dark` on an ancestor, a `[data-theme="dark"]`-style attribute, or `prefers-color-scheme`. */
  mechanism: z.enum(["class", "attribute", "media"]).optional(),
  /** `.dark`, `[data-theme="dark"]`, `(prefers-color-scheme: dark)`. */
  selector: z.string().optional(),
  /** Root-relative file that said so. */
  file: z.string().optional(),
});

export const AppViewportsSchema = z.object({
  /** Sorted by width. */
  breakpoints: z.array(AppBreakpointSchema),
  presets: z.array(AppViewportPresetSchema),
  darkMode: AppDarkModeSchema,
});

export const appViewportsCommand = defineCommand({
  name: "app.viewports",
  group: "app",
  method: "GET",
  path: "/api/app/viewports",
  summary: "The app's breakpoints (Tailwind config or CSS), the size presets, and whether it has a dark mode, for the size and theme chips.",
  request: NoRequestSchema,
  response: AppViewportsSchema,
});

/** The app commands, for `COMMANDS`. */
export const appViewportsCommands = [appViewportsCommand];
