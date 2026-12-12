/**
 * Frame status (FR-8, #442; master doc › Canvas screens › E04 Frames › FR-8 Frame status). A frame that can't show its
 * screen says why: the engine detects each case and sends the raw facts; the editor (FR-8 UI) and the minimap (SH-5,
 * crashed screens outlined in danger) word and draw them. Simple-depth wording is the editor's, never sent here.
 *
 * Per frame ({@link FrameStatusSchema}, on `kind`):
 * - `live`: the screen is showing.
 * - `loading`: the frame is loading (the editor shows nothing for 300 ms, then a skeleton).
 * - `crashed`: the page threw (the overlay's `inspa:frame-error`): the error, and its file and line when the runtime
 *   source mapping could read them. Fix it sends both to the agent.
 * - `sign-in`: the route redirected to a login (`from` the route asked for, `to` where it landed; `provider` the
 *   identity provider's origin when the login is on another origin, `to` then being a path there).
 * - `snapshot`: the app stopped or the relay was lost; the frame shows the last picture, taken at `takenAt`.
 *
 * Per project ({@link ProjectBuildStatusSchema}): the build broke (a dev-server compile error). Every frame dims and one
 * banner (SF-6) explains, so it is one project status and never repeated on each frame.
 *
 * Events on the daemon's event socket (./events.ts): `frames.status.changed` and `project.build.changed`. The state they
 * leave, for an editor that connects after them, and the editor's report of what a frame's page did (`crashed`, from
 * the overlay's `inspa:frame-error`, or `live` once it loaded again): {@link FramesStatusSchema} and
 * {@link FrameStatusReportSchema}, the `canvas.frame-status` commands (./commands/frames.ts).
 */

import { z } from "zod";
import { FrameIdSchema } from "./frame-states.js";

/** The longest error message carried; a longer one is cut by the sender. */
export const FRAME_ERROR_MESSAGE_MAX = 2000;
/** The longest stack carried; a longer one is cut by the sender. */
export const FRAME_ERROR_STACK_MAX = 16_000;

/**
 * A place in the project's source (./source.ts's `SourceLocation` as a schema): a root-relative POSIX path and a 1-based
 * line, with the column and the component when known.
 */
export const FrameSourceSchema = z.object({
  file: z.string().min(1).max(1000),
  line: z.number().int().min(1),
  column: z.number().int().min(1).optional(),
  component: z.string().min(1).max(200).optional(),
});
export type FrameSource = z.infer<typeof FrameSourceSchema>;

/** An app route, a same-origin path (`/settings`, `/login?next=%2Fsettings`). */
const RouteSchema = z
  .string()
  .min(1)
  .max(2000)
  .regex(/^\/(?![/\\])/);

export const FrameLiveStatusSchema = z.object({ kind: z.literal("live") });
export const FrameLoadingStatusSchema = z.object({ kind: z.literal("loading") });

export const FrameCrashedStatusSchema = z.object({
  kind: z.literal("crashed"),
  /** `TypeError: items is undefined`: the error's name and message, as the page printed it. */
  message: z.string().min(1).max(FRAME_ERROR_MESSAGE_MAX),
  /** Where it was thrown, in the project's own files, when the runtime source mapping could read it. */
  source: FrameSourceSchema.optional(),
  /** The stack as the browser printed it (generated code), when there was one. */
  stack: z.string().max(FRAME_ERROR_STACK_MAX).optional(),
});

/**
 * An identity provider's origin (`https://accounts.example.com`): scheme, host and port only, no path, no credentials,
 * as `URL.origin` prints it.
 */
export const ProviderOriginSchema = z
  .string()
  .min(1)
  .max(300)
  .refine((s) => {
    try {
      const u = new URL(s);
      return (u.protocol === "https:" || u.protocol === "http:") && u.origin === s;
    } catch {
      return false;
    }
  }, "an origin (https://host[:port])");

export const FrameSignInStatusSchema = z.object({
  kind: z.literal("sign-in"),
  /** The route the frame asked for. */
  from: RouteSchema,
  /** The sign-in route it was sent to: a route of the app, or with `provider` the path and query on the provider. */
  to: RouteSchema,
  /** The identity provider's origin when the sign-in is on another origin (`https://accounts.example.com`). */
  provider: ProviderOriginSchema.optional(),
});

/** Why a frame shows its last picture: the app's process stopped, or the relay to it was lost. */
export const SnapshotReasonSchema = z.enum(["app-stopped", "relay-lost"]);
export type SnapshotReason = z.infer<typeof SnapshotReasonSchema>;

