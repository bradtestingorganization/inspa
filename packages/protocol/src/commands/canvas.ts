/**
 * Commands: the canvas. A screen's screenshot, shown until its live frame has loaded (cli `canvas-shot-api.ts`).
 * Shots are kept on disk keyed by the request and the project's source, so the answer carries an ETag and a
 * repeat with `If-None-Match` is a 304.
 */

import { z } from "zod";
import { defineCommand } from "./command.js";
import { intParam, PngImageSchema } from "./shapes.js";

/** The smallest and largest side of a shot, in CSS px. */
export const CANVAS_SHOT_MIN_SIDE = 100;
export const CANVAS_SHOT_MAX_SIDE = 4000;

export const canvasShotCommand = defineCommand({
  name: "canvas.shot",
  group: "canvas",
  method: "GET",
  path: "/api/canvas/shot",
  summary:
    "One viewport-sized PNG of a screen. 400 bad query, 204 no body `cache=only` and not shot yet (it is shot later), 409 `branch=main` while Compare with main is off, 503 no screenshot browser.",
  request: z.object({
    /** The screen's path, resolved against the app's URL (never leaves its origin). Default `/`. */
    route: z
      .string()
      .regex(/^\/(?!\/)/)
      .optional(),
    w: intParam(CANVAS_SHOT_MIN_SIDE, CANVAS_SHOT_MAX_SIDE),
    h: intParam(CANVAS_SHOT_MIN_SIDE, CANVAS_SHOT_MAX_SIDE),
    /** A theme id, forced in the page the way the canvas forces it in a frame. */
    theme: z
      .string()
      .regex(/^[A-Za-z0-9_-]{1,64}$/)
      .optional(),
    /** The viewer's colour scheme, so a screen on the System theme looks as it does live. */
    scheme: z.enum(["light", "dark"]).optional(),
    /** Shoot the base branch's app (the Compare with main server). */
    branch: z.literal("main").optional(),
    /** The UI's cache key (its reload count): a hot reload bumps it. */
    v: z.string().optional(),
    /** Answer from the cache or not at all (a 204 with no body). */
    cache: z.literal("only").optional(),
  }),
  response: PngImageSchema,
});

export const canvasCommands = [canvasShotCommand] as const;
