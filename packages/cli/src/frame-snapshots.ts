/**
 * Frame snapshots and the live-frame lease (#439, the engine half of SH-3 Level of detail; master doc › E03 Canvas).
 * The schemas are `@inspa/protocol`'s `frame-snapshots.ts` and `commands/frames.ts`; the editor's level of detail
 * (#407) shows a frame as a block, a snapshot tile or a live iframe, and asks here for the tiles and the live slots.
 *
 *   GET  /api/frames/:frameId/snapshot?route&w&h&theme&scheme[&v]  → image/png, 404 while there is none
 *   GET  /api/frames/snapshots                                     → { snapshots: FrameSnapshot[] }
 *   POST /api/frames/live/acquire { frameId, holder? }             → { ok: true, lease } | 409 budget
 *   POST /api/frames/live/renew   { leaseId }                      → { ok: true, lease } | 409 expired
 *   POST /api/frames/live/release { leaseId }                      → { ok: true, released }
 *
 * **Snapshots, from each frame's last load.** The query of a snapshot GET says what the frame shows; the daemon keeps
 * it (the newest {@link MAX_KNOWN_FRAMES} frames asked about). A frame's snapshot is the shot of its own route, size
 * and theme at the current source fingerprint, taken through the canvas shots (`canvas-shot-api.ts`: one shared
 * headless browser, its concurrency cap, its memory and disk caches). Until a frame has one, the GET is a 404 (never a
 * blank image) and a shot is queued. While the app is stopped (a shot fails) the last one is still served, with its
 * `takenAt`. After a hot reload (`hmr.applied`, `file.changed`, `step.added`, `step.moved` on the event bus, debounced)
 * the frames whose snapshot is of an older source are shot again, and each new snapshot is sent as
 * `frames.snapshot.updated` on the event socket, so the editor never polls.
 *
 * **Live frames.** One lease table per daemon (core `live-lease.ts`): at most 8 frames live across every editor window
 * and teammate, a lease not renewed in 10 s ends, a release frees its slot at once.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { createLiveLeaseTable, type LiveLeaseRecord, type LiveLeaseTable } from "@inspa/core";
import {
  FRAME_SNAPSHOT_MAX_SIDE,
  FRAME_SNAPSHOT_MIN_SIDE,
  FrameSegmentIdSchema,
  LiveAcquireRequestSchema,
  LiveLeaseIdRequestSchema,
  type DaemonEventType,
  type FrameSnapshot,
  type LiveLease,
} from "@inspa/protocol";
import type { FrameShots, FrameShotSpec } from "./canvas-shot-api.js";
import { describeIssues } from "./command-check.js";
import type { EventBus } from "./event-bus.js";
import { bodyErrorStatus, readJsonBody, sendJson } from "./http.js";

const FRAMES_PREFIX = "/api/frames/";
const SNAPSHOTS_PATH = "/api/frames/snapshots";
const ACQUIRE_PATH = "/api/frames/live/acquire";
const RENEW_PATH = "/api/frames/live/renew";
const RELEASE_PATH = "/api/frames/live/release";

/** The frames whose snapshots are kept fresh; past this the one asked about longest ago is forgotten. */
export const MAX_KNOWN_FRAMES = 200;
/** How long after the last hot reload the stale frames are shot again, in ms. */
export const RESHOOT_DEBOUNCE_MS = 300;
/** The events that mean the app's source may have changed under its snapshots. */
const RELOAD_EVENTS: ReadonlySet<DaemonEventType> = new Set(["hmr.applied", "file.changed", "step.added", "step.moved"]);
const THEME_RE = /^[A-Za-z0-9_-]{1,64}$/;

export interface FrameSnapshotsOptions {
  /** The canvas shots' frame API (`createCanvasShotApi(...).frames`). */
  shots: FrameShots;
  /** The event bus the event socket sends: `frames.snapshot.updated` goes here, and hot reloads come from it. */
  events: EventBus;
  /** The live-frame lease table; default one with the real clock. */
  leases?: LiveLeaseTable;
  /** Default {@link RESHOOT_DEBOUNCE_MS}. */
  debounceMs?: number;
  /** Default {@link MAX_KNOWN_FRAMES}. */
  maxFrames?: number;
  /** Epoch ms (tests). */
  now?: () => number;
}

