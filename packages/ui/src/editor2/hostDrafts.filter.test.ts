import type { ExploreDraftRecord } from "@inspa/protocol";
import { describe, expect, it } from "vitest";
import { dimmedUnder, withDrafts } from "./hostDrafts.js";

const screen = { id: "s1", name: "Invoices", route: "/invoices", x: 0, y: 0, w: 1280, h: 800, src: null };
const take = (l: string): ExploreDraftRecord => ({
  id: `invoices-x3-${l.toLowerCase()}`,
  parent: { route: "/invoices" },
  intent: { asked: `Make it calmer (take ${l})`, references: [] },
  fidelity: "lo-fi",
  createdAt: "2026-12-13T03:00:00Z",
  files: ["intent.md", "A.tsx"],
});
const set = ["A", "B", "C"].map(take);

describe("withDrafts: the Explore badge and the drafts filter (#1935)", () => {
  it("each take of a ×3 set carries its badge in its facts", () => {
    const { facts } = withDrafts([screen], [], set, null);
    expect(set.map((r) => facts[`explore:${r.id}`]?.exploreBadge)).toEqual(["Invoices · A", "Invoices · B", "Invoices · C"]);
  });

  it("screens leaves the explore drafts off and the screen where it was; all and drafts keep them", () => {
    const at = (f: Parameters<typeof withDrafts>[9]) => withDrafts([screen], [], set, null, {}, [], [], false, {}, f).frames;
    expect(at("screens")).toEqual([screen]);
    expect(at("all").map((f) => f.id)).toEqual(["s1", ...set.map((r) => `explore:${r.id}`)]);
    expect(at("drafts")).toEqual(at("all"));
  });

  it("drafts dims real screens only: never an explore draft, a take, an option or a screen draft", () => {
    expect(dimmedUnder("drafts", { id: "s1" }, { kind: "route" })).toBe(true);
    expect(dimmedUnder("drafts", { id: "s2" }, { kind: "pinned" })).toBe(true);
    expect(dimmedUnder("drafts", { id: "explore:x" }, { kind: "explore" })).toBe(false);
    expect(dimmedUnder("drafts", { id: "s1~take-B" }, { kind: "route" })).toBe(false);
    expect(dimmedUnder("drafts", { id: "option-v1" }, { kind: "route" })).toBe(false);
    expect(dimmedUnder("drafts", { id: "bd:1", draft: true }, { kind: "draft" })).toBe(false);
    expect(dimmedUnder("all", { id: "s1" }, { kind: "route" })).toBe(false);
    expect(dimmedUnder("screens", { id: "s1" }, { kind: "route" })).toBe(false);
  });
});
