import { describe, expect, it } from "vitest";
import type { ElementRef } from "../overlay/selection.js";
import { newlyLanded, washTargets } from "./landed.js";
import type { Run } from "./store.js";

const run = (id: string, state: Run["state"], endedAt?: number, src?: string): Run => ({ id, prompt: id, state, by: "you", at: 1, endedAt, src });
const el = (src: string, nth = 0): ElementRef => ({ frameId: "f1", src, nth, box: { x: 1, y: 2, width: 3, height: 4 }, name: "th", isComponent: false });

describe("RN-9 landed wash", () => {
  it("washes a run once when it lands, not again while it stays landed", () => {
    const running = [run("a", "running"), run("b", "landed", 5)];
    const landed = [run("a", "landed", 9), run("b", "landed", 5)];
    expect(newlyLanded(landed, running).map((r) => r.id)).toEqual(["a"]);
    expect(newlyLanded(landed, landed)).toEqual([]);
  });

  it("washes again when a retried run lands a second time", () => {
    expect(newlyLanded([run("a", "landed", 20)], [run("a", "landed", 9)]).map((r) => r.id)).toEqual(["a"]);
  });

  it("does not wash failed or stopped runs", () => {
    expect(newlyLanded([run("a", "failed", 9), run("b", "stopped", 9)], [run("a", "running"), run("b", "running")])).toEqual([]);
  });

  it("lands on the selected elements written at the run's source, every one of them", () => {
    const sel = [el("src/T.tsx:4:11", 0), el("src/T.tsx:4:11", 1), el("src/T.tsx:9:3")];
    expect(washTargets({ src: "src/T.tsx:4:11" }, sel).map((e) => e.nth)).toEqual([0, 1]);
  });

  it("matches a relative source against the frame's absolute one", () => {
    expect(washTargets({ src: "src/T.tsx:4:11" }, [el("/app/src/T.tsx:4:11")])).toHaveLength(1);
    expect(washTargets({ src: "rc/T.tsx:4:11" }, [el("/app/src/T.tsx:4:11")])).toHaveLength(0);
  });

  it("washes nothing when the run's element isn't in the canvas's selection, or the run has no source", () => {
    expect(washTargets({ src: "src/T.tsx:4:11" }, [el("src/T.tsx:9:3")])).toEqual([]);
    expect(washTargets({}, [el("src/T.tsx:4:11")])).toEqual([]);
  });
});
