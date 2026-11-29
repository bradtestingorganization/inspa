/**
 * The live-frame lease table (#439, SH-3 Level of detail; master doc › E03 Canvas): how many real apps run at once on
 * the canvas is the budget, everything else is a snapshot of the last load.
 *
 * - At most {@link MAX_LIVE_FRAMES} leases are live per project (one table per daemon), across every editor window and
 *   teammate on it. The focused case (the focused frame plus 4 warm ones it links to) fits in the same 8.
 * - A lease not renewed within {@link LIVE_KEEPALIVE_MS} ends by itself. That is the "a live frame that leaves the
 *   camera keeps running 10 s" rule: the editor stops renewing a frame that left the camera, and its lease lives 10 s
 *   more, so panning back is instant.
 * - Release is immediate: the slot is free for the next acquire at once.
 * - The same holder (an editor window) asking again for a frame it holds gets the same lease, renewed, not a second slot.
 *
 * Pure: no timers. The clock is injected, and an expired lease is dropped on the next call that looks at the table.
 */

import { randomBytes } from "node:crypto";

/** How many frames may be live at once per project. */
export const MAX_LIVE_FRAMES = 8;
/** How long a lease lives after its last acquire or renew, in ms. */
export const LIVE_KEEPALIVE_MS = 10_000;

export interface LiveLeaseRecord {
  frameId: string;
  leaseId: string;
  /** Who asked: one editor window or teammate (empty when it gave no name). */
  holder: string;
  /** Epoch ms it ends at unless renewed; it is gone once the clock reaches it. */
  expiresAt: number;
}

export type LiveAcquireResult = { ok: true; lease: LiveLeaseRecord } | { ok: false; reason: "budget"; live: string[] };
export type LiveRenewResult = { ok: true; lease: LiveLeaseRecord } | { ok: false; reason: "expired"; leaseId: string };

export interface LiveLeaseTableOptions {
  /** Epoch ms (tests pass a fake clock). Default `Date.now`. */
  now?: () => number;
  max?: number;
  keepAliveMs?: number;
  /** Lease ids (tests). Default random. */
  newId?: () => string;
}

export interface LiveLeaseTable {
  acquire(frameId: string, holder?: string): LiveAcquireResult;
  renew(leaseId: string): LiveRenewResult;
  /** True when the lease was live and is now gone; false when it had already ended. */
  release(leaseId: string): boolean;
  /** The live leases, oldest first. */
  live(): LiveLeaseRecord[];
}

export function createLiveLeaseTable(opts: LiveLeaseTableOptions = {}): LiveLeaseTable {
  const now = opts.now ?? Date.now;
  const max = Math.max(1, Math.floor(opts.max ?? MAX_LIVE_FRAMES));
  const keepAlive = Math.max(1, opts.keepAliveMs ?? LIVE_KEEPALIVE_MS);
  const newId = opts.newId ?? (() => randomBytes(9).toString("base64url"));
  /** By lease id; a Map keeps the order they were given in. */
  const leases = new Map<string, LiveLeaseRecord>();

  const sweep = (): number => {
    const t = now();
    for (const [id, l] of leases) if (t >= l.expiresAt) leases.delete(id);
    return t;
  };
  const copy = (l: LiveLeaseRecord): LiveLeaseRecord => ({ ...l });

  return {
    acquire(frameId, holder = "") {
      const t = sweep();
      for (const l of leases.values()) {
        if (l.frameId === frameId && l.holder === holder) {
          l.expiresAt = t + keepAlive;
          return { ok: true, lease: copy(l) };
        }
      }
      if (leases.size >= max) return { ok: false, reason: "budget", live: [...new Set([...leases.values()].map((l) => l.frameId))] };
      let leaseId = newId();
      while (leases.has(leaseId)) leaseId = newId();
      const lease: LiveLeaseRecord = { frameId, leaseId, holder, expiresAt: t + keepAlive };
      leases.set(leaseId, lease);
      return { ok: true, lease: copy(lease) };
    },
    renew(leaseId) {
      const t = sweep();
      const l = leases.get(leaseId);
      if (!l) return { ok: false, reason: "expired", leaseId };
      l.expiresAt = t + keepAlive;
      return { ok: true, lease: copy(l) };
    },
    release(leaseId) {
      sweep();
      return leases.delete(leaseId);
    },
    live() {
      sweep();
      return [...leases.values()].map(copy);
    },
  };
}
