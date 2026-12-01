import { describe, expect, it } from "vitest";
import type { Frame } from "../doc.js";
import type { ElementRef } from "../overlay/selection.js";
import { editingSay, editingTargets, PULSE_MS, workingFrames } from "./editing.js";
import type { Run } from "./store.js";

const run = (o: Partial<Run>): Run => ({ id: "r1", prompt: "p", state: "running", by: "you", at: 0, ...o });
const frame = (id: string, route: string, o: Partial<Frame> = {}): Frame => ({ id, name: id, route, x: 0, y: 0, w: 1, h: 1, src: "/", ...o });
const el = (src: string): ElementRef => ({ frameId: "f1", src, nth: 0, box: { x: 0, y: 0, width: 1, height: 1 }, name: "Button", isComponent: false });
const frames = [frame("f1", "/a"), frame("f2", "/b"), frame("d", "/a", { draft: true })];

describe("editingTargets", () => {
  it("rings the selected element at the run's src", () => {
    const t = editingTargets([run({ src: "a.tsx:3" })], [el("a.tsx:3"), el("b.tsx:1")], frames, 0);
    expect(t).toHaveLength(1);
    expect(t[0]).toMatchObject({ phase: "working", name: "Button", frameId: "f1" });
  });
  it("rings the frames at the route when no element matches, skipping drafts", () => {
    const t = editingTargets([run({ route: "/a" })], [], frames, 0);
    expect(t.map((x) => [x.frameId, x.el])).toEqual([["f1", null]]);
  });
  it("a screen run rings its frame even when an element at its file is selected", () => {
    const t = editingTargets([run({ src: "a.tsx:3", route: "/a", scope: "screen" })], [el("a.tsx:3")], frames, 0);
    expect(t.map((x) => x.el)).toEqual([null]);
  });
  it("a project-level run rings nothing", () => {
    expect(editingTargets([run({})], [], frames, 0)).toEqual([]);
  });
  it("never rings a locked element", () => {
    expect(editingTargets([run({ src: "a.tsx:3" })], [el("a.tsx:3")], frames, 0, ["a.tsx:3"])).toEqual([]);
  });
  it("a run waiting on you or still queued is not editing", () => {
    expect(editingTargets([run({ route: "/a", question: { id: "q", text: "?" } }), run({ id: "r2", route: "/a", state: "queued" })], [], frames, 0)).toEqual(
      [],
    );
  });
  it("pulses landed and failed briefly, then goes", () => {
    const landed = run({ route: "/a", state: "landed", endedAt: 1000 });
    expect(editingTargets([landed], [], frames, 1000 + PULSE_MS - 1)[0]?.phase).toBe("landed");
    expect(editingTargets([landed], [], frames, 1000 + PULSE_MS)).toEqual([]);
    expect(editingTargets([{ ...landed, state: "failed" }], [], frames, 1100)[0]?.phase).toBe("failed");
  });
  it("lists working frames and says what happens", () => {
    const t = editingTargets([run({ route: "/b", agent: "Claude" })], [], frames, 0);
    expect([...workingFrames(t)]).toEqual(["f2"]);
    expect(editingSay(t[0]!)).toBe("Claude is editing f2");
  });
});
