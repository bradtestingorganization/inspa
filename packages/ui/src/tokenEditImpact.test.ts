import { describe, expect, it } from "vitest";
import { contrastImpact, keepLabel, substitute, usageSummary, usageSummaryLabel } from "./tokenEditImpact.js";

const TOKENS = [
  { name: "--color-text", value: "#111111" },
  { name: "--color-bg", value: "#ffffff" },
  { name: "--color-muted", value: "#767676" },
  { name: "--color-body", value: "var(--color-text)" },
  { name: "--space-2", value: "8px" },
];

describe("contrastImpact (#751)", () => {
  it("no change: nothing flips", () => {
    expect(contrastImpact(TOKENS, "--color-text", "#111111")).toEqual({ newlyFailing: [], newlyPassing: [] });
    // A different value that keeps every grade.
    expect(contrastImpact(TOKENS, "--color-text", "#121212")).toEqual({ newlyFailing: [], newlyPassing: [] });
  });

  it("lists pairs that newly fail AA with before → after ratios, aliases included", () => {
    const r = contrastImpact(TOKENS, "--color-text", "#cccccc");
    expect(r.newlyPassing).toEqual([]);
    const keys = r.newlyFailing.map((p) => `${p.fg}|${p.bg}`);
    expect(keys).toContain("--color-text|--color-bg");
    expect(keys).toContain("--color-bg|--color-text");
    expect(keys).toContain("--color-body|--color-bg"); // alias follows the edit
    const p = r.newlyFailing.find((x) => x.fg === "--color-text" && x.bg === "--color-bg")!;
    expect(p.before).toBeGreaterThanOrEqual(4.5);
    expect(p.after).toBeLessThan(4.5);
    expect(p.after).toBeCloseTo(1.61, 1);
    // Worst first; a token on itself never counts.
    expect(r.newlyFailing.map((x) => x.after)).toEqual([...r.newlyFailing.map((x) => x.after)].sort((a, b) => a - b));
    expect(keys).not.toContain("--color-text|--color-text");
    expect(keepLabel(r)).toBe("Keep anyway");
  });

  it("lists pairs that newly pass", () => {
    const pair = [
      { name: "--color-text", value: "#999999" },
      { name: "--color-bg", value: "#ffffff" },
    ];
    const r = contrastImpact(pair, "--color-text", "#333333");
    expect(r.newlyFailing).toEqual([]);
    expect(r.newlyPassing).toEqual([
      { fg: "--color-bg", bg: "--color-text", before: 2.85, after: 12.63 },
      { fg: "--color-text", bg: "--color-bg", before: 2.85, after: 12.63 },
    ]);
    expect(keepLabel(r)).toBe("Keep");
  });

  it("non-colour token: no contrast impact; unparseable new value is not reported", () => {
    expect(contrastImpact(TOKENS, "--space-2", "16px")).toEqual({ newlyFailing: [], newlyPassing: [] });
    expect(contrastImpact(TOKENS, "--color-text", "oklch(0.9 0 0)")).toEqual({ newlyFailing: [], newlyPassing: [] });
    expect(contrastImpact(TOKENS, "--nope", "#fff")).toEqual({ newlyFailing: [], newlyPassing: [] });
    expect(keepLabel(null)).toBe("Keep");
  });

  it("substitute replaces only the named token", () => {
    expect(substitute(TOKENS, "--color-bg", "#000")[1]).toEqual({ name: "--color-bg", value: "#000" });
    expect(TOKENS[1]!.value).toBe("#ffffff");
  });
});

describe("usageSummary (#751)", () => {
  const ref = (file: string, line: number, definition = false) => ({ file, line, text: "", ...(definition ? { definition } : {}) });
  it("counts places and files, excluding the definition", () => {
    const u = usageSummary([ref("src/tokens.css", 1, true), ref("src/a.css", 3), ref("src/a.css", 9), ref("src/b.tsx", 2)]);
    expect(u).toEqual({ places: 3, files: 2, truncated: false });
    expect(usageSummaryLabel(u)).toBe("Used in 3 places across 2 files");
    expect(usageSummaryLabel(usageSummary([ref("a.css", 1)]))).toBe("Used in 1 place across 1 file");
    expect(usageSummaryLabel(usageSummary([ref("t.css", 1, true)]))).toBe("Not used in any file");
    expect(usageSummaryLabel(usageSummary([ref("a.css", 1), ref("b.css", 1)], true))).toBe("Used in 2+ places across 2+ files");
  });
});
