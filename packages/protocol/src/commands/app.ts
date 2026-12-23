/**
 * Commands: facts about the user's app as a whole (cli `routes/app-viewports.ts` over core `app-viewports.ts`).
 *
 * `app.viewports` (#441, master doc › E04 Frames): the app's breakpoints, read from its Tailwind config or its CSS,
 * the size presets, and whether it has a dark mode. The frame's size chip (FR-5) lists the breakpoints then the
 * presets; its theme chip (FR-6) is shown only when `darkMode.has` is true. Project-wide: the element-scoped
 * `tokens.breakpoints` (`GET /api/breakpoints?src=`) is a different command and stays as it is.
 *
 * `app.viewports` is schemas only: `@inspa/core` exports the same shapes as TypeScript types (`AppViewports`). `app.status`
 * exports its type here (`AppStatus`).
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

/**
 * `app.status` (#1356, master doc › V3-11 Surfaces › SF-8): whether the app's dev server is up. When the dev server
 * inspa started exits (it crashed, or someone stopped `npm run dev`), inspa keeps running so the editor can say so with
 * the SF-8 error banner ("The app stopped responding on /invoices · Restart app"); Restart app is `POST /api/app/restart`.
 * The editor polls this; `managed` says whether inspa may restart it (it started it) or the person must (their terminal).
 */
export const AppStatusSchema = z.object({
  /** `running`: the dev server is up. `stopped`: its process exited, or nothing answers at its address. */
  state: z.enum(["running", "stopped"]),
  /** Whether inspa started this dev server, so Restart app can start it again. */
  managed: z.boolean(),
  /** The dev server's address (`http://localhost:5173`). */
  url: z.string(),
  /** How the process inspa started last ended, when it exited on its own: its exit code or signal, and when (ISO). */
  exit: z
    .object({
      code: z.number().int().nullable(),
      signal: z.string().nullable(),
      at: z.iso.datetime(),
    })
    .optional(),
});
/** The `app.status` answer (the CLI sends it, the editor reads it). */
export type AppStatus = z.infer<typeof AppStatusSchema>;

export const appStatusCommand = defineCommand({
  name: "app.status",
  group: "app",
  method: "GET",
  path: "/api/app/status",
  summary: "Whether the app's dev server is running or stopped (it exited, or nothing answers), and whether inspa may restart it.",
  request: NoRequestSchema,
  response: AppStatusSchema,
});

export const fileSourceCommand = defineCommand({
  name: "app.fileSource",
  group: "app",
  method: "GET",
  path: "/api/file-source",
  summary: "One source file's text (`?file=`, inside the project; never settings or dot folders), for the Code tab.",
  request: z.object({ file: z.string().min(1) }),
  response: z.object({ file: z.string(), code: z.string() }),
});

/** The app commands, for `COMMANDS`. */
export const appViewportsCommands = [appViewportsCommand, appStatusCommand, fileSourceCommand];
