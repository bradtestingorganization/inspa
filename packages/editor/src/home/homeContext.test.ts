// Home's context search and Add context's target (#1242; master doc › C02 Home, Decisions › Context).
import { describe, expect, it } from "vitest";
import type { HomeInfo } from "../stores.js";
import { contextLabel, contextTarget, contextTargets, homeEntries, searchHit } from "./HomeSheet.js";

const info = (over: Partial<HomeInfo> = {}): HomeInfo => ({
  folders: [],
  items: {},
  projects: [
    {
      id: "ledgerly",
      name: "Ledgerly",
      context: 1,
      canAddContext: true,
      contextEntries: [{ name: "kickoff-call.transcript.md", kind: "transcript", title: "kickoff-call", excerpt: "We talked about overdue reminders" }],
      designs: [{ id: "canvas", name: "Ledgerly canvas" }],
    },
    { id: "/work/other", name: "Other", context: 0, designs: [] },
  ],
  drafts: [
    {
      project: "/p/payment-email",
      id: "payment-email",
      name: "payment-email",
      context: 1,
      contextEntries: [{ name: "brief.md", kind: "doc", title: "brief", excerpt: "A friendly nudge for late payers" }],
    },
  ],
  ...over,
});

describe("Home search finds context (#1242)", () => {
  it("matches a context name or excerpt, and says which context matched", () => {
    const [design, draft] = homeEntries(info());
    expect(searchHit(design!, "reminders")).toMatchObject({ name: "kickoff-call.transcript.md" });
    expect(searchHit(draft!, "late payers")).toMatchObject({ name: "brief.md" });
    expect(searchHit(design!, "late payers")).toBe(false);
    expect(searchHit(design!, "Ledgerly")).toBe(true);
    expect(searchHit(design!, "kickoff call")).toMatchObject({ kind: "transcript" });
    expect(searchHit(design!, "")).toBe(true);
  });

  it("names a slugged context in plain words", () => {
    expect(contextLabel({ title: "kickoff-call" })).toBe("Kickoff call");
    expect(contextLabel({ title: "Q3 Brief (final)" })).toBe("Q3 Brief (final)");
  });
});

describe("Add context's target (#1242)", () => {
  it("offers the open project and every draft, never a project it can't reach", () => {
    expect(contextTargets(info()).map((t) => `${t.kind}:${t.id}`)).toEqual(["project:ledgerly", "draft:payment-email"]);
  });

  it("in a project view saves to that project; elsewhere only where the person chose, never silently the first project", () => {
    const targets = contextTargets(info());
    expect(contextTarget({ kind: "project", id: "ledgerly" }, targets, null)).toMatchObject({ kind: "project", id: "ledgerly" });
    expect(contextTarget({ kind: "project", id: "/work/other" }, targets, null)).toBeNull();
    for (const pick of [{ kind: "all" }, { kind: "drafts" }, { kind: "unfiled" }, { kind: "folder", id: "f1" }]) {
      expect(contextTarget(pick, targets, null)).toBeNull();
      expect(contextTarget(pick, targets, "draft:payment-email")).toMatchObject({ kind: "draft", id: "payment-email", name: "payment-email" });
    }
  });

  it("with no projects and one draft, saves to that draft", () => {
    const targets = contextTargets(info({ projects: [] }));
    expect(contextTarget({ kind: "drafts" }, targets, null)).toEqual({ kind: "draft", id: "payment-email", name: "payment-email" });
    expect(contextTarget({ kind: "all" }, targets, null)).toMatchObject({ kind: "draft" });
  });
});
