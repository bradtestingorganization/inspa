import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { canvasWheelTarget } from "./CanvasVerbs.js";
import type { Screen } from "./canvasModel.js";
import { forwardsKey, isWheelKey, parseKeyPointer } from "./protocol.js";
import { shortcutOf, SHORTCUTS } from "./commands.js";
import { type VerbId, VERBS } from "./palette/verbs.js";
import { slicePosition, useWheel, WHEEL_DEAD_ZONE, WHEEL_HOLD_MS, wheelSlice, type WheelTarget } from "./Wheel.js";

afterEach(cleanup);

/** A pointer offset `r` px from the centre at `deg` degrees, clockwise from the top. */
const at = (deg: number, r = 80): [number, number] => {
  const a = (deg * Math.PI) / 180;
  return [Math.sin(a) * r, -Math.cos(a) * r];
};

describe("wheelSlice: hit-testing by angle (#1360)", () => {
  it("six slices clockwise from the top, in the verbs' order", () => {
    expect(VERBS.map((v) => v.id)).toEqual(["ask", "options", "note", "ticket", "check", "open"]);
    for (const [i, deg] of [0, 60, 120, 180, 240, 300].entries()) expect(wheelSlice(...at(deg)), `${deg}°`).toBe(i);
  });

  it("each slice is 60° wide, centred on its position", () => {
    // Ask is from -30° to 30°.
    expect(wheelSlice(...at(-29))).toBe(0);
    expect(wheelSlice(...at(29))).toBe(0);
    expect(wheelSlice(...at(31))).toBe(1);
    expect(wheelSlice(...at(89))).toBe(1);
    expect(wheelSlice(...at(91))).toBe(2);
    expect(wheelSlice(...at(149))).toBe(2);
    expect(wheelSlice(...at(151))).toBe(3);
    expect(wheelSlice(...at(209))).toBe(3);
    expect(wheelSlice(...at(211))).toBe(4);
    expect(wheelSlice(...at(269))).toBe(4);
    expect(wheelSlice(...at(271))).toBe(5);
    expect(wheelSlice(...at(329))).toBe(5);
    expect(wheelSlice(...at(331))).toBe(0);
  });

  it("straight up, right, down and left", () => {
    expect(wheelSlice(0, -100)).toBe(0); // up: Ask
    // An edge belongs to the slice that starts there (going clockwise).
    expect(wheelSlice(100, 0)).toBe(2); // right is 90°, the edge between Options and Note: Note starts there
    expect(wheelSlice(0, 100)).toBe(3); // down: Ticket
    expect(wheelSlice(-100, 0)).toBe(5); // left is 270°, the edge between Check and Open: Open starts there
  });

  it("the centre is a dead zone, at any angle; the distance past it doesn't matter", () => {
    expect(wheelSlice(0, 0)).toBeNull();
    for (const deg of [0, 45, 170, 300]) {
      expect(wheelSlice(...at(deg, WHEEL_DEAD_ZONE - 1))).toBeNull();
      expect(wheelSlice(...at(deg, WHEEL_DEAD_ZONE + 1))).not.toBeNull();
      expect(wheelSlice(...at(deg, 2000))).toBe(wheelSlice(...at(deg, 60)));
    }
    expect(wheelSlice(Number.NaN, 4)).toBeNull();
  });

  it("works for another number of slices", () => {
    expect([0, 90, 180, 270].map((d) => wheelSlice(...at(d), 4))).toEqual([0, 1, 2, 3]);
    expect(wheelSlice(...at(44), 4)).toBe(0);
    expect(wheelSlice(...at(46), 4)).toBe(1);
  });

  it("each label sits in the middle of its own slice", () => {
    VERBS.forEach((_v, i) => {
      const p = slicePosition(i);
      expect(wheelSlice(p.x, p.y)).toBe(i);
    });
    expect(slicePosition(0).x).toBe(0);
    expect(slicePosition(0).y).toBeLessThan(0);
  });
});

