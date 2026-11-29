/**
 * Frame snapshots and the live-frame lease (#439, the engine half of SH-3 Level of detail; master doc › E03 Canvas).
 *
 * The canvas shows a frame three ways by zoom: a block, a **snapshot tile** from its last load, or the **live** app in
 * an iframe. How many real apps run at once is the budget (8 at most, the focused one plus 4 warm fit in it); everything
 * else is a picture of the last load. The editor decides which frames should be live (`@inspa/editor` lod); the daemon
 * holds the budget across every editor window and teammate on it, and takes the pictures.
 *
 * - A frame's snapshot is served by frame id: `GET /api/frames/:frameId/snapshot` (a PNG, 404 while there is none,
 *   never a blank image). Its query says what the frame shows (`route`, `w`, `h`, `theme`, `scheme`), which also tells
 *   the daemon to keep that frame's snapshot fresh.
 * - After a hot reload the daemon re-shoots the frames whose snapshot is stale and sends `frames.snapshot.updated`
 *   ({@link FrameSnapshotUpdatedEventSchema}) on the event socket, so the editor never polls.
 * - The live tier asks for a lease per live frame (`frames.live.acquire`), renews it while the frame is in the camera
 *   (`frames.live.renew`) and gives it back when it drops to a snapshot (`frames.live.release`). A lease not renewed
 *   within the keep-alive (10 s) ends by itself: "a live frame that leaves the camera keeps running 10 s".
 */

import { z } from "zod";
import { FrameIdSchema } from "./frame-states.js";

/**
 * A frame id that snapshots and leases take: a canvas doc frame id (./frame-states.ts's `FrameIdSchema`, the one
 * canonical set) that is also one path segment of the snapshot URL. The daemon decodes the path before routing, so
 * the id holds no `/`: letters, digits and `_ . : ~ @ -`, at most 128.
 */
export const FrameSegmentIdSchema = FrameIdSchema.regex(/^[A-Za-z0-9_.:~@-]{1,128}$/, "a frame id: letters, digits and _ . : ~ @ -, at most 128");
export type FrameSegmentId = z.infer<typeof FrameSegmentIdSchema>;

/** An app route, `/invoices` (never another origin). */
const RouteSchema = z
  .string()
  .max(2000)
  .regex(/^\/(?!\/)/);

/** The smallest and largest side of a snapshot, in CSS px (as `canvas.shot`). */
export const FRAME_SNAPSHOT_MIN_SIDE = 100;
export const FRAME_SNAPSHOT_MAX_SIDE = 4000;
const Side = z.number().int().min(FRAME_SNAPSHOT_MIN_SIDE).max(FRAME_SNAPSHOT_MAX_SIDE);

/** One frame's snapshot: what it shows, where to get it, and when it was taken. */
export const FrameSnapshotSchema = z.object({
  frameId: FrameSegmentIdSchema,
  route: RouteSchema,
  width: Side,
  height: Side,
  /** The theme forced in the page (the frame's theme chip), or null for the app's own. */
  theme: z
    .string()
    .regex(/^[A-Za-z0-9_-]{1,64}$/)
    .nullable(),
  /** Where the PNG is, on the daemon: `/api/frames/<frameId>/snapshot?v=<version>`. */
  url: z
    .string()
    .min(1)
    .max(4000)
    .regex(/^\/api\/frames\//),
  /** 1 for the first snapshot of this frame since the daemon started, +1 for each newer one. */
  version: z.number().int().positive(),
  /** ISO time the shot was taken; kept while the app is stopped, so the canvas can say how old it is (FR-8). */
  takenAt: z.iso.datetime(),
});
export type FrameSnapshot = z.infer<typeof FrameSnapshotSchema>;

/** The event socket's `frames.snapshot.updated`: a frame has a newer snapshot (its first, or a re-shot after a reload). */
export const FrameSnapshotUpdatedEventSchema = z.object({
  type: z.literal("frames.snapshot.updated"),
  frameId: FrameSegmentIdSchema,
  route: RouteSchema,
  url: FrameSnapshotSchema.shape.url,
  version: FrameSnapshotSchema.shape.version,
  takenAt: FrameSnapshotSchema.shape.takenAt,
});
export type FrameSnapshotUpdatedEvent = z.infer<typeof FrameSnapshotUpdatedEventSchema>;

// ── the live-frame lease ──

/** Who holds a lease: one editor window or teammate's view (any short id it picks). */
export const LiveHolderSchema = z.string().regex(/^[A-Za-z0-9_.:~@-]{1,128}$/);

/** A live frame's lease. It ends at `expiresAt` unless renewed before. */
export const LiveLeaseSchema = z.object({
  frameId: FrameSegmentIdSchema,
  leaseId: z.string().min(1).max(128),
  /** ISO time it ends unless renewed (the keep-alive after the last acquire or renew). */
  expiresAt: z.iso.datetime(),
});
export type LiveLease = z.infer<typeof LiveLeaseSchema>;

/** A lease given (or renewed). */
export const LiveLeaseGrantSchema = z.object({ ok: z.literal(true), lease: LiveLeaseSchema });
export type LiveLeaseGrant = z.infer<typeof LiveLeaseGrantSchema>;

/**
 * A lease refused. `budget`: every live slot is taken; `live` names the frames that hold them (oldest first), so the
 * editor shows the frame as a snapshot and may try again when one is released. `expired`: renewing a lease that ended
 * (or never was); acquire again.
 */
export const LiveRefusalSchema = z.discriminatedUnion("reason", [
  z.object({ ok: z.literal(false), reason: z.literal("budget"), live: z.array(FrameSegmentIdSchema).max(64), error: z.string().optional() }),
  z.object({ ok: z.literal(false), reason: z.literal("expired"), leaseId: z.string().min(1).max(128), error: z.string().optional() }),
]);
export type LiveRefusal = z.infer<typeof LiveRefusalSchema>;

export const LiveAcquireRequestSchema = z.object({ frameId: FrameSegmentIdSchema, holder: LiveHolderSchema.optional() });
export type LiveAcquireRequest = z.infer<typeof LiveAcquireRequestSchema>;
export const LiveLeaseIdRequestSchema = z.object({ leaseId: LiveLeaseSchema.shape.leaseId });
export type LiveLeaseIdRequest = z.infer<typeof LiveLeaseIdRequestSchema>;
