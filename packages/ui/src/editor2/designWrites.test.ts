// IN-3 (#547): a Design-tab write's scope variants become `/api/tailwind-edit` states.
import { describe, expect, it } from "vitest";
import { tailwindChanges } from "./designWrites.js";

const change = { prop: "padding", value: "var(--space-3)", token: "--space-3", from: "8px" };

describe("tailwindChanges", () => {
  it("no states: the plain class, without the CSS write's `from`", () => {
    expect(tailwindChanges({ src: "a.tsx:1:1", changes: [change] })).toEqual([{ prop: "padding", value: "var(--space-3)", token: "--space-3" }]);
  });
  it("a size: each change carries it as its state", () => {
    expect(tailwindChanges({ src: "a.tsx:1:1", changes: [change], states: ["md:max-lg"] })).toEqual([
      { prop: "padding", value: "var(--space-3)", token: "--space-3", state: "md:max-lg" },
    ]);
  });
  it("Light and dark: the plain class and its dark: twin", () => {
    expect(tailwindChanges({ src: "a.tsx:1:1", changes: [change], states: ["", "dark"] }).map((c) => c.state)).toEqual([undefined, "dark"]);
  });
});
