// DX-9 rest (#1597; master doc › PM-Specs-DX › DX-9, checklist item 1): an option brought back returns beside the take
// picked over it, right after it in the explore row, not wherever its record falls in the list.
import type { ExploreDraftRecord } from "@inspa/protocol";
import { describe, expect, it } from "vitest";
import { besideWinner } from "./hostDrafts.js";

const rec = (id: string, over: Partial<ExploreDraftRecord> = {}): ExploreDraftRecord => ({
  id,
  parent: { route: "/plans" },
  intent: { asked: `Plans: ${id}`, references: [] },
  fidelity: "lo-fi",
  createdAt: "2026-12-12T09:00:00Z",
  files: ["intent.md", "A.tsx"],
  ...over,
});
const row = (...ids: string[]) => ids.map((id) => ({ id: `explore:${id}` }));

describe("a brought-back option lies beside the pick (#1597)", () => {
  it("moves B, brought back, right after A, the pick, past a draft in between", () => {
    const explore = [
      rec("plans-a"),
      rec("notes"),
      rec("plans-b"),
      rec("plans-c", { rejected: { pick: "plans", option: "C", won: "A", reasons: [] } as ExploreDraftRecord["rejected"] }),
    ];
    expect(besideWinner(row("plans-a", "notes", "plans-b"), explore).map((r) => r.id)).toEqual(["explore:plans-a", "explore:plans-b", "explore:notes"]);
  });
  it("leaves the row as it was when nothing was brought back, or the pick isn't in the row", () => {
    const lost = { pick: "plans", option: "B", won: "A", reasons: [] } as unknown as ExploreDraftRecord["rejected"];
    const none = [rec("plans-a"), rec("notes"), rec("plans-b", { rejected: lost })];
    expect(besideWinner(row("plans-a", "notes"), none).map((r) => r.id)).toEqual(["explore:plans-a", "explore:notes"]);
    const c = { pick: "plans", option: "C", won: "A", reasons: [] } as unknown as ExploreDraftRecord["rejected"];
    const gone = [rec("notes"), rec("plans-b"), rec("plans-c", { rejected: c })];
    expect(besideWinner(row("notes", "plans-b"), gone).map((r) => r.id)).toEqual(["explore:notes", "explore:plans-b"]);
  });
});
