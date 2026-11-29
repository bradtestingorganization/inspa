import { describe, expect, it } from "vitest";
import { isLocked, lockAnnounce, lockChip, lockKey } from "./locks.js";
import type { ElementRef } from "./selection.js";

const el = (src: string, name = "PageHeader"): ElementRef => ({
  frameId: "f1",
  src,
  nth: 0,
  box: { x: 0, y: 0, width: 10, height: 10 },
  name,
  isComponent: true,
});

const key = (k: string, mods: Partial<KeyboardEvent> = {}) => ({
  key: k,
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  defaultPrevented: false,
  isComposing: false,
  repeat: false,
  ...mods,
});

describe("lock keys and labels (OV-11)", () => {
  it("mirrors the host's list: an element is locked when its key (the host's keyOf) is in it", () => {
    const locks = ["src/pages/Invoices.tsx:12"];
    const byLine = (src: string) => src.replace(/:\d+$/, "");
    expect(isLocked(locks, "src/pages/Invoices.tsx:12:5", byLine)).toBe(true);
    expect(isLocked(locks, "src/pages/Invoices.tsx:13:5", byLine)).toBe(false);
    expect(isLocked([], "src/pages/Invoices.tsx:12:5", byLine)).toBe(false);
    // With no keyOf, the source location itself is the key.
    expect(isLocked(locks, "src/pages/Invoices.tsx:12:5")).toBe(false);
    expect(isLocked(["src/a.tsx:3:1"], "src/a.tsx:3:1")).toBe(true);
  });

  it("labels the chip and the announcement", () => {
    expect(lockChip("PageHeader")).toBe("PageHeader · locked");
    expect(lockAnnounce("PageHeader", true)).toBe("PageHeader locked from agents");
    expect(lockAnnounce("PageHeader", false)).toBe("PageHeader unlocked for agents");
  });
});

describe("L toggles the lock (OV-11)", () => {
  const a = el("src/a.tsx:3:1");
  const b = el("src/b.tsx:9:1", "StatusPill");

  it("locks an unlocked selection, and unlocks a locked one", () => {
    expect(lockKey(key("l"), [a], false, [])).toEqual({ srcs: [a.src], locked: true });
    expect(lockKey(key("L"), [a], false, ["src/a.tsx:3:1"])).toEqual({ srcs: [a.src], locked: false });
  });

  it("brings a mixed selection to the primary's new state, changing only those that differ", () => {
    expect(lockKey(key("l"), [a, b], false, ["src/b.tsx:9:1"])).toEqual({ srcs: [a.src], locked: true });
    expect(lockKey(key("l"), [b, a], false, ["src/b.tsx:9:1"])).toEqual({ srcs: [b.src], locked: false });
  });

  it("does nothing without a selection, in Interact, with a modifier, on repeat or when already handled", () => {
    expect(lockKey(key("l"), [], false, [])).toBeNull();
    expect(lockKey(key("l"), [a], true, [])).toBeNull();
    expect(lockKey(key("l", { metaKey: true }), [a], false, [])).toBeNull();
    expect(lockKey(key("l", { ctrlKey: true }), [a], false, [])).toBeNull();
    expect(lockKey(key("l", { altKey: true }), [a], false, [])).toBeNull();
    expect(lockKey(key("L", { shiftKey: true }), [a], false, [])).toBeNull();
    expect(lockKey(key("l", { repeat: true }), [a], false, [])).toBeNull();
    expect(lockKey(key("l", { defaultPrevented: true }), [a], false, [])).toBeNull();
    expect(lockKey(key("l", { isComposing: true }), [a], false, [])).toBeNull();
    expect(lockKey(key("k"), [a], false, [])).toBeNull();
  });
});
