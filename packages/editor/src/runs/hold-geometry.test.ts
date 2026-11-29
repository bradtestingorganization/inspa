import { describe, expect, it } from "vitest";
import type { ElementRef } from "../overlay/selection.js";
import { holdChip, holds, holdsNow, wasHeld } from "./hold-geometry.js";
import type { Run } from "./store.js";

const SRC = "src/T.tsx:4:11";
const run = (id: string, state: Run["state"], extra: Partial<Run> = {}): Run => ({ id, prompt: id, state, by: "you", at: 1, src: SRC, ...extra });
const el = (src: string, nth = 0): ElementRef => ({
  frameId: "f1",
  src,
  nth,
  box: { x: 1, y: 2, width: 3, height: 4 },
  name: "th",
  isComponent: false,
});

describe("RN-4 canvas hold", () => {
  it("holds while a run runs or lands, never while it is queued, ended or waiting on you", () => {
    expect(holdsNow(run("a", "running"))).toBe(true);
    expect(holdsNow(run("a", "landing"))).toBe(true);
    for (const s of ["queued", "waiting", "landed", "failed", "stopped", "conflict"] as const) expect(holdsNow(run("a", s))).toBe(false);
    expect(holdsNow(run("a", "running", { needs: { kind: "approval" } as Run["needs"] }))).toBe(false);
  });

  it("holds the selected elements written at the run's source, every one of them", () => {
    const h = holds([run("a", "running"), run("b", "queued")], [el(SRC, 0), el(SRC, 1), el("src/T.tsx:9:3")]);
    expect(h.map((x) => [x.run.id, x.el.nth])).toEqual([
      ["a", 0],
      ["a", 1],
    ]);
    expect(new Set(h.map((x) => x.key)).size).toBe(2);
  });

  it("never holds a locked element", () => {
    const keyOf = (src: string) => src.split(":").slice(0, 2).join(":");
    expect(holds([run("a", "running")], [el(SRC)], ["src/T.tsx:4"], keyOf)).toEqual([]);
    expect(holds([run("a", "running")], [el(SRC)], ["src/T.tsx:9"], keyOf)).toHaveLength(1);
  });

  it("knows a landing run held its element just before, so the aura collapses into the wash", () => {
    expect(wasHeld(run("a", "landed"), [run("a", "running")])).toBe(true);
    expect(wasHeld(run("a", "landed"), [run("a", "queued")])).toBe(false);
    expect(wasHeld(run("a", "landed"), [])).toBe(false);
  });

  it("names whose run, the agent, the file and the step; only what is known", () => {
    expect(
      holdChip(
        run("a", "running", {
          agent: "Claude",
          file: "InvoiceTable.tsx",
          step: 2,
          parts: 3,
        }),
        el(SRC),
        "you",
      ),
    ).toEqual({
      agent: "Claude",
      rest: "You · InvoiceTable.tsx · step 2 of 3",
      avatar: null,
    });
    expect(holdChip(run("a", "running"), el(SRC), "you")).toEqual({
      agent: "Agent",
      rest: "You · on th",
      avatar: null,
    });
  });

  it("shows a teammate's run the same way, with their initial", () => {
    const c = holdChip(run("a", "running", { by: "p2", byName: "maya", agent: "Codex" }), el(SRC), "you");
    expect(c).toEqual({ agent: "Codex", rest: "maya · on th", avatar: "M" });
  });
});
