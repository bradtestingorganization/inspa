import { describe, expect, it } from "vitest";
import { applyMention, mentionName, mentionQuery, moveActive, rankMentions } from "./mentions.js";
import type { Token } from "./tokens.js";

const tokens: Token[] = [
  { name: "--color-accent", value: "#2b59ff", file: "src/tokens.css" },
  { name: "--color-accent-dark", value: "#1d3fb8", file: "src/tokens.css" },
  { name: "--bg-color", value: "#ffffff", file: "src/tokens.css" },
  { name: "--space-2", value: "8px", file: "src/tokens.css" },
  { name: "--radius", value: "6px", file: "src/tokens.css" },
];
const components = [
  { name: "Button", file: "src/components/Button.tsx" },
  { name: "StatusBadge", file: "src/components/StatusBadge.tsx" },
  { name: "Colorful", file: "src/components/Colorful.tsx" },
];

describe("mentionQuery", () => {
  it("finds the @query before the caret", () => {
    expect(mentionQuery("make it @col", 12)).toEqual({ start: 8, query: "col" });
    expect(mentionQuery("@", 1)).toEqual({ start: 0, query: "" });
    expect(mentionQuery("use (@But", 9)).toEqual({ start: 5, query: "But" });
  });
  it("ignores emails, finished words and text without @", () => {
    expect(mentionQuery("mail me@example", 15)).toBeNull();
    expect(mentionQuery("make it @color bigger", 21)).toBeNull();
    expect(mentionQuery("make it blue", 12)).toBeNull();
  });
  it("uses only the text up to the caret", () => {
    expect(mentionQuery("@color-accent", 4)).toEqual({ start: 0, query: "col" });
  });
});

describe("rankMentions", () => {
  const src = { tokens, components };
  it("prefix beats substring", () => {
    const names = rankMentions("color", src).map((i) => i.name);
    expect(names.indexOf("color-accent")).toBeLessThan(names.indexOf("bg-color"));
    expect(names.indexOf("Colorful")).toBeLessThan(names.indexOf("bg-color"));
    expect(names.slice(0, 3).sort()).toEqual(["Colorful", "color-accent", "color-accent-dark"].sort());
  });
  it("matches tokens and components together", () => {
    const items = rankMentions("b", src);
    expect(items.some((i) => i.kind === "token" && i.name === "bg-color")).toBe(true);
    expect(items.some((i) => i.kind === "component" && i.name === "Button")).toBe(true);
    expect(items.some((i) => i.kind === "component" && i.name === "StatusBadge")).toBe(true);
  });
  it("matches a word inside a camel-case or dashed name", () => {
    expect(rankMentions("badge", src).map((i) => i.name)).toEqual(["StatusBadge"]);
    expect(rankMentions("dark", src).map((i) => i.name)).toEqual(["color-accent-dark"]);
  });
  it("is case-insensitive and accepts a leading --", () => {
    expect(rankMentions("BUTTON", src)[0]!.name).toBe("Button");
    expect(rankMentions("--space", src)[0]!.name).toBe("space-2");
  });
  it("carries the token value, file and whether it is a colour", () => {
    const [t] = rankMentions("color-accent", src);
    expect(t).toEqual({ kind: "token", name: "color-accent", token: "--color-accent", value: "#2b59ff", file: "src/tokens.css", color: true });
    expect(rankMentions("space-2", src)[0]).toMatchObject({ color: false, value: "8px" });
  });
  it("empty query lists recent tokens first, then tokens, then components", () => {
    const items = rankMentions("", { ...src, recent: ["--radius", "--space-2", "--gone"] }, 20);
    expect(items.map((i) => i.name)).toEqual([
      "radius",
      "space-2",
      "color-accent",
      "color-accent-dark",
      "bg-color",
      "Button",
      "StatusBadge",
      "Colorful",
    ]);
  });
  it("caps the list and returns nothing for no match", () => {
    expect(rankMentions("", src, 3)).toHaveLength(3);
    expect(rankMentions("zzz", src)).toEqual([]);
  });
});

describe("applyMention", () => {
  it("replaces the @query with @name and a space", () => {
    expect(applyMention("make it @col", 8, 12, { name: "color-accent" })).toEqual({ value: "make it @color-accent ", caret: 22 });
  });
  it("keeps the text after the caret and doesn't double spaces", () => {
    expect(applyMention("use @Bu here", 4, 7, { name: "Button" })).toEqual({ value: "use @Button here", caret: 11 });
  });
});

describe("helpers", () => {
  it("mentionName strips the custom property dashes", () => {
    expect(mentionName("--color-accent")).toBe("color-accent");
    expect(mentionName("brand")).toBe("brand");
  });
  it("moveActive wraps", () => {
    expect(moveActive(0, -1, 3)).toBe(2);
    expect(moveActive(2, 1, 3)).toBe(0);
    expect(moveActive(0, 1, 0)).toBe(0);
  });
});
