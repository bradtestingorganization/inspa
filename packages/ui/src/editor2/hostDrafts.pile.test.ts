import type { Frame } from "@inspa/editor";
import type { ExploreDraftRecord } from "@inspa/protocol";
import { describe, expect, it } from "vitest";
import { explorePiles, pilePlaces, TAKE_GAP, withDrafts } from "./hostDrafts.js";

// DX-8 (#1313): the options that lost a pick made on a screen are that screen's explore pile.
const loser = (id: string, route: string | null, option = "A"): ExploreDraftRecord => ({
  id,
  parent: route ? { route } : null,
  intent: { asked: "Denser table", references: [] },
  fidelity: "real",
  createdAt: "2026-12-11T08:00:00Z",
  files: ["intent.md", "A.tsx"],
  rejected: { pick: "invoices", option, won: "B", reasons: ["too busy"] },
});
const frame = (id: string, route: string, x = 0, y = 0): Frame => ({ id, name: id, route, x, y, w: 1280, h: 800, src: null });

describe("explore piles (DX-8, #1313)", () => {
  it("gathers each screen's losers by the route the pick was made on", () => {
    const frames = [frame("f1", "/invoices"), frame("f2", "/clients", 1400)];
    const explore = [
      loser("invoices-a", "/invoices"),
      loser("invoices-c", "/invoices", "C"),
      loser("old", null),
      { ...loser("kept", "/invoices"), rejected: undefined },
    ];
    const piles = explorePiles(frames, explore);
    expect([...piles.keys()]).toEqual(["f1"]);
    expect(piles.get("f1")!.map((e) => e.id)).toEqual(["invoices-a", "invoices-c"]);
  });

  it("never puts a pile on an option frame or a take", () => {
    const frames = [frame("option-1", "/invoices"), frame("f1~take-A", "/invoices"), frame("f1", "/invoices")];
    expect([...explorePiles(frames, [loser("x-a", "/invoices")]).keys()]).toEqual(["f1"]);
  });

  it("withDrafts hands the piles out as frame ids, and keeps them while the losers are folded away", () => {
    const d = withDrafts([frame("f1", "/invoices")], [], [loser("invoices-a", "/invoices"), loser("invoices-c", "/invoices", "C")], null);
    expect(d.piles).toEqual({ f1: ["explore:invoices-a", "explore:invoices-c"] });
    expect(d.frames.map((f) => f.id)).toEqual(["f1"]);
  });

  it("unfolded, the losers lie beside their frame, top-aligned, at 60% with their Rejected chip", () => {
    const d = withDrafts([frame("f1", "/invoices")], [], [loser("invoices-a", "/invoices"), loser("invoices-c", "/invoices", "C")], null, {}, [], [], true);
    const a = d.frames.find((f) => f.id === "explore:invoices-a")!;
    const c = d.frames.find((f) => f.id === "explore:invoices-c")!;
    expect(a).toMatchObject({ x: 1280 + TAKE_GAP, y: 0 });
    expect(c.x).toBeGreaterThan(a.x + a.w);
    expect(c.y).toBe(0);
    expect(d.facts["explore:invoices-a"]?.pick).toMatchObject({ rejected: true, why: "too busy" });
  });

  it("no room beside the frame: the pile joins the explore row under everything", () => {
    const frames = [frame("f1", "/invoices"), frame("f2", "/clients", 1400)];
    const piles = explorePiles(frames, [loser("invoices-a", "/invoices")]);
    expect(pilePlaces(frames, piles).size).toBe(0);
    const d = withDrafts(frames, [], [loser("invoices-a", "/invoices")], null, {}, [], [], true);
    expect(d.frames.find((f) => f.id === "explore:invoices-a")!.y).toBeGreaterThan(800);
  });

  it("thrown away, the pile is gone", () => {
    expect(withDrafts([frame("f1", "/invoices")], [], [], null).piles).toEqual({});
  });
});
