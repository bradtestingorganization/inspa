/**
 * Commands: frame snapshots and the live-frame lease (#439, SH-3 Level of detail; cli `frame-snapshots.ts`, over the
 * canvas shots of `canvas-shot-api.ts`). The schemas themselves are in `../frame-snapshots.ts`.
 *
 * - `GET /api/frames/:frameId/snapshot?route&w&h&theme&scheme&v`: the frame's snapshot from its last load, a PNG.
 *   The query says what the frame shows and is needed once (the daemon keeps it and re-shoots the frame after a hot
 *   reload); `v` is only the browser's cache key. 404 `{ error }` while the frame has no snapshot: one is taken, and
 *   `frames.snapshot.updated` says when. While the app is stopped the last one is still served. Headers:
 *   `x-inspa-snapshot-version`, `x-inspa-snapshot-taken-at`.
 * - `GET /api/frames/snapshots`: every frame's latest snapshot, to read again after the event socket's `gap`/`reset`.
 * - `POST /api/frames/live/acquire { frameId, holder? }`: a live slot for the frame. 409 `budget` (with `live`) when
 *   every slot is taken. The same holder asking again for the same frame gets its lease back, renewed.
 * - `POST /api/frames/live/renew { leaseId }`: keep it live another keep-alive. 409 `expired` when it already ended.
 * - `POST /api/frames/live/release { leaseId }`: give the slot back at once.
 *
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
 * Schemas only, no exported types: `@inspa/ui` re-exports this package's types next to its own names (#60), and
 * `@inspa/protocol`'s `frame-snapshots.ts` and `frame-status.ts` export them.
 */

import { z } from "zod";
import {
  FRAME_SNAPSHOT_MAX_SIDE,
  FRAME_SNAPSHOT_MIN_SIDE,
  FrameSnapshotSchema,
  LiveAcquireRequestSchema,
  LiveLeaseGrantSchema,
  LiveLeaseIdRequestSchema,
} from "../frame-snapshots.js";
import { FRAME_STATE_COMMANDS } from "../frame-states.js";
import { FrameStatusReportSchema, FrameStatusSchema, FramesStatusSchema } from "../frame-status.js";
import { defineCommand, NoRequestSchema } from "./command.js";
import { intParam, PngImageSchema } from "./shapes.js";

export const frameSnapshotGetCommand = defineCommand({
  name: "frames.snapshot.get",
  group: "frames",
  method: "GET",
  path: "/api/frames/:frameId/snapshot",
  summary:
    "A frame's snapshot from its last load (PNG). The query says what it shows; 404 while there is none (one is taken and `frames.snapshot.updated` follows), 400 bad id or query.",
  request: z.object({
    route: z
      .string()
      .max(2000)
      .regex(/^\/(?!\/)/)
      .optional(),
    w: intParam(FRAME_SNAPSHOT_MIN_SIDE, FRAME_SNAPSHOT_MAX_SIDE).optional(),
    h: intParam(FRAME_SNAPSHOT_MIN_SIDE, FRAME_SNAPSHOT_MAX_SIDE).optional(),
    theme: z
      .string()
      .regex(/^[A-Za-z0-9_-]{1,64}$/)
      .optional(),
    scheme: z.enum(["light", "dark"]).optional(),
    /** The browser's cache key (the snapshot's `version`); the daemon ignores it. */
    v: z.string().max(64).optional(),
  }),
  response: PngImageSchema,
});

export const frameSnapshotListCommand = defineCommand({
  name: "frames.snapshot.list",
  group: "frames",
  method: "GET",
  path: "/api/frames/snapshots",
  summary: "Every frame's latest snapshot, for reading the state again after the event socket's gap or reset.",
  request: NoRequestSchema,
  response: z.object({ snapshots: z.array(FrameSnapshotSchema) }),
});

