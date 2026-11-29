import { describe, expect, it } from "vitest";
import { findCommand } from "./commands/index.js";
import { DaemonEventSchema, KnownDaemonEventSchema } from "./events.js";
import {
  FrameSegmentIdSchema,
  FrameSnapshotSchema,
  FrameSnapshotUpdatedEventSchema,
  LiveAcquireRequestSchema,
  LiveLeaseGrantSchema,
  LiveLeaseSchema,
  LiveRefusalSchema,
} from "./frame-snapshots.js";

const snapshot = {
  frameId: "f1",
  route: "/invoices",
  width: 1280,
  height: 800,
  theme: "dark",
  url: "/api/frames/f1/snapshot?v=2",
  version: 2,
  takenAt: "2026-11-29T03:40:00.000Z",
};
const updated = {
  type: "frames.snapshot.updated",
  frameId: "f1",
  route: "/invoices",
  url: "/api/frames/f1/snapshot?v=2",
  version: 2,
  takenAt: "2026-11-29T03:40:00.000Z",
} as const;
const lease = { frameId: "f1", leaseId: "l-1", expiresAt: "2026-11-29T03:40:10.000Z" };

describe("FrameSnapshotSchema (#439)", () => {
  it("accepts the example, with the app's own theme as null", () => {
    expect(FrameSnapshotSchema.parse(snapshot)).toEqual(snapshot);
    expect(FrameSnapshotSchema.safeParse({ ...snapshot, theme: null }).success).toBe(true);
  });

  it("refuses a missing frameId, a negative or zero version, a size out of range, another origin's url", () => {
    const { frameId: _drop, ...noId } = snapshot;
    expect(FrameSnapshotSchema.safeParse(noId).success).toBe(false);
    expect(FrameSnapshotSchema.safeParse({ ...snapshot, version: -1 }).success).toBe(false);
    expect(FrameSnapshotSchema.safeParse({ ...snapshot, version: 0 }).success).toBe(false);
    expect(FrameSnapshotSchema.safeParse({ ...snapshot, width: 99 }).success).toBe(false);
    expect(FrameSnapshotSchema.safeParse({ ...snapshot, url: "https://evil.example/a.png" }).success).toBe(false);
    expect(FrameSnapshotSchema.safeParse({ ...snapshot, takenAt: "yesterday" }).success).toBe(false);
  });

  it("keeps frame ids to one URL path segment", () => {
    for (const id of ["f1", "frame_2", "a.b:c~d@e-f"]) expect(FrameSegmentIdSchema.safeParse(id).success, id).toBe(true);
    for (const id of ["", "a/b", "/invoices", "a b", "x".repeat(129), "..%2f"]) expect(FrameSegmentIdSchema.safeParse(id).success, id).toBe(false);
  });
});

describe("frames.snapshot.updated (#439)", () => {
  it("is an event the socket carries", () => {
    expect(FrameSnapshotUpdatedEventSchema.parse(updated)).toEqual(updated);
    expect(KnownDaemonEventSchema.parse(updated)).toEqual(updated);
    expect(DaemonEventSchema.parse(updated)).toEqual(updated);
  });

  it("refuses a missing frameId and a negative version", () => {
    const { frameId: _drop, ...noId } = updated;
    expect(DaemonEventSchema.safeParse(noId).success).toBe(false);
    expect(DaemonEventSchema.safeParse({ ...updated, version: -1 }).success).toBe(false);
  });
});

describe("the live-frame lease (#439)", () => {
  it("accepts a lease, a grant and both refusals", () => {
    expect(LiveLeaseSchema.parse(lease)).toEqual(lease);
    expect(LiveLeaseGrantSchema.parse({ ok: true, lease })).toEqual({ ok: true, lease });
    const budget = { ok: false, reason: "budget", live: ["f1", "f2", "f3", "f4", "f5", "f6", "f7", "f8"] } as const;
    expect(LiveRefusalSchema.parse(budget)).toEqual(budget);
    expect(LiveRefusalSchema.parse({ ok: false, reason: "expired", leaseId: "l-1" })).toMatchObject({ reason: "expired" });
  });

  it("refuses an unknown reason, a missing frameId and a budget refusal without its live frames", () => {
    expect(LiveRefusalSchema.safeParse({ ok: false, reason: "busy", live: [] }).success).toBe(false);
    expect(LiveRefusalSchema.safeParse({ ok: false, reason: "budget" }).success).toBe(false);
    const { frameId: _drop, ...noId } = lease;
    expect(LiveLeaseSchema.safeParse(noId).success).toBe(false);
    expect(LiveAcquireRequestSchema.safeParse({}).success).toBe(false);
    expect(LiveAcquireRequestSchema.safeParse({ frameId: "f1", holder: "window-1" }).success).toBe(true);
  });
});

describe("the frames commands (#439)", () => {
  it("routes the snapshot by frame id, the list, and the three lease commands", () => {
    expect(findCommand("GET", "/api/frames/f1/snapshot")?.name).toBe("frames.snapshot.get");
    expect(findCommand("HEAD", "/api/frames/f1/snapshot")?.name).toBe("frames.snapshot.get");
    expect(findCommand("GET", "/api/frames/snapshots")?.name).toBe("frames.snapshot.list");
    expect(findCommand("POST", "/api/frames/live/acquire")?.name).toBe("frames.live.acquire");
    expect(findCommand("POST", "/api/frames/live/renew")?.name).toBe("frames.live.renew");
    expect(findCommand("POST", "/api/frames/live/release")?.name).toBe("frames.live.release");
  });

  it("checks the snapshot query: everything optional, a size in range", () => {
    const get = findCommand("GET", "/api/frames/f1/snapshot")!;
    expect(get.request.safeParse({}).success).toBe(true);
    expect(get.request.safeParse({ route: "/invoices", w: "1280", h: "800", theme: "dark", scheme: "dark", v: "3" }).success).toBe(true);
    expect(get.request.safeParse({ w: "10" }).success).toBe(false);
    expect(get.request.safeParse({ route: "//evil.example/" }).success).toBe(false);
  });
});