describe("the keys (#1359, #1360)", () => {
  const ev = (key: string, mods: Partial<{ metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean }> = {}) => ({ key, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...mods });
  it("T is Create a ticket and Q is the wheel, bare keys only", () => {
    expect(shortcutOf(ev("t"))).toBe("ticket");
    expect(shortcutOf(ev("q"))).toBe("wheel");
    expect(shortcutOf(ev("Q"))).toBe("wheel");
    expect(shortcutOf(ev("q", { shiftKey: true }))).toBeNull();
    expect(shortcutOf(ev("t", { metaKey: true }))).toBeNull();
    // Tidy up keeps ⌥⇧T.
    expect(shortcutOf(ev("t", { altKey: true, shiftKey: true }))).toBe("tidy-up");
    expect(SHORTCUTS.find((s) => s.id === "wheel")?.keys).toBe("q");
    expect(SHORTCUTS.find((s) => s.id === "ticket")?.keys).toBe("t");
  });

  it("the overlay forwards them only while selecting, never from a field; Q's release too", () => {
    expect(forwardsKey(ev("t"), true)).toBe(true);
    expect(forwardsKey(ev("q"), true)).toBe(true);
    expect(forwardsKey(ev("t"), false)).toBe(false);
    expect(forwardsKey(ev("q"), false)).toBe(false);
    expect(forwardsKey({ ...ev("q"), target: { tagName: "INPUT" } }, true)).toBe(false);
    expect(isWheelKey(ev("q"))).toBe(true);
    expect(isWheelKey(ev("Q"))).toBe(true);
    expect(isWheelKey(ev("q", { ctrlKey: true }))).toBe(false);
    expect(isWheelKey(ev("b"))).toBe(false);
  });

  it("parseKeyPointer keeps a well-formed pointer", () => {
    expect(parseKeyPointer({ x: 10, y: 20, nodeId: "n3", label: "<Button>", instance: true, junk: 1 })).toEqual({ x: 10, y: 20, nodeId: "n3", label: "<Button>", instance: true });
    expect(parseKeyPointer({ x: 10, y: 20 })).toEqual({ x: 10, y: 20 });
    expect(parseKeyPointer({ x: "10", y: 20 })).toBeUndefined();
    expect(parseKeyPointer(null)).toBeUndefined();
  });
});

describe("useWheel: hold, move, release (#1360)", () => {
  const ran = vi.fn<(verb: VerbId) => void>();
  const TARGET: WheelTarget = {
    level: "screen",
    label: "/invoices",
    actions: {
      ask: { run: () => ran("ask") },
      options: { reason: "Options need one element" },
      note: { reason: "Notes are pinned to elements" },
      ticket: { run: () => ran("ticket") },
      check: { reason: "Open the screen" },
      open: { run: () => ran("open") },
    },
  };
  let wheel: ReturnType<typeof useWheel<undefined>>;
  function Harness({ target = TARGET }: { target?: WheelTarget | null }) {
    wheel = useWheel({ target: () => target });
    return <>{wheel.layer}</>;
  }
  // jsdom has no PointerEvent: a MouseEvent of that type carries the coordinates.
  const move = (x: number, y: number) => fireEvent(screen.getByTestId("wheel-layer"), new MouseEvent("pointermove", { bubbles: true, clientX: x, clientY: y }));

  beforeEach(() => {
    vi.useFakeTimers();
    ran.mockClear();
  });
  afterEach(() => vi.useRealTimers());

  it("is drawn after the hold threshold, at the pointer, with the target's name and all six slices", () => {
    render(<Harness />);
    act(() => wheel.hold({ x: 300, y: 200 }));
    expect(screen.getByTestId("wheel-layer").getAttribute("aria-hidden")).toBe("true");
    expect(screen.queryByTestId("wheel")).toBeNull();
    act(() => void vi.advanceTimersByTime(WHEEL_HOLD_MS - 1));
    expect(screen.queryByTestId("wheel")).toBeNull();
    act(() => void vi.advanceTimersByTime(1));
    const el = screen.getByTestId("wheel");
    expect(el.style.left).toBe("300px");
    expect(el.style.top).toBe("200px");
    expect(screen.getByTestId("wheel-centre").textContent).toBe("Screen/invoices");
    for (const v of VERBS) expect(screen.getByTestId(`wheel-${v.id}`).textContent).toBe(v.label);
    // Dimmed, never removed: the positions hold.
    expect(screen.getByTestId("wheel-options").getAttribute("data-disabled")).toBe("true");
    expect(screen.getByTestId("wheel-ask").getAttribute("data-disabled")).toBeNull();
    // Nothing to tab to.
    expect(screen.getByTestId("wheel-layer").querySelector("button, a, input, [tabindex]")).toBeNull();
  });

  it("releasing over a slice runs it; the wheel closes", () => {
    render(<Harness />);
    act(() => wheel.hold({ x: 300, y: 200 }));
    act(() => void vi.advanceTimersByTime(WHEEL_HOLD_MS));
    move(300, 280); // straight down: Ticket
    expect(screen.getByTestId("wheel").getAttribute("data-over")).toBe("ticket");
    expect(screen.getByTestId("wheel-ticket").getAttribute("data-active")).toBe("true");
    act(() => wheel.release());
    expect(ran.mock.calls).toEqual([["ticket"]]);
    expect(screen.queryByTestId("wheel-layer")).toBeNull();
  });

  it("releasing in the centre does nothing", () => {
    render(<Harness />);
    act(() => wheel.hold({ x: 300, y: 200 }));
    act(() => void vi.advanceTimersByTime(WHEEL_HOLD_MS));
    move(305, 195);
    act(() => wheel.release());
    expect(ran).not.toHaveBeenCalled();
    expect(screen.queryByTestId("wheel-layer")).toBeNull();
  });

  it("a dimmed slice is inert", () => {
    render(<Harness />);
    act(() => wheel.hold({ x: 300, y: 200 }));
    act(() => void vi.advanceTimersByTime(WHEEL_HOLD_MS));
    move(370, 160); // 60°: Options
    expect(screen.getByTestId("wheel").getAttribute("data-over")).toBe("options");
    expect(screen.getByTestId("wheel-options").getAttribute("data-active")).toBeNull();
    act(() => wheel.release());
    expect(ran).not.toHaveBeenCalled();
  });

  it("a flick toward a slice before the wheel is drawn runs it", () => {
    render(<Harness />);
    act(() => wheel.hold({ x: 300, y: 200 }));
    act(() => void vi.advanceTimersByTime(60));
    move(300, 120); // up: Ask
    expect(screen.queryByTestId("wheel")).toBeNull();
    act(() => wheel.release());
    expect(ran.mock.calls).toEqual([["ask"]]);
    // The timer is gone with it: nothing is drawn later.
    act(() => void vi.advanceTimersByTime(WHEEL_HOLD_MS * 2));
    expect(screen.queryByTestId("wheel-layer")).toBeNull();
  });

  it("the Q key's release in this window, Escape and a second key-down", () => {
    render(<Harness />);
    act(() => wheel.hold({ x: 300, y: 200 }));
    // The key repeats while it is held: the wheel stays where it opened.
    act(() => wheel.hold({ x: 900, y: 900 }));
    act(() => void vi.advanceTimersByTime(WHEEL_HOLD_MS));
    expect(screen.getByTestId("wheel").style.left).toBe("300px");
    move(230, 160); // 300°: Open
    fireEvent.keyUp(window, { key: "q" });
    expect(ran.mock.calls).toEqual([["open"]]);

    act(() => wheel.hold({ x: 300, y: 200 }));
    act(() => void vi.advanceTimersByTime(WHEEL_HOLD_MS));
    move(300, 120);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByTestId("wheel-layer")).toBeNull();
    fireEvent.keyUp(window, { key: "q" });
    expect(ran).toHaveBeenCalledTimes(1);
  });

  it("opens where the pointer is first heard when that wasn't known (the pointer was over the app's frame)", () => {
    render(<Harness />);
    act(() => wheel.hold());
    act(() => void vi.advanceTimersByTime(WHEEL_HOLD_MS));
    expect(screen.queryByTestId("wheel")).toBeNull();
    move(500, 400);
    expect(screen.getByTestId("wheel").style.left).toBe("500px");
    move(500, 320);
    act(() => wheel.release());
    expect(ran.mock.calls).toEqual([["ask"]]);
  });

  it("with nothing under the pointer no wheel is drawn and nothing runs", () => {
    render(<Harness target={null} />);
    act(() => wheel.hold({ x: 300, y: 200 }));
    act(() => void vi.advanceTimersByTime(WHEEL_HOLD_MS));
    expect(screen.queryByTestId("wheel")).toBeNull();
    move(300, 120);
    act(() => wheel.release());
    expect(ran).not.toHaveBeenCalled();
  });
});

