import { describe, expect, it } from "vitest";
import { groupPrefix, groupTokens, insertAt, newTokenNameProblem, newTokenStart, placementKind, tokenKind, tokenReference } from "./tokens.js";

const t = (name: string, value: string) => ({ name, value, file: "src/tokens.css" });

describe("tokenKind", () => {
  it.each([
    ["--color-accent", "#2b59ff", "color"],
    ["--brand", "rgb(0 0 0 / 50%)", "color"],
    ["--surface", "oklch(70% 0.1 200)", "color"],
    ["--color-ink", "black", "color"],
    ["--space-2", "8px", "spacing"],
    ["--gap-lg", "24px", "spacing"],
    ["--radius-md", "8px", "radius"],
    ["--rounded-full", "9999px", "radius"],
    ["--font-mono", "Menlo, monospace", "other"],
    ["--shadow-1", "0 1px 2px #0002", "other"],
    ["--color-link", "var(--color-accent)", "other"],
  ])("%s: %s → %s", (name, value, kind) => {
    expect(tokenKind({ name, value })).toBe(kind);
  });
});

describe("groupTokens", () => {
  it("groups in color, spacing, radius, other order and drops empty groups", () => {
    const groups = groupTokens([t("--font", "Geist"), t("--space-1", "4px"), t("--color-accent", "#2b59ff")]);
    expect(groups.map((g) => g.kind)).toEqual(["color", "spacing", "other"]);
    expect(groups[0]!.tokens.map((x) => x.name)).toEqual(["--color-accent"]);
  });
});

describe("tokenReference", () => {
  it("wraps CSS custom properties in var()", () => {
    expect(tokenReference("--color-accent")).toBe("var(--color-accent)");
    expect(tokenReference("color.accent")).toBe("color.accent");
  });
});

describe("insertAt", () => {
  it("appends with a separating space", () => {
    expect(insertAt("use", "var(--x)")).toEqual({ value: "use var(--x)", caret: 12 });
    expect(insertAt("", "var(--x)")).toEqual({ value: "var(--x)", caret: 8 });
  });

  it("replaces the selected range and pads both sides", () => {
    expect(insertAt("make it red please", "var(--c)", 8, 11)).toEqual({ value: "make it var(--c) please", caret: 16 });
    expect(insertAt("ab", "X", 1)).toEqual({ value: "a X b", caret: 3 });
  });
});

describe("New token (#494): name validation", () => {
  const ALL = [t("--color-accent", "#2b59ff"), t("--color-ink", "#0e0f12"), t("--space-1", "4px"), t("--space-2", "8px"), t("--radius-md", "8px"), t("--font", "Geist")];

  it("finds the naming a group shares, and what the name field starts with", () => {
    expect(groupPrefix("spacing", [t("--space-1", "4px"), t("--space-2", "8px")])).toBe("--space-");
    expect(groupPrefix("spacing", [t("--space-1", "4px"), t("--gap-lg", "24px")])).toBeNull();
    expect(groupPrefix("other", [t("--font-a", "x"), t("--font-b", "y")])).toBeNull();
    expect(groupPrefix("color", [])).toBeNull();
    expect(newTokenStart("spacing", [t("--spacing-sm", "4px")])).toBe("--spacing-");
    expect(newTokenStart("radius", [])).toBe("--radius-");
    expect(newTokenStart("other", ALL)).toBe("--");
    expect(placementKind("color")).toBe("color");
    expect(placementKind("other")).toBeUndefined();
  });

  it("accepts a well-formed, unused name that follows the group's naming", () => {
    expect(newTokenNameProblem("--color-brand-2", "#7c3aed", "color", ALL)).toBeNull();
    expect(newTokenNameProblem("--space-3", "12px", "spacing", ALL)).toBeNull();
    expect(newTokenNameProblem("--radius-lg", "", "radius", ALL)).toBeNull();
    expect(newTokenNameProblem("--z-modal", "10", "other", ALL)).toBeNull();
  });

  it.each([
    ["color-brand", "#000", "color", "starts with --"],
    ["--color brand", "#000", "color", "letters, digits"],
    ["--color-ink", "#000", "color", "--color-ink already exists"],
    ["--brand", "#000", "color", "named --color-…"],
    ["--space-", "4px", "spacing", "named --space-…"],
    ["--gap-lg", "24px", "spacing", "named --space-…"],
    ["--radius-lg", "8px", "spacing", "named --space-…"],
  ] as const)("%s (%s) in %s → %s", (name, value, kind, msg) => {
    expect(newTokenNameProblem(name, value, kind, ALL)).toContain(msg);
  });

  it("refuses a name or value the Tokens tab would list under another group", () => {
    expect(newTokenNameProblem("--color-x", "var(--color-accent)", "color", ALL)).toContain("isn't a colour");
    expect(newTokenNameProblem("--color-x", "#fff", "other", ALL)).toContain("listed under Color");
    // A group without shared naming still needs a name that reads as its kind.
    expect(newTokenNameProblem("--gutter-x", "4px", "spacing", [t("--gap-1", "4px"), t("--space-1", "4px")])).toBeNull();
    expect(newTokenNameProblem("--big", "4px", "spacing", [t("--gap-1", "4px"), t("--space-1", "4px")])).toContain("listed under Other");
  });
});
