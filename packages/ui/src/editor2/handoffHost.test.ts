import { describe, expect, it } from "vitest";
import { changeRow, handoffCommands, overlapOf } from "./handoffHost.js";

describe("what the Create PR pop-up says", () => {
  it("splits a direct edit into what changed and what it is now, and leaves a request whole", () => {
    expect(changeRow('Text: "Invoices" → "All invoices"')).toEqual({ label: "Text", value: "All invoices" });
    expect(changeRow("Padding: 8px → 12px")).toEqual({ label: "Padding", value: "12px" });
    expect(changeRow("Make the overdue rows louder")).toEqual({ label: "Make the overdue rows louder" });
    expect(changeRow("Padding 8px → 12px: wider")).toEqual({ label: "Padding 8px → 12px: wider" });
  });

  it("lists only the changes the server says are still in the design", async () => {
    const step = (n: number, summary: string) => ({ n, kind: "text", summary, route: "/a", at: "" });
    const session = { id: "s", name: "D", cur: 3, steps: [step(1, "One"), step(2, "Two"), step(3, "Undid Two")], changes: [1] };
    const { loadHandoff } = handoffCommands({ getSession: async () => session, sessionHandoff: async () => ({}) } as never);
    expect((await loadHandoff!()).changes.map((c) => c.label)).toEqual(["One"]);
  });

  it("names another design on the same page, never the open one or one that is merged", () => {
    const design = (slug: string, status: "draft" | "shipped", changedPages: string[]) => ({ slug, name: slug, status, changedPages }) as never;
    const all = [design("mine", "draft", ["/invoices"]), design("old", "shipped", ["/invoices"]), design("overdue", "draft", ["/", "/invoices"])];
    expect(overlapOf(all, "mine", ["/invoices"])).toEqual({ design: "overdue", route: "/invoices" });
    expect(overlapOf(all, "mine", ["/settings"])).toBeNull();
  });
});