export const frameLiveAcquireCommand = defineCommand({
  name: "frames.live.acquire",
  group: "frames",
  method: "POST",
  path: "/api/frames/live/acquire",
  summary: "A live slot for a frame (8 per project). 409 `budget` with the live frames when every slot is taken.",
  request: LiveAcquireRequestSchema,
  response: LiveLeaseGrantSchema,
});

export const frameLiveRenewCommand = defineCommand({
  name: "frames.live.renew",
  group: "frames",
  method: "POST",
  path: "/api/frames/live/renew",
  summary: "Keep a live frame's lease another keep-alive (10 s). 409 `expired` when it already ended.",
  request: LiveLeaseIdRequestSchema,
  response: LiveLeaseGrantSchema,
});

export const frameLiveReleaseCommand = defineCommand({
  name: "frames.live.release",
  group: "frames",
  method: "POST",
  path: "/api/frames/live/release",
  summary: "Give a live frame's slot back at once. `released: false` when it had already ended.",
  request: LiveLeaseIdRequestSchema,
  response: z.object({ ok: z.literal(true), released: z.boolean() }),
});

export const framesCommands = [
  frameSnapshotGetCommand,
  frameSnapshotListCommand,
  frameLiveAcquireCommand,
  frameLiveRenewCommand,
  frameLiveReleaseCommand,
] as const;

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

/**
 * Commands: frame states (FR-3 State chip and menu, FR-10 Pinned state, #440), cli `frame-states-api.ts`. Every answer
 * is the frame's whole `FrameStatesSchema` report (its `states.length` is the chip's count). 404 a frame that is not
 * one of the canvas's screens or a state it doesn't have; 400 a request the schema refuses; 409 `full` a pin past a
 * screen's 8 pins. A pin or unpin sends `frames.states.changed`.
 *
 * - `GET /api/frames/states?frameId=`: the frame's states.
 * - `POST /api/frames/states/show { frameId, stateId }`: show that state in that frame only.
 * - `POST /api/frames/states/pin { frameId, name, kind, recipe }`: pin the open modal or drawer.
 * - `POST /api/frames/states/unpin { frameId, stateId }`: remove a pin.
 */
export const frameStatesCommand = defineCommand({
  name: "frames.states",
  group: "frames",
  method: "GET",
  path: "/api/frames/states",
  summary: FRAME_STATE_COMMANDS["frames.states"].summary,
  request: FRAME_STATE_COMMANDS["frames.states"].request,
  response: FRAME_STATE_COMMANDS["frames.states"].response,
});

export const frameStateShowCommand = defineCommand({
  name: "frames.state.show",
  group: "frames",
  method: "POST",
  path: "/api/frames/states/show",
  summary: FRAME_STATE_COMMANDS["frames.state.show"].summary,
  request: FRAME_STATE_COMMANDS["frames.state.show"].request,
  response: FRAME_STATE_COMMANDS["frames.state.show"].response,
});

export const frameStatePinCommand = defineCommand({
  name: "frames.state.pin",
  group: "frames",
  method: "POST",
  path: "/api/frames/states/pin",
  summary: FRAME_STATE_COMMANDS["frames.state.pin"].summary,
  request: FRAME_STATE_COMMANDS["frames.state.pin"].request,
  response: FRAME_STATE_COMMANDS["frames.state.pin"].response,
});

export const frameStateUnpinCommand = defineCommand({
  name: "frames.state.unpin",
  group: "frames",
  method: "POST",
  path: "/api/frames/states/unpin",
  summary: FRAME_STATE_COMMANDS["frames.state.unpin"].summary,
  request: FRAME_STATE_COMMANDS["frames.state.unpin"].request,
  response: FRAME_STATE_COMMANDS["frames.state.unpin"].response,
});

/** The frame-state commands, for `COMMANDS`. */
export const frameStateCommands = [frameStatesCommand, frameStateShowCommand, frameStatePinCommand, frameStateUnpinCommand];
