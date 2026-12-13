import type { ExploreDraftRecord } from "@inspa/protocol";
import { describe, expect, it } from "vitest";
import {
  draftFrames,
  exploreDraftFrame,
  harnessSrc,
  metricWords,
  REJECTED_LABEL,
  REJECTED_OPACITY,
  rejectedChip,
  screenDraftFrame,
  shownDraftFrames,
  stateNameOf,
} from "./draftFrames.js";
import { gitWordsIn } from "./shell.js";

const APP = "http://127.0.0.1:5173/";
const proto = { slug: "stat-card-dense", file: "inspa/drafts/stat-card-dense/A.tsx", route: "/__inspa/proto/stat-card-dense" };

const explore = (over: Partial<ExploreDraftRecord> = {}): ExploreDraftRecord => ({
  id: "onboarding-a",
  parent: null,
  intent: { asked: "Stat-first, two cards", references: [] },
  fidelity: "lo-fi",
  createdAt: "2026-11-29T22:00:00Z",
  files: ["intent.md", "A.tsx"],
  ...over,
});
const loser = explore({
  rejected: {
    pick: "onboarding",
    option: "A",
    won: "B",
    reasons: ["too busy", " weak on phone "],
    metrics: { onSystem: 0.916, contrastIssues: 2, a11yFindings: 1 },
  },
});

describe("screen drafts render through the harness (FR-9)", () => {
  it("loads the draft's harness page on the app and names its file in the header", () => {
    const f = screenDraftFrame(proto, APP);
    expect(f.src).toBe("http://127.0.0.1:5173/__inspa/proto/stat-card-dense");
    expect(f.facts).toEqual({ kind: "draft", file: "inspa/drafts/stat-card-dense/A.tsx" });
    expect(f.name).toBe("Stat card dense");
    expect(f.hidden).toBe(false);
    expect(f.rejected).toBeUndefined();
  });

  it("has no page while the app isn't running", () => {
    expect(screenDraftFrame(proto, null).src).toBeNull();
    expect(harnessSrc("not a url", "/x")).toBeNull();
    expect(harnessSrc(APP, "")).toBeNull();
  });
});

describe("rejected options (RN-8, Decisions › Losing options)", () => {
  it("carry a Rejected chip at 60% with the vote's reasons and their metrics", () => {
    const chip = rejectedChip(loser)!;
    expect(chip.label).toBe(REJECTED_LABEL);
    expect(chip.opacity).toBe(REJECTED_OPACITY);
    expect(REJECTED_OPACITY).toBe(0.6);
    expect(chip.reasons).toEqual(["too busy", "weak on phone"]);
    expect(chip.title).toBe("Lost to B: too busy; weak on phone");
    expect(chip.metrics).toEqual(["92% on-system", "2 contrast issues", "1 accessibility finding"]);
  });

  it("say they lost even with no reasons or winner recorded", () => {
    expect(rejectedChip(explore({ rejected: { pick: "plans", reasons: [] } }))?.title).toBe("Lost the pick");
    expect(rejectedChip(explore())).toBeUndefined();
  });

  it("are hidden unless Screens › Drafts is on; other explore drafts always show", () => {
    expect(exploreDraftFrame(loser, { showDrafts: false }).hidden).toBe(true);
    expect(exploreDraftFrame(loser, { showDrafts: true }).hidden).toBe(false);
    expect(exploreDraftFrame(explore(), { showDrafts: false }).hidden).toBe(false);
  });

  it("are explore frames whose file is the take as it will land", () => {
    const f = exploreDraftFrame(loser, { showDrafts: true, src: "http://x/__inspa/component?name=A" });
    expect(f.id).toBe("explore:onboarding-a");
    expect(f.facts).toEqual({ kind: "explore", file: "inspa/drafts/onboarding-a/A.tsx" });
    expect(f.src).toBe("http://x/__inspa/component?name=A");
    expect(f.name).toBe("Stat-first, two cards");
  });

  it("never say a git word", () => {
    const f = exploreDraftFrame(loser, { showDrafts: true });
    const words = [f.name, f.rejected!.label, f.rejected!.title, ...f.rejected!.metrics].join(" · ");
    expect(gitWordsIn(words)).toEqual([]);
  });
});

