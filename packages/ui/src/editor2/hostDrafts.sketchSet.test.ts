// Make this ×3 on a drawing (#1314; master doc › PF-Explore 02 Sketch "one lo-fi draft; ×3 when you ask", Decisions ›
// Losing options): the three takes land as one explore set A, B, C side by side in the explore row, each with Pick, and a
// Pick decides only between the takes of its own set, never an older draft drawn on the same canvas.
import type { ExploreDraftRecord } from "@inspa/protocol";
import { describe, expect, it } from "vitest";
import { explorePeers, TAKE_GAP, withDrafts } from "./hostDrafts.js";

const rec = (id: string, asked: string, over: Partial<ExploreDraftRecord> = {}): ExploreDraftRecord => ({
  id,
  parent: null,
  intent: { asked, references: [] },
  fidelity: "lo-fi",
  createdAt: "2026-12-11T09:00:00Z",
  files: ["intent.md", "A.tsx"],
  ...over,
});
// An older single Make this on the same bare canvas, then a ×3 of a drawing.
const single = rec("sketch-q1", "make this");
const set = ["a", "b", "c"].map((l) => rec(`sketch-k2-${l}`, `make this (take ${l.toUpperCase()})`));
const screen = { id: "s1", name: "Invoices", route: "/invoices", x: 0, y: 0, w: 1280, h: 800, src: null };

describe("a ×3 sketch set on the canvas (#1314)", () => {
  it("lands as three explore frames A, B, C side by side, each with Pick over the other two only", () => {
    const d = withDrafts([screen], [], [single, ...set], null);
    const frames = d.frames.filter((f) => f.id.startsWith("explore:sketch-k2-"));
    expect(frames.map((f) => f.name)).toEqual(["make this (take A)", "make this (take B)", "make this (take C)"]);
    expect(new Set(frames.map((f) => f.y)).size).toBe(1);
    expect(frames[1]!.x - frames[0]!.x).toBe(frames[0]!.w + TAKE_GAP);
    expect(frames[2]!.x - frames[1]!.x).toBe(frames[0]!.w + TAKE_GAP);
    expect(d.facts["explore:sketch-k2-b"]?.pick).toEqual({ rejected: false, peers: ["explore:sketch-k2-a", "explore:sketch-k2-c"] });
    expect(d.facts["explore:sketch-k2-a"]?.pick?.peers).toEqual(["explore:sketch-k2-b", "explore:sketch-k2-c"]);
    // The older single draft is no peer of the set, and the set is none of its.
    expect(d.facts["explore:sketch-q1"]?.pick).toBeUndefined();
  });

  it("after Pick B: A and C are Rejected, off the row unless Drafts is on, and B has nothing left to pick over", () => {
    const lost = (l: string) => ({ rejected: { pick: "sketch-k2", option: l.toUpperCase(), won: "B", reasons: [] } });
    const picked = [single, { ...set[0]!, ...lost("a") }, set[1]!, { ...set[2]!, ...lost("c") }];
    const off = withDrafts([screen], [], picked, null);
    expect(off.frames.filter((f) => f.id.startsWith("explore:sketch-k2-")).map((f) => f.id)).toEqual(["explore:sketch-k2-b"]);
    expect(off.facts["explore:sketch-k2-b"]?.pick).toBeUndefined();
    const on = withDrafts([screen], [], picked, null, {}, [], [], true);
    expect(on.facts["explore:sketch-k2-a"]?.pick?.rejected).toBe(true);
    expect(on.facts["explore:sketch-k2-c"]?.pick?.rejected).toBe(true);
  });

  it("peers are the same stem and parent, and the letter must match the take it was asked as", () => {
    const over = (r: ExploreDraftRecord) => ({ ...r, parent: { route: "/invoices" } });
    const other = ["a", "b"].map((l) => rec(`sketch-z9-${l}`, `make this (take ${l.toUpperCase()})`));
    // `sketch-x` (a name whose suffix is one letter) is no take: it was asked as a single draft.
    const lone = rec("sketch-x", "make this");
    const all = [lone, ...set, ...other, over(rec("sketch-k2-d", "make this (take D)"))];
    expect(explorePeers(set[0]!, all).map((e) => e.id)).toEqual(["sketch-k2-b", "sketch-k2-c"]);
    expect(explorePeers(lone, all).map((e) => e.id)).toEqual([]);
  });
});