export const FrameSnapshotStatusSchema = z.object({
  kind: z.literal("snapshot"),
  reason: SnapshotReasonSchema,
  /** ISO time the last picture was taken; the editor shows its age. Absent when the frame has no picture yet. */
  takenAt: z.iso.datetime().optional(),
});

/** One frame's status. */
export const FrameStatusSchema = z.discriminatedUnion("kind", [
  FrameLiveStatusSchema,
  FrameLoadingStatusSchema,
  FrameCrashedStatusSchema,
  FrameSignInStatusSchema,
  FrameSnapshotStatusSchema,
]);
export type FrameStatus = z.infer<typeof FrameStatusSchema>;
export type FrameStatusKind = FrameStatus["kind"];

const BuildOkSchema = z.object({ ok: z.literal(true) });
const BuildBrokenSchema = z.object({
  ok: z.literal(false),
  /** The compile error, as the dev server sent it. */
  message: z.string().min(1).max(FRAME_ERROR_MESSAGE_MAX),
  /** The file and line it is in, when the dev server said. */
  source: FrameSourceSchema.optional(),
});

/** The project's build: fine, or broken by a compile error (with its file and line when the dev server said). */
export const ProjectBuildStatusSchema = z.discriminatedUnion("ok", [BuildOkSchema, BuildBrokenSchema]);
export type ProjectBuildStatus = z.infer<typeof ProjectBuildStatusSchema>;

/**
 * Daemon event: one frame's status changed. `frameId` is the canvas doc's frame id (./frame-states.ts's
 * `FrameIdSchema`, the one canonical set). Snapshots and leases take the subset that is one URL path segment
 * (./frame-snapshots.ts's `FrameSegmentIdSchema`).
 */
export const FrameStatusChangedEventSchema = z.object({
  type: z.literal("frames.status.changed"),
  frameId: FrameIdSchema,
  status: FrameStatusSchema,
});
export type FrameStatusChangedEvent = z.infer<typeof FrameStatusChangedEventSchema>;

/**
 * Daemon event: the project's build broke (`ok: false`, the error and where) or was fixed (`ok: true`). One event for the
 * project, never one per frame.
 */
export const ProjectBuildChangedEventSchema = z.discriminatedUnion("ok", [
  BuildOkSchema.extend({ type: z.literal("project.build.changed") }),
  BuildBrokenSchema.extend({ type: z.literal("project.build.changed") }),
]);
export type ProjectBuildChangedEvent = z.infer<typeof ProjectBuildChangedEventSchema>;

/** One frame's status, as the daemon last set it. */
export const FrameStatusEntrySchema = z.object({ frameId: FrameIdSchema, status: FrameStatusSchema });
export type FrameStatusEntry = z.infer<typeof FrameStatusEntrySchema>;

/** Every frame's status that is not `live` (a frame not listed is live), and the project's build. */
export const FramesStatusSchema = z.object({
  frames: z.array(FrameStatusEntrySchema),
  build: ProjectBuildStatusSchema,
});
export type FramesStatus = z.infer<typeof FramesStatusSchema>;

/**
 * A frame's page moved itself to another route after it loaded, with no reload (`history.pushState` or `replaceState`:
 * the overlay's `inspa:route` with its `from`, relayed with the frame it came from). Not a status: the daemon decides
 * from the two routes whether the frame was sent to sign in (`sign-in { from, to }`) or came back from it (`live`).
 */
export const FrameNavigatedReportSchema = z.object({
  kind: z.literal("navigated"),
  /** The route the page left. */
  from: RouteSchema,
  /** The route it went to. */
  to: RouteSchema,
});
export type FrameNavigatedReport = z.infer<typeof FrameNavigatedReportSchema>;

/**
 * What the editor saw a frame's page do, for the daemon to publish: it `crashed` (the overlay's `inspa:frame-error`,
 * relayed with the frame it came from), it is `live` again (it loaded, or reloaded, after a crash), or it `navigated`
 * client-side ({@link FrameNavigatedReportSchema}, FR-8's client-side sign-in redirects). `sign-in` and `snapshot` are
 * the daemon's to find, and a `live` report never clears them.
 */
export const FrameStatusReportSchema = z.object({
  frameId: FrameIdSchema,
  status: z.discriminatedUnion("kind", [FrameCrashedStatusSchema, FrameLiveStatusSchema, FrameNavigatedReportSchema]),
});
export type FrameStatusReport = z.infer<typeof FrameStatusReportSchema>;
