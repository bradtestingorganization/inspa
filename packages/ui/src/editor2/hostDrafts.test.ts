// Rejected options on the new editor's canvas (#315; master doc › E04 FR-9, E11 RN-8, Decisions › Losing options): an
// explore draft that lost a pick is off the canvas unless Screens › Drafts is on; then it joins the explore row with
// its Rejected fact (the vote's reasons and the check pass's metrics), and the options still open keep Pick.
import type { ExploreDraftRecord } from "@inspa/protocol";
import { describe, expect, it } from "vitest";
import { exploreSetOf, THROW_AWAY_UNDO_MS, withDrafts } from "./hostDrafts.js";

const explore = (id: string, over: Partial<ExploreDraftRecord> = {}): ExploreDraftRecord => ({
  id,
  parent: null,
  intent: { asked: `Take ${id}`, references: [] },
  fidelity: "lo-fi",
  createdAt: "2026-11-29T22:00:00Z",
  files: ["intent.md", "A.tsx"],
  ...over,
});
const loser = explore("onb-a", {
  rejected: { pick: "onboarding", option: "A", won: "B", reasons: ["too busy", "weak on phone"], metrics: { onSystem: 0.916, contrastIssues: 2 } },
});
const open1 = explore("onb-c");
const open2 = explore("onb-d");
const screen = { id: "s1", name: "Invoices", route: "/invoices", x: 0, y: 0, w: 1280, h: 800, src: null };

describe("rejected options (RN-8, FR-9)", () => {
  it("are off the canvas while Screens › Drafts is off", () => {
    const d = withDrafts([screen], [], [loser, open1, open2], null);
    expect(d.frames.map((f) => f.id)).toEqual(["s1", "explore:onb-c", "explore:onb-d"]);
    expect(d.facts["explore:onb-a"]).toBeUndefined();
    expect(d.facts["explore:onb-c"]?.pick).toEqual({ rejected: false, peers: ["explore:onb-d"] });
  });

  it("join the explore row with Drafts on, marked Rejected with the vote's reasons and the metrics", () => {
    const d = withDrafts([screen], [], [loser, open1, open2], null, {}, [], [], true);
    expect(d.frames.map((f) => f.id)).toEqual(["s1", "explore:onb-a", "explore:onb-c", "explore:onb-d"]);
    expect(d.facts["explore:onb-a"]?.kind).toBe("explore");
    expect(d.facts["explore:onb-a"]?.pick).toEqual({
      rejected: true,
      why: "too busy; weak on phone",
      metrics: ["92% on-system", "2 contrast issues"],
      peers: [],
    });
    // The options still open never count a rejected one as a peer to pick over.
    expect(d.facts["explore:onb-c"]?.pick?.peers).toEqual(["explore:onb-d"]);
    const ys = new Set(d.frames.filter((f) => f.id.startsWith("explore:")).map((f) => f.y));
    expect(ys.size).toBe(1);
  });

  it("say nothing on a rejection with no reasons or metrics", () => {
    const bare = explore("onb-b", { rejected: { pick: "onboarding", option: "B", reasons: [] } });
    const d = withDrafts([], [], [bare], null, {}, [], [], true);
    expect(d.facts["explore:onb-b"]?.pick).toEqual({ rejected: true, peers: [] });
  });
});

describe("explore sets are free to throw away (DX-6, #1257)", () => {
  const takes = ["plans-a", "plans-b", "plans-c"].map((id) => explore(id));
  it("gives each take of one ask its set, so the frame menu offers Throw away the set", () => {
    const d = withDrafts([], [], [...takes, explore("loose")], null);
    for (const t of takes) expect(d.facts[`explore:${t.id}`]?.exploreSet).toEqual({ name: "plans", size: 3 });
    // A draft alone has no set: Throw away covers it.
    expect(d.facts["explore:loose"]?.exploreSet).toBeUndefined();
  });

  it("counts a pick's losers in the set, hidden or not", () => {
    const lost = (id: string, option: string) => explore(id, { rejected: { pick: "plans", option, reasons: [] } });
    const all = [lost("plans-a", "A"), explore("plans-b"), lost("plans-c", "C")];
    expect(exploreSetOf(all, all[1]!)).toEqual({ name: "plans", size: 3 });
    expect(exploreSetOf(all, all[0]!)).toEqual({ name: "plans", size: 3 });
    expect(THROW_AWAY_UNDO_MS).toBe(10_000);
  });
});
