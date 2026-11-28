import { afterEach, describe, expect, it } from "vitest";
import { addRecent, clearRecent, loadRecent, parseRecent, RECENT_MAX, recentChips, recordRecent, type RecentToken } from "./recentTokensModel.js";

const TOKENS = [
  { name: "--color-accent", value: "#2b59ff", file: "t.css" },
  { name: "--color-ink", value: "#111111", file: "t.css" },
  { name: "--space-2", value: "8px", file: "t.css" },
  { name: "--space-4", value: "16px", file: "t.css" },
  { name: "--radius-md", value: "8px", file: "t.css" },
];

describe("addRecent (#392)", () => {
  it("puts the most recent first, last change of a batch at the front", () => {
    const list = addRecent([], [
      { prop: "padding", token: "--space-2" },
      { prop: "background-color", token: "--color-accent" },
    ]);
    expect(list).toEqual([
      { token: "--color-accent", prop: "background-color" },
      { token: "--space-2", prop: "padding" },
    ]);
  });

  it("dedupes by token, moving it to the front with its newest property", () => {
    const start: RecentToken[] = [
      { token: "--space-2", prop: "padding" },
      { token: "--color-accent", prop: "background-color" },
    ];
    expect(addRecent(start, [{ prop: "color", token: "--color-accent" }])).toEqual([
      { token: "--color-accent", prop: "color" },
      { token: "--space-2", prop: "padding" },
    ]);
  });

  it("skips changes without a token and caps the list", () => {
    const changes = Array.from({ length: 12 }, (_, i) => ({ prop: "gap", token: `--space-${i}` }));
    const list = addRecent([], [...changes, { prop: "width", token: undefined }]);
    expect(list).toHaveLength(RECENT_MAX);
    expect(list[0]!.token).toBe("--space-11");
    expect(list.at(-1)!.token).toBe("--space-4");
  });
});

describe("recentChips", () => {
  const ctx = (current: Record<string, string> = {}, isFlex = false) => ({ tokens: TOKENS, isFlex, current: (p: string) => current[p] });

  it("enables a chip that fits and shows colour swatches / values", () => {
    const [c, s] = recentChips(
      [
        { token: "--color-accent", prop: "background-color" },
        { token: "--space-4", prop: "padding" },
      ],
      ctx(),
    );
    expect(c).toMatchObject({ color: true, value: "#2b59ff", label: "Background", disabled: null });
    expect(s).toMatchObject({ color: false, value: "16px", label: "Padding", disabled: null });
  });

  it("disables with a reason: removed token, already used, wrong kind, unknown property", () => {
    const chips = recentChips(
      [
        { token: "--gone", prop: "padding" },
        { token: "--space-2", prop: "padding" },
        { token: "--color-ink", prop: "padding" },
        { token: "--radius-md", prop: "outline" },
      ],
      ctx({ padding: "--space-2" }),
    );
    expect(chips.map((c) => c.disabled)).toEqual([
      "--gone is no longer in your tokens",
      "Padding already uses --space-2",
      "--color-ink doesn't fit padding",
      "--radius-md was used on outline, which the Inspector doesn't edit",
    ]);
  });
});

describe("parseRecent", () => {
  it("drops malformed input", () => {
    expect(parseRecent("nope")).toEqual([]);
    expect(parseRecent('{"a":1}')).toEqual([]);
    expect(parseRecent('[{"token":"--a","prop":"gap"},{"token":1},null]')).toEqual([{ token: "--a", prop: "gap" }]);
  });
});

describe("storage per session", () => {
  afterEach(() => localStorage.clear());

  it("records, survives a reload (localStorage), and a new session starts empty", () => {
    recordRecent("s1", [{ prop: "color", token: "--color-ink" }]);
    expect(loadRecent("s1")).toEqual([{ token: "--color-ink", prop: "color" }]);
    expect(parseRecent(localStorage.getItem("inspa:recent-tokens:s1"))).toHaveLength(1);
    expect(loadRecent("s2")).toEqual([]);
    recordRecent("s2", [{ prop: "gap", token: "--space-2" }]);
    // Only the current session's list is kept.
    expect(localStorage.getItem("inspa:recent-tokens:s1")).toBeNull();
    clearRecent("s2");
    expect(loadRecent("s2")).toEqual([]);
  });

  it("a session that just got its id adopts the tokens recorded before it had one", () => {
    recordRecent(null, [{ prop: "font-weight", token: "--font-weight-medium" }]);
    expect(loadRecent("s1")).toEqual([{ token: "--font-weight-medium", prop: "font-weight" }]);
    recordRecent("s1", [{ prop: "color", token: "--color-ink" }]);
    expect(loadRecent("s1").map((r) => r.token)).toEqual(["--color-ink", "--font-weight-medium"]);
    expect(localStorage.getItem("inspa:recent-tokens:local")).toBeNull();
    // A later session (new id) still starts empty.
    expect(loadRecent("s2")).toEqual([]);
  });
});