export interface FrameSnapshotsApi {
  handle(req: IncomingMessage, res: ServerResponse, path: string): boolean;
  /** A hot reload happened: re-shoot the stale frames (debounced). The bus's reload events call it too. */
  reloaded(): void;
  /** What the canvas's frames show now (each known frame's last snapshot query), the most recently asked first. */
  frames(): FrameShotSpec[];
  /** Resolves once no shot is waiting or running (tests). */
  idle(): Promise<void>;
  close(): Promise<void>;
}

interface Shown {
  png: Buffer;
  spec: FrameShotSpec;
  /** The source fingerprint it was shot at. */
  source: string;
  version: number;
  takenAt: number;
}

interface KnownFrame {
  id: string;
  /** What the frame shows now (the last snapshot GET's query). */
  spec: FrameShotSpec;
  /** Its latest snapshot, kept while the app is stopped. */
  shown?: Shown;
  /** The last version given out (versions only go up, also when a frame forgets its shot). */
  version: number;
}

const sameSpec = (a: FrameShotSpec, b: FrameShotSpec) =>
  a.route === b.route && a.width === b.width && a.height === b.height && a.theme === b.theme && a.scheme === b.scheme;

/** The snapshot GET's query as a frame's spec: undefined when it names nothing, an error for a bad one. */
export function parseFrameQuery(params: URLSearchParams): FrameShotSpec | undefined | { error: string } {
  const route = params.get("route") || null;
  const w = params.get("w") || null;
  const h = params.get("h") || null;
  const theme = params.get("theme") || null;
  const scheme = params.get("scheme") || null;
  if (!route && !w && !h && !theme && !scheme) return undefined;
  if (!w || !h) return { error: `send "w" and "h" with the frame's route, theme and scheme` };
  const width = Number(w);
  const height = Number(h);
  const ok = (n: number) => Number.isInteger(n) && n >= FRAME_SNAPSHOT_MIN_SIDE && n <= FRAME_SNAPSHOT_MAX_SIDE;
  if (!ok(width) || !ok(height)) return { error: `"w" and "h" must be whole numbers from ${FRAME_SNAPSHOT_MIN_SIDE} to ${FRAME_SNAPSHOT_MAX_SIDE}` };
  const r = route ?? "/";
  if (!r.startsWith("/") || r.startsWith("//") || r.length > 2000) return { error: `"route" must be a path like /invoices` };
  if (theme !== null && !THEME_RE.test(theme)) return { error: `"theme" is not a theme name` };
  if (scheme !== null && scheme !== "light" && scheme !== "dark") return { error: `"scheme" must be "light" or "dark"` };
  return { route: r, width, height, theme, scheme };
}

/** The snapshot's URL on the daemon; `v` changes with every new snapshot, so a browser never shows an old one. */
export const frameSnapshotUrl = (frameId: string, version: number) => `/api/frames/${encodeURIComponent(frameId)}/snapshot?v=${version}`;

const iso = (ms: number) => new Date(ms).toISOString();
const leaseOut = (l: LiveLeaseRecord): LiveLease => ({ frameId: l.frameId, leaseId: l.leaseId, expiresAt: iso(l.expiresAt) });

