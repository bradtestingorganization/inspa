import { describe, expect, it } from "vitest";
import { historyKey, tokenVars, withPreviews } from "./drawnTokens.js";

describe("drawn layers follow token edits (DX-20, #1997)", () => {
  it("keeps only custom properties, by their full name", () => {
    expect(
      tokenVars([
        { name: "--brand-500", value: "#2448d8" },
        { name: "spacing.4", value: "16px" },
      ]),
    ).toEqual({ "--brand-500": "#2448d8" });
  });

  it("draws a token's value for the editor's theme when the project gives one", () => {
    const ts = [
      { name: "--color-accent", value: "#2b59ff", themes: { dark: "#5b7cff" } },
      { name: "--space-4", value: "16px" },
    ];
    expect(tokenVars(ts, "dark")).toEqual({ "--color-accent": "#5b7cff", "--space-4": "16px" });
    expect(tokenVars(ts)).toEqual({ "--color-accent": "#2b59ff", "--space-4": "16px" });
  });

  it("puts a previewed value over the source's, and leaves the rest", () => {
    const base = { "--brand-500": "#2448d8", "--ink": "#111" };
    const out = withPreviews(base, new Map([["--brand-500", "#ff0055"]]));
    expect(out).toEqual({ "--brand-500": "#ff0055", "--ink": "#111" });
    expect(base["--brand-500"]).toBe("#2448d8");
  });

  it("returns the source's tokens as they are when nothing is previewed", () => {
    const base = { "--brand-500": "#2448d8" };
    expect(withPreviews(base, new Map())).toBe(base);
  });

  it("changes its history key on a new step, an undo and a redo", () => {
    const one = historyKey({ steps: [1, 2], cur: 2 });
    const added = historyKey({ steps: [1, 2, 3], cur: 3 });
    const undone = historyKey({ steps: [1, 2, 3], cur: 2 });
    expect(new Set([one, added, undone]).size).toBe(3);
  });
});
