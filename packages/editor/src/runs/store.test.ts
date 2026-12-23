import { describe, expect, it } from "vitest";
import { createRunsStore, keepOptions, needsYou, optionsDecided, type Run } from "./store.js";

const run = (id: string, state: Run["state"], extra: Partial<Run> = {}): Run => ({ id, prompt: `prompt ${id}`, state, by: "me", at: 1000, ...extra });

describe("the runs store", () => {
  it("adds, patches and removes runs", () => {
    const s = createRunsStore();
    s.getState().add(run("a", "queued"));
    s.getState().add(run("b", "queued"));
    s.getState().patch("a", { state: "running", chat: "c1" });
    s.getState().remove("b");
    expect(s.getState().runs).toEqual([run("a", "running", { chat: "c1" })]);
  });
});

describe("versions wait for a pick", () => {
  const items = [
    { id: "a", letter: "A", frameId: "option-a" },
    { id: "b", letter: "B", frameId: "option-b" },
  ];
  const waiting = run("x", "running", { options: { items } });

  it("until one is kept", () => {
    expect(optionsDecided(waiting)).toBeNull();
    expect(needsYou(waiting)).toBe(true);
    expect(needsYou({ ...waiting, state: "landed", options: { items, picked: "b" } })).toBe(false);
  });

  it("or the page is kept as it is, once", () => {
    const patch = keepOptions(waiting, 5000);
    expect(patch).toMatchObject({ state: "stopped", endedAt: 5000, options: { kept: true, busy: false } });
    expect(needsYou({ ...waiting, ...patch })).toBe(false);
    expect(keepOptions({ ...waiting, ...patch })).toEqual({});
    expect(keepOptions({ ...waiting, options: { items, picked: "a" } })).toEqual({});
  });
});
