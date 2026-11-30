import { describe, expect, it, vi } from "vitest";
import { frameMenuItems } from "../frames/menuItems.js";
import { createViewStore } from "../view.js";
import { frameLocked, frameRootSrc, noRootAnnounce, registerLockAnnouncer, toggleFrameLock } from "./frame-lock.js";
import { createOverlayStore } from "./selection.js";

const SRCS = { s1: ["src/App.tsx:12:5", "src/pages/Invoices.tsx:20:7"], s2: [] };

/** A host lock path over a list in memory, keyed by file:line like the host's `lockKeyOf`. */
function hostLocks(initial: string[] = []) {
  let locks: readonly string[] = initial;
  const keyOf = (src: string) => src.split(":").slice(0, 2).join(":");
  return {
    lockKeyOf: keyOf,
    locks: { get: () => locks, subscribe: () => () => undefined },
    setLock: vi.fn(async (src: string, locked: boolean) => {
      const k = keyOf(src);
      locks = locked ? [...locks, k] : locks.filter((l) => l !== k);
    }),
    current: () => locks,
  };
}

function overlayWith(srcs: Record<string, readonly string[]>) {
  const store = createOverlayStore(createViewStore());
  store.setState({ srcs });
  return store;
}

describe("frame lock (OV-11 from the frame menu)", () => {
  it("the frame's root is the first element its page reported, none before it has", () => {
    expect(frameRootSrc(SRCS, "s1")).toBe("src/App.tsx:12:5");
    expect(frameRootSrc(SRCS, "s2")).toBeNull();
    expect(frameRootSrc(SRCS, "nope")).toBeNull();
  });

  it("a frame is locked when its root's key is in the host's list", () => {
    const keyOf = (src: string) => src.split(":").slice(0, 2).join(":");
    expect(frameLocked(SRCS, "s1", ["src/App.tsx:12"], keyOf)).toBe(true);
    expect(frameLocked(SRCS, "s1", ["src/pages/Invoices.tsx:20"], keyOf)).toBe(false);
    expect(frameLocked(SRCS, "s2", ["src/App.tsx:12"], keyOf)).toBe(false);
  });

  it("toggles the root's lock through the host and says it in the layer's live region", async () => {
    const store = overlayWith(SRCS);
    const host = hostLocks();
    const said: string[] = [];
    const off = registerLockAnnouncer(store, (t) => said.push(t));
    expect(await toggleFrameLock(store, host, "s1", "Invoices")).toBe(true);
    expect(host.setLock).toHaveBeenLastCalledWith("src/App.tsx:12:5", true);
    expect(host.current()).toEqual(["src/App.tsx:12"]);
    expect(await toggleFrameLock(store, host, "s1", "Invoices")).toBe(false);
    expect(host.setLock).toHaveBeenLastCalledWith("src/App.tsx:12:5", false);
    expect(host.current()).toEqual([]);
    expect(said).toEqual(["Invoices locked from agents", "Invoices unlocked for agents"]);
    off();
  });

  it("a frame with no page yet locks nothing and says why; no host lock path does nothing", async () => {
    const store = overlayWith(SRCS);
    const host = hostLocks();
    const said: string[] = [];
    registerLockAnnouncer(store, (t) => said.push(t));
    expect(await toggleFrameLock(store, host, "s2", "Empty")).toBeNull();
    expect(host.setLock).not.toHaveBeenCalled();
    expect(said).toEqual([noRootAnnounce("Empty")]);
    expect(await toggleFrameLock(store, { locks: host.locks }, "s1", "Invoices")).toBeNull();
    expect(said).toHaveLength(1);
  });

  it("a refused write says it couldn't", async () => {
    const store = overlayWith(SRCS);
    const said: string[] = [];
    registerLockAnnouncer(store, (t) => said.push(t));
    const setLock = vi.fn(async () => {
      throw new Error("no");
    });
    expect(await toggleFrameLock(store, { setLock }, "s1", "Invoices")).toBeNull();
    expect(said).toEqual(["Couldn't lock Invoices from agents"]);
  });

  it("the menu row is live with the slot and a page, and reads Unlock when the root is locked", () => {
    const ctx = { simple: false, explore: false, live: true };
    const row = (c: Parameters<typeof frameMenuItems>[0], x: Partial<typeof ctx> & { locked?: boolean } = {}) =>
      frameMenuItems(c, { ...ctx, ...x }).find((i) => i.id === "lockFromAgents")!;
    expect(row({}).disabled).toBe(true);
    const lock = { lockFromAgents: () => undefined };
    expect(row(lock)).toMatchObject({ disabled: false, label: "Lock from agents" });
    expect(row(lock, { locked: true })).toMatchObject({ disabled: false, label: "Unlock from agents" });
    expect(row(lock, { live: false })).toMatchObject({ disabled: true, title: "This frame has no page yet" });
  });
});