export function createFrameSnapshots(opts: FrameSnapshotsOptions): FrameSnapshotsApi {
  const now = opts.now ?? Date.now;
  const leases = opts.leases ?? createLiveLeaseTable({ now });
  const debounceMs = Math.max(0, opts.debounceMs ?? RESHOOT_DEBOUNCE_MS);
  const maxFrames = Math.max(1, opts.maxFrames ?? MAX_KNOWN_FRAMES);
  /** By frame id, the one asked about longest ago first. */
  const frames = new Map<string, KnownFrame>();
  let closed = false;

  // ── re-shooting: one pass at a time, debounced ──
  /** Frames to shoot whatever their source (no snapshot yet, or their spec changed). */
  const wanted = new Set<string>();
  /** A reload asked every frame to be checked against the source. */
  let checkAll = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running: Promise<void> | undefined;
  const idleWaiters: Array<() => void> = [];

  const settleIfIdle = () => {
    if (timer || running) return;
    for (const w of idleWaiters.splice(0)) w();
  };
  const schedule = () => {
    if (closed) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      if (!running) running = pass();
    }, debounceMs);
    timer.unref?.();
  };

  const toSnapshot = (f: KnownFrame, s: Shown): FrameSnapshot => ({
    frameId: f.id,
    route: s.spec.route,
    width: s.spec.width,
    height: s.spec.height,
    theme: s.spec.theme,
    url: frameSnapshotUrl(f.id, s.version),
    version: s.version,
    takenAt: iso(s.takenAt),
  });

  const show = (f: KnownFrame, png: Buffer, spec: FrameShotSpec, source: string, takenAt: number): Shown => {
    f.version += 1;
    f.shown = { png, spec, source, version: f.version, takenAt };
    return f.shown;
  };

  const shootOne = async (f: KnownFrame, source: string): Promise<void> => {
    const spec = f.spec;
    let png: Buffer;
    try {
      png = await opts.shots.take(spec, source);
    } catch {
      return; // the app is stopped or the shot failed: the last snapshot stays, with its age
    }
    // Forgotten, or asked about with another spec meanwhile (that one is queued): this shot is not the frame's now.
    if (closed || frames.get(f.id) !== f || !sameSpec(f.spec, spec)) return;
    if (f.shown && f.shown.source === source && sameSpec(f.shown.spec, spec) && f.shown.png.equals(png)) return;
    const s = show(f, png, spec, source, now());
    const snap = toSnapshot(f, s);
    opts.events.publish({
      type: "frames.snapshot.updated",
      frameId: snap.frameId,
      route: snap.route,
      url: snap.url,
      version: snap.version,
      takenAt: snap.takenAt,
    });
  };

  const pass = async (): Promise<void> => {
    try {
      const all = checkAll;
      checkAll = false;
      const ids = new Set(wanted);
      wanted.clear();
      // Read the source again: the memoised fingerprint may be from before the reload.
      const source = await opts.shots.fingerprint(true);
      const due = [...frames.values()].filter((f) => {
        if (ids.has(f.id)) return true;
        if (!all) return false;
        return !f.shown || f.shown.source !== source || !sameSpec(f.shown.spec, f.spec);
      });
      // Each through the canvas shots' own concurrency cap.
      await Promise.all(due.map((f) => shootOne(f, source)));
    } catch {
      /* the fingerprint could not be read: the next reload tries again */
    } finally {
      running = undefined;
      if (!closed && (wanted.size || checkAll) && !timer) schedule();
      settleIfIdle();
    }
  };

  const reloaded = () => {
    checkAll = true;
    schedule();
  };
  const unsubscribe = opts.events.subscribe((frame) => {
    if (RELOAD_EVENTS.has(frame.event.type)) reloaded();
  });

  // ── the frame table ──
  const remember = (id: string, spec: FrameShotSpec | undefined): KnownFrame | undefined => {
    let f = frames.get(id);
    if (!f && !spec) return undefined;
    if (f) frames.delete(id);
    else f = { id, spec: spec!, version: 0 };
    if (spec) f.spec = spec;
    frames.set(id, f);
    while (frames.size > maxFrames) frames.delete(frames.keys().next().value as string);
    return f;
  };

  const sendPng = (req: IncomingMessage, res: ServerResponse, s: Shown) => {
    res.writeHead(200, {
      "content-type": "image/png",
      "content-length": s.png.length,
      "cache-control": "private, no-cache",
      "x-inspa-snapshot-version": String(s.version),
      "x-inspa-snapshot-taken-at": iso(s.takenAt),
    });
    res.end(req.method === "HEAD" ? undefined : s.png);
  };

  const getSnapshot = async (req: IncomingMessage, res: ServerResponse, id: string, spec: FrameShotSpec | undefined) => {
    const f = remember(id, spec);
    if (!f) return sendJson(res, 404, { error: "this frame has no snapshot yet: ask with its route, w and h" });
    const source = await opts.shots.fingerprint();
    const s = f.shown;
    if (s && sameSpec(s.spec, f.spec)) {
      if (s.source !== source) reloaded(); // shot at an older source: shoot it again, keep serving this one meanwhile
      return sendPng(req, res, s);
    }
    // No snapshot of what the frame shows now: the one already taken at this source (a restart finds it on disk).
    const kept = await opts.shots.peek(f.spec, source);
    if (kept && frames.get(id) === f) return sendPng(req, res, show(f, kept.png, f.spec, source, kept.takenAt));
    wanted.add(id);
    schedule();
    // The frame's last load at another size or theme beats no picture; the right one follows as an event.
    if (s && s.spec.route === f.spec.route) return sendPng(req, res, s);
    return sendJson(res, 404, { error: "not shot yet: frames.snapshot.updated says when it is" });
  };

  const leaseRoute = (req: IncomingMessage, res: ServerResponse, path: string) => {
    if (req.method !== "POST") return sendJson(res, 405, { error: "Use POST" });
    void readJsonBody(req, { maxBytes: 4_000 })
      .then((body) => {
        if (path === ACQUIRE_PATH) {
          const q = LiveAcquireRequestSchema.safeParse(body);
          if (!q.success) return sendJson(res, 400, { ok: false, error: `frames.live.acquire: ${describeIssues(q.error)}`, reason: "invalid-request" });
          const r = leases.acquire(q.data.frameId, q.data.holder);
          if (!r.ok) return sendJson(res, 409, { ok: false, reason: "budget", live: r.live, error: `${r.live.length} frames are live already` });
          return sendJson(res, 200, { ok: true, lease: leaseOut(r.lease) });
        }
        const q = LiveLeaseIdRequestSchema.safeParse(body);
        const name = path === RENEW_PATH ? "frames.live.renew" : "frames.live.release";
        if (!q.success) return sendJson(res, 400, { ok: false, error: `${name}: ${describeIssues(q.error)}`, reason: "invalid-request" });
        if (path === RELEASE_PATH) return sendJson(res, 200, { ok: true, released: leases.release(q.data.leaseId) });
        const r = leases.renew(q.data.leaseId);
        if (!r.ok) return sendJson(res, 409, { ok: false, reason: "expired", leaseId: r.leaseId, error: "the lease has ended: acquire again" });
        return sendJson(res, 200, { ok: true, lease: leaseOut(r.lease) });
      })
      .catch((e: unknown) => sendJson(res, bodyErrorStatus(e), { ok: false, error: e instanceof Error ? e.message : String(e), reason: "invalid-request" }));
  };

  return {
    frames: () => [...frames.values()].reverse().map((f) => f.spec),
    handle(req, res, path) {
      if (!path.startsWith(FRAMES_PREFIX)) return false;
      if (path === ACQUIRE_PATH || path === RENEW_PATH || path === RELEASE_PATH) {
        leaseRoute(req, res, path);
        return true;
      }
      const read = req.method === "GET" || req.method === "HEAD";
      if (path === SNAPSHOTS_PATH) {
        if (!read) sendJson(res, 405, { error: "Use GET" });
        else sendJson(res, 200, { snapshots: [...frames.values()].flatMap((f) => (f.shown ? [toSnapshot(f, f.shown)] : [])) });
        return true;
      }
      const m = /^\/api\/frames\/([^/]+)\/snapshot$/.exec(path);
      if (!m) return false;
      if (!read) {
        sendJson(res, 405, { error: "Use GET" });
        return true;
      }
      const id = FrameSegmentIdSchema.safeParse(m[1]);
      if (!id.success) {
        sendJson(res, 400, { ok: false, error: "frames.snapshot.get: not a frame id", reason: "invalid-request" });
        return true;
      }
      const spec = parseFrameQuery(new URL(req.url ?? "/", "http://x").searchParams);
      if (spec && "error" in spec) {
        sendJson(res, 400, { ok: false, error: `frames.snapshot.get: ${spec.error}`, reason: "invalid-request" });
        return true;
      }
      getSnapshot(req, res, id.data, spec).catch((e: unknown) => {
        if (res.headersSent) return res.end();
        sendJson(res, 500, { error: e instanceof Error ? e.message : String(e) });
      });
      return true;
    },
    reloaded,
    idle: () =>
      new Promise<void>((ok) => {
        idleWaiters.push(ok);
        settleIfIdle();
      }),
    async close() {
      closed = true;
      unsubscribe();
      if (timer) clearTimeout(timer);
      timer = undefined;
      // A shot still running is not waited for (a real one can take 30 s): once closed, it is neither kept nor sent.
      for (const w of idleWaiters.splice(0)) w();
    },
  };
}
