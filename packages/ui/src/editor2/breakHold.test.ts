import { describe, expect, it } from "vitest";
import { createBreakHold, GRACE_MS, LINGER_MS, MAX_HOLD_MS } from "./breakHold.js";

function setup(pictures: string[] = ["a"]) {
  const s = { t: 0, working: false };
  const hold = createBreakHold({ now: () => s.t, working: () => s.working, canKeep: (id, busy) => pictures.includes(id) || busy });
  return { s, hold };
}

describe("a break in the middle of a change", () => {
  it("a page: held after a change, told when it stays, and told stays told", () => {
    const { s, hold } = setup();
    hold.changed();
    expect(hold.look(["a"], null)).toMatchObject({ covers: { a: "updating" }, pending: true });
    s.t = GRACE_MS - 1;
    expect(hold.look(["a"], null).crashes.has("a")).toBe(true);
    s.t = GRACE_MS;
    expect(hold.look(["a"], null)).toMatchObject({ covers: {}, pending: false });
    hold.changed();
    expect(hold.look(["a"], null).crashes.size).toBe(0);
  });

  it("told at once with no change behind it, or with no picture to show instead", () => {
    const { s, hold } = setup();
    expect(hold.look(["a"], null).crashes.size).toBe(0);
    s.t = 100;
    hold.changed();
    expect(hold.look(["b"], null)).toMatchObject({ covers: {}, pending: false });
  });

  it("held as long as the agent works, then for the grace after it", () => {
    const { s, hold } = setup([]);
    s.working = true;
    hold.look(["b"], "broken");
    s.t = MAX_HOLD_MS * 10;
    expect(hold.look(["b"], "broken")).toMatchObject({ build: true, covers: { b: "updating" } });
    s.working = false;
    s.t += GRACE_MS;
    expect(hold.look(["b"], "broken")).toMatchObject({ build: false, covers: {} });
  });

  it("changes without end hold nothing for ever", () => {
    const { s, hold } = setup();
    for (; s.t < MAX_HOLD_MS; s.t += 1000) {
      hold.changed();
      expect(hold.look(["a"], null).crashes.has("a")).toBe(true);
    }
    hold.changed();
    expect(hold.look(["a"], null).crashes.has("a")).toBe(false);
  });

  it("a build broken from the start is told at once; one that breaks later after the grace, its page still covered", () => {
    expect(setup().hold.look([], "broken").build).toBe(false);
    const { s, hold } = setup();
    hold.look([], null);
    hold.gone("a");
    expect(hold.look([], "broken")).toMatchObject({ build: true, covers: { a: "updating" } });
    s.t = GRACE_MS;
    expect(hold.look([], "broken")).toMatchObject({ build: false, covers: { a: "broken" } });
  });

  it("a page that is back keeps its picture a moment, as a new load may break again", () => {
    const { s, hold } = setup();
    hold.changed();
    hold.gone("a");
    hold.look([], null);
    hold.back("a");
    expect(hold.look([], null).covers).toEqual({ a: "updating" });
    s.t = LINGER_MS;
    expect(hold.look([], null)).toMatchObject({ covers: {}, pending: false });
  });
});
