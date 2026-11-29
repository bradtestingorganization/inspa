import { describe, expect, it } from "vitest";
import { ExploreDraftRecordSchema, FIDELITIES, FidelitySchema } from "./index.js";

const record = {
  id: "calmer-welcome",
  parent: { route: "/welcome", file: "src/pages/Welcome.tsx" },
  intent: { asked: "Calmer, one action", by: "Maya, with Fake", references: ["https://linear.app"] },
  fidelity: "lo-fi",
  createdAt: "2026-11-29T04:00:00.000Z",
  files: ["A.tsx"],
};

describe("explore draft record (#446, FR-19)", () => {
  it("checks id, parent screen, intent and fidelity", () => {
    expect(ExploreDraftRecordSchema.safeParse(record).success).toBe(true);
    // An explore project's draft has no screen yet.
    expect(ExploreDraftRecordSchema.safeParse({ ...record, parent: null }).success).toBe(true);
    // References default to none.
    const parsed = ExploreDraftRecordSchema.parse({ ...record, intent: { asked: "x" } });
    expect(parsed.intent.references).toEqual([]);
  });

  it("refuses an id that can't name a draft folder, a route that isn't one, an empty ask and an unknown fidelity", () => {
    for (const id of ["Calmer", "-a", "a-", "../x", "a/b", "a".repeat(65), ""]) {
      expect(ExploreDraftRecordSchema.safeParse({ ...record, id }).success, id).toBe(false);
    }
    expect(ExploreDraftRecordSchema.safeParse({ ...record, parent: { route: "welcome" } }).success).toBe(false);
    expect(ExploreDraftRecordSchema.safeParse({ ...record, intent: { asked: "" } }).success).toBe(false);
    expect(ExploreDraftRecordSchema.safeParse({ ...record, fidelity: "hi-fi" }).success).toBe(false);
  });

  it("names the fidelity dial's three settings in order", () => {
    expect(FIDELITIES).toEqual(["lo-fi", "mid", "real"]);
    expect(FidelitySchema.options).toEqual(["lo-fi", "mid", "real"]);
  });
});