describe("the wheel on the canvas home (#1360)", () => {
  const s: Screen = { id: "s1", route: "/invoices", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 };
  const dimmed = (t: WheelTarget) => VERBS.filter((v) => "reason" in t.actions[v.id]).map((v) => v.id);

  it("a screen: Ask, Ticket and Open run; Options, Note and Check are dimmed", () => {
    const ask = vi.fn();
    const open = vi.fn();
    const ticket = vi.fn();
    const t = canvasWheelTarget(s, { sessionName: "Polish", ask, open, ticket, up: vi.fn(), check: vi.fn() });
    expect(t).toMatchObject({ level: "screen", label: "/invoices" });
    expect(dimmed(t)).toEqual(["options", "note", "check"]);
    for (const id of ["ask", "ticket", "open"] as const) (t.actions[id] as { run: () => void }).run();
    expect(ask).toHaveBeenCalledWith(s);
    expect(ticket).toHaveBeenCalledWith(s);
    expect(open).toHaveBeenCalledWith(s);
  });

  it("the session, over empty canvas: Open goes up one level and Check opens the session's check", () => {
    const up = vi.fn();
    const check = vi.fn();
    const ask = vi.fn();
    const t = canvasWheelTarget(null, { sessionName: "Polish", ask, open: vi.fn(), ticket: vi.fn(), up, check });
    expect(t).toMatchObject({ level: "session", label: "Polish" });
    expect(dimmed(t)).toEqual(["options", "note"]);
    (t.actions.open as { run: () => void }).run();
    (t.actions.check as { run: () => void }).run();
    (t.actions.ask as { run: () => void }).run();
    expect(up).toHaveBeenCalled();
    expect(check).toHaveBeenCalled();
    expect(ask).toHaveBeenCalledWith(null);
    // Without them the slices are dimmed, with a reason, never missing.
    const bare = canvasWheelTarget(null, { sessionName: "Polish", ask, open: vi.fn() });
    expect(dimmed(bare)).toEqual(["options", "note", "ticket", "check", "open"]);
    expect(Object.keys(bare.actions)).toEqual(VERBS.map((v) => v.id));
  });
});
