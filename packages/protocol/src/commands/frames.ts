/**
 * Commands: frame status (FR-8, #442; master doc › Canvas screens › E04 Frames › FR-8 Frame status), cli
 * `frame-status-api.ts` over `frame-status.ts`.
 *
 * - `GET /api/frames/status`: the state the `frames.status.changed` and `project.build.changed` events left, for an
 *   editor that connects after them (the event socket replays only to a client that resumes). Frames not listed are
 *   `live`.
 * - `POST /api/frames/status`: the editor reports what a frame's page did. `crashed` relays the overlay's
 *   `inspa:frame-error` with the frame it came from; `live` says the frame loaded again after a crash. The daemon
 *   publishes `frames.status.changed` when that changes the frame's status and answers with the status it now has
 *   (which stays `sign-in` or `snapshot` when the daemon set one: those are its own to clear). 400 a body the schema
 *   refuses, 404 a frame that is not one of the canvas's screens, 413 too large.
 *
 * Schemas only, no exported types: `@inspa/protocol`'s `frame-status.ts` exports the types.
 */

import { z } from "zod";
import { FrameStatusReportSchema, FrameStatusSchema, FramesStatusSchema } from "../frame-status.js";
import { defineCommand, NoRequestSchema } from "./command.js";

export const frameStatusCommand = defineCommand({
  name: "canvas.frame-status",
  group: "canvas",
  method: "GET",
  path: "/api/frames/status",
  summary: "Every frame's status that is not live (crashed, sign-in, snapshot) and the project's build, as the events left them.",
  request: NoRequestSchema,
  response: FramesStatusSchema,
});

export const frameStatusReportCommand = defineCommand({
  name: "canvas.frame-status.report",
  group: "canvas",
  method: "POST",
  path: "/api/frames/status",
  summary: "The editor reports a frame's page crashed (the overlay's inspa:frame-error) or is live again; answers the frame's status now.",
  request: FrameStatusReportSchema,
  response: z.object({ ok: z.literal(true), frameId: z.string(), status: FrameStatusSchema }),
});

/** The frame status commands, for `COMMANDS`. */
export const frameStatusCommands = [frameStatusCommand, frameStatusReportCommand];
