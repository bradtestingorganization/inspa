// SF-4 (#585): three at most, 5 s each, every timer paused while the pointer is on the stack, Undo runs once, no full stop.
import { describe, expect, it, vi } from "vitest";
import { createToastQueue, MAX_TOASTS, TOAST_ACTION_MS, TOAST_MS, toastText, type ToastClock } from "./toasts.js";

function fakeClock() {
  let now = 0;
  let seq = 0;
  const timers = new Map<number, { at: number; fn: () => void }>();
  const clock: ToastClock = {
    now: () => now,
    setTimeout: (fn, ms) => {
      const id = ++seq;
      timers.set(id, { at: now + ms, fn });
      return id;
    },
    clearTimeout: (t) => void timers.delete(t as number),
  };
  const advance = (ms: number) => {
    now += ms;
    for (const [id, t] of [...timers].sort((a, b) => a[1].at - b[1].at)) {
      if (t.at > now) continue;
      timers.delete(id);
      t.fn();
    }
  };
  return { clock, advance };
}

describe("SF-4 toasts", () => {
  it("stacks three at most: a fourth pushes out the oldest", () => {
    const q = createToastQueue(fakeClock().clock);
    for (const t of ["One moved", "Two moved", "Three moved", "Four moved"]) q.toast(t);
    expect(MAX_TOASTS).toBe(3);
    expect(q.list().map((t) => t.text)).toEqual(["Two moved", "Three moved", "Four moved"]);
  });

  it("keeps a toast as long as it asks (DX-6: a throw-away's Undo stays 10 s)", () => {
    const { clock, advance } = fakeClock();
    const q = createToastQueue(clock);
    q.toast("Threw away plans-c", { undo: () => undefined, ms: 10_000 });
    advance(TOAST_ACTION_MS);
    expect(q.list()).toHaveLength(1);
    advance(10_000 - TOAST_ACTION_MS);
    expect(q.list()).toHaveLength(0);
  });

  it("expires each toast after 5 s", () => {
    const { clock, advance } = fakeClock();
    const q = createToastQueue(clock);
    q.toast("Option B picked");
    advance(TOAST_MS - 1);
    expect(q.list()).toHaveLength(1);
    advance(1);
    expect(TOAST_MS).toBe(5000);
    expect(q.list()).toHaveLength(0);
  });

  it("pauses every timer while the pointer is on the stack and keeps the time left", () => {
    const { clock, advance } = fakeClock();
    const q = createToastQueue(clock);
    q.toast("Option B picked");
    advance(3000);
    q.pause();
    advance(60_000);
    expect(q.list()).toHaveLength(1);
    q.resume();
    advance(1999);
    expect(q.list()).toHaveLength(1);
    advance(1);
    expect(q.list()).toHaveLength(0);
  });

  it("runs Undo once and closes the toast; the text drops its full stop", () => {
    const q = createToastQueue(fakeClock().clock);
    const undo = vi.fn();
    const id = q.toast("Arranged by flow.", { undo });
    expect(q.list()[0]?.text).toBe("Arranged by flow");
    q.undo(id);
    q.undo(id);
    expect(undo).toHaveBeenCalledTimes(1);
    expect(q.list()).toHaveLength(0);
    expect(toastText("Loading...")).toBe("Loading...");
  });
});

describe("T-SF-03 (V3-11 SF-4): a toast with an action lives 8 s", () => {
  it("5 s plain, 8 s with Undo or an action", () => {
    expect(TOAST_MS).toBe(5000);
    expect(TOAST_ACTION_MS).toBe(8000);
    const { clock, advance } = fakeClock();
    const q = createToastQueue(clock);
    q.toast("Link copied");
    q.toast("Overdue rows louder landed", { undo: () => {} });
    q.toast("Checks found 2 issues", { action: { label: "Show", run: () => {} } });
    advance(5000);
    expect(q.list().map((t) => t.text)).toEqual(["Overdue rows louder landed", "Checks found 2 issues"]);
    advance(3000);
    expect(q.list()).toHaveLength(0);
  });
});
