import { describe, expect, it } from "vitest";
import { createLiveLeaseTable, LIVE_KEEPALIVE_MS, MAX_LIVE_FRAMES } from "./live-lease.js";

/** A table on a fake clock, with lease ids l1, l2, … */
function table() {
  let t = 1_000_000;
  let n = 0;
  const leases = createLiveLeaseTable({ now: () => t, newId: () => `l${++n}` });
  return { leases, at: (ms: number) => (t = 1_000_000 + ms), advance: (ms: number) => (t += ms) };
}

const frames = (n: number, from = 1) => Array.from({ length: n }, (_, i) => `f${i + from}`);

describe("the live-frame lease table (#439, SH-3)", () => {
  it("is 8 frames, kept alive 10 s", () => {
    expect(MAX_LIVE_FRAMES).toBe(8);
    expect(LIVE_KEEPALIVE_MS).toBe(10_000);
  });

  it("refuses the 9th acquire with the 8 live frame ids", () => {
    const { leases } = table();
    for (const f of frames(8)) expect(leases.acquire(f).ok, f).toBe(true);
    expect(leases.acquire("f9")).toEqual({ ok: false, reason: "budget", live: frames(8) });
    expect(leases.live().map((l) => l.frameId)).toEqual(frames(8));
  });

  it("ends a lease not renewed at 10 000 ms, and keeps it at 9 999", () => {
    const { leases, at } = table();
    const got = leases.acquire("f1");
    if (!got.ok) throw new Error("refused");
    expect(got.lease.expiresAt).toBe(1_000_000 + 10_000);
    at(9_999);
    expect(leases.live().map((l) => l.leaseId)).toEqual(["l1"]);
    at(10_000);
    expect(leases.live()).toEqual([]);
    expect(leases.renew("l1")).toEqual({ ok: false, reason: "expired", leaseId: "l1" });
  });

  it("frees a slot at once on release", () => {
    const { leases } = table();
    for (const f of frames(8)) leases.acquire(f);
    expect(leases.acquire("f9").ok).toBe(false);
    expect(leases.release("l3")).toBe(true);
    const ninth = leases.acquire("f9");
    expect(ninth).toMatchObject({ ok: true, lease: { frameId: "f9" } });
    expect(leases.live().map((l) => l.frameId)).toEqual(["f1", "f2", "f4", "f5", "f6", "f7", "f8", "f9"]);
    expect(leases.release("l3")).toBe(false);
  });

  it("extends a lease on renew, from the time of the renew", () => {
    const { leases, at } = table();
    leases.acquire("f1");
    at(9_000);
    expect(leases.renew("l1")).toMatchObject({ ok: true, lease: { leaseId: "l1", expiresAt: 1_000_000 + 19_000 } });
    at(18_999);
    expect(leases.live()).toHaveLength(1);
    at(19_000);
    expect(leases.live()).toHaveLength(0);
  });

  it("gives an expired lease's slot to the next acquire, with no release", () => {
    const { leases, advance } = table();
    for (const f of frames(8)) leases.acquire(f);
    advance(5_000);
    leases.renew("l1");
    advance(5_000);
    // Only f1 was renewed: the other 7 ended at 10 s.
    expect(leases.acquire("f9")).toMatchObject({ ok: true });
    expect(leases.live().map((l) => l.frameId)).toEqual(["f1", "f9"]);
  });

  it("gives the same holder its own lease back for a frame it holds; another holder takes another slot", () => {
    const { leases, at } = table();
    const a = leases.acquire("f1", "window-a");
    at(4_000);
    const again = leases.acquire("f1", "window-a");
    expect(again).toMatchObject({ ok: true, lease: { leaseId: a.ok ? a.lease.leaseId : "", expiresAt: 1_000_000 + 14_000 } });
    expect(leases.acquire("f1", "window-b")).toMatchObject({ ok: true, lease: { leaseId: "l2" } });
    expect(leases.live()).toHaveLength(2);
  });

  it("names each frame once in a budget refusal, though two windows hold it", () => {
    const { leases } = table();
    leases.acquire("f1", "a");
    leases.acquire("f1", "b");
    for (const f of frames(6, 2)) leases.acquire(f, "a");
    expect(leases.acquire("f9", "a")).toEqual({ ok: false, reason: "budget", live: frames(7) });
  });

  it("fits the focused case (1 live + 4 warm) inside the 8, beside 3 more", () => {
    const { leases } = table();
    for (const f of ["focused", "warm1", "warm2", "warm3", "warm4"]) expect(leases.acquire(f).ok).toBe(true);
    for (const f of frames(3)) expect(leases.acquire(f).ok).toBe(true);
    expect(leases.acquire("one-more").ok).toBe(false);
  });
});