describe("metricWords", () => {
  it("says only what was measured", () => {
    expect(metricWords(undefined)).toEqual([]);
    expect(metricWords({})).toEqual([]);
    expect(metricWords({ onSystem: 1, blocking: 3 })).toEqual(["100% on-system", "3 blocking findings"]);
  });
});

describe("draftFrames", () => {
  it("lists screen drafts then explore drafts, and shownDraftFrames drops the hidden losers", () => {
    const all = draftFrames({ prototypes: [proto], exploreDrafts: [explore({ id: "plans-b" }), loser], appUrl: APP, showDrafts: false });
    expect(all.map((f) => f.id)).toEqual(["draft:stat-card-dense", "explore:plans-b", "explore:onboarding-a"]);
    expect(shownDraftFrames(all).map((f) => f.id)).toEqual(["draft:stat-card-dense", "explore:plans-b"]);
    const on = draftFrames({ prototypes: [], exploreDrafts: [loser], appUrl: APP, showDrafts: true, exploreSrc: { "onboarding-a": "http://x/a" } });
    expect(shownDraftFrames(on).map((f) => [f.id, f.src])).toEqual([["explore:onboarding-a", "http://x/a"]]);
  });

  it("cuts a long ask to a short frame name", () => {
    const long = explore({ intent: { asked: "First screen after sign-up. Calm, one action, show the dashboard is full", references: [] } });
    const name = exploreDraftFrame(long, { showDrafts: true }).name;
    expect(name.length).toBeLessThanOrEqual(40);
    expect(name.endsWith("…")).toBe(true);
  });
});

describe("a take explored from a screen pinned to a state (DX-11, #1539)", () => {
  it("is named for the screen and the state, with its take's letter in a set", () => {
    const b = explore({
      id: "invoices-empty-b",
      parent: { route: "/invoices", file: "src/billing/InvoicesPage.tsx", state: "empty" },
      intent: { asked: "make this (take B)", references: [] },
    });
    expect(stateNameOf(b)).toBe("Invoices · empty · B");
    expect(exploreDraftFrame(b, { showDrafts: false }).name).toBe("Invoices · empty · B");
    const one = explore({ parent: { route: "/invoices", state: "error" }, intent: { asked: "make this", references: [] } });
    expect(exploreDraftFrame(one, { showDrafts: false }).name).toBe("Invoices · error");
  });

  it("keeps the ask's name for the default state or no screen", () => {
    expect(stateNameOf(explore({ parent: { route: "/invoices" } }))).toBeUndefined();
    expect(stateNameOf(explore({ parent: null }))).toBeUndefined();
    expect(exploreDraftFrame(explore(), { showDrafts: false }).name).toBe("Stat-first, two cards");
  });
});

describe("the Explore badge names the set and the take (#1935, FR-19)", () => {
  const take = (letter: string) =>
    explore({
      id: `invoices-x3-${letter.toLowerCase()}`,
      parent: { route: "/invoices" },
      intent: { asked: `Make it calmer (take ${letter})`, references: [] },
    });

  it("reads the screen's name and the take's letter for each take of a ×3 set", () => {
    expect(["A", "B", "C"].map((l) => exploreDraftFrame(take(l), { showDrafts: false }).badge)).toEqual([
      { set: "Invoices", take: "A", label: "Invoices · A" },
      { set: "Invoices", take: "B", label: "Invoices · B" },
      { set: "Invoices", take: "C", label: "Invoices · C" },
    ]);
  });

  it("falls back to the ask, without its take marker, when the set has no screen", () => {
    const b = explore({ id: "pricing-b", intent: { asked: "Pricing (take B)", references: [] } });
    expect(exploreDraftFrame(b, { showDrafts: false }).badge).toEqual({ set: "Pricing", take: "B", label: "Pricing · B" });
  });

  it("names a single draft by its set alone, with no letter", () => {
    expect(exploreDraftFrame(explore(), { showDrafts: false }).badge).toEqual({ set: "Stat-first, two cards", label: "Stat-first, two cards" });
  });

  it("never names inspa's own harness route as a set, and carries no git words", () => {
    const onDraft = explore({ id: "card-a", parent: { route: "/__inspa/proto/card" }, intent: { asked: "Card (take A)", references: [] } });
    const badge = exploreDraftFrame(onDraft, { showDrafts: false }).badge!;
    expect(badge.label).toBe("Card · A");
    expect(gitWordsIn(badge.label)).toEqual([]);
  });
});
