import { describe, expect, it } from "vitest";
import { agentLabel, canvasAllClear, checkFindings, checkSentence, projectRows, sumFindings, tailwindStyling, tokensValue } from "./designEmptyModel.js";
import type { Token } from "./tokens.js";

const tok = (name: string, dark?: string): Token => ({ name, value: "#fff", file: "src/tokens.css", ...(dark ? { themes: { dark } } : {}) });

describe("Project rows (#146)", () => {
  it("lists every known fact in the master doc's order", () => {
    const rows = projectRows({ framework: "Vite + React", styling: "Tailwind v4", tokens: [tok("--a", "#000"), tok("--b")], components: 31, agent: "Claude Code" });
    expect(rows).toEqual([
      { label: "Framework", value: "Vite + React" },
      { label: "Styling", value: "Tailwind v4" },
      { label: "Tokens", value: "2 · light and dark" },
      { label: "Components", value: "31" },
      { label: "Agent", value: "Claude Code" },
    ]);
  });

  it("leaves out what isn't known, never guesses", () => {
    expect(projectRows({})).toEqual([]);
    expect(projectRows({ framework: " ", styling: "", tokens: [tok("--a")], components: Number.NaN }).map((r) => r.label)).toEqual(["Tokens"]);
    // An empty catalog and no tokens are known facts: zero is shown.
    expect(projectRows({ tokens: [], components: 0 })).toEqual([
      { label: "Tokens", value: "0" },
      { label: "Components", value: "0" },
    ]);
  });

  it("says light and dark only when a token has a dark value", () => {
    expect(tokensValue([tok("--a"), tok("--b")])).toBe("2");
    expect(tokensValue([tok("--a"), tok("--b", "#111")])).toBe("2 · light and dark");
  });

  it("names Tailwind from the probe, nothing else", () => {
    expect(tailwindStyling({ version: 4, file: "src/index.css" })).toBe("Tailwind v4");
    expect(tailwindStyling({ version: 3, file: "tailwind.config.js" })).toBe("Tailwind v3");
    expect(tailwindStyling(null)).toBeUndefined();
    expect(tailwindStyling(undefined)).toBeUndefined();
  });

  it("names the agent each run uses, without the label's aside", () => {
    const providers = [
      { id: "claude", label: "Claude Code (your login)", available: true, models: [] },
      { id: "fake", label: "Fake agent (tests)", available: true, models: [] },
    ];
    const resolved = (provider: string) => ({ provider, edit: "", options: "", plan: "", env: {} });
    expect(agentLabel({ resolved: resolved("claude"), providers })).toBe("Claude Code");
    expect(agentLabel({ resolved: resolved("fake"), providers })).toBe("Fake agent");
    expect(agentLabel({ resolved: resolved("openai"), providers })).toBeUndefined();
    expect(agentLabel(null)).toBeUndefined();
  });
});

describe("Design check card (#146)", () => {
  it("counts the open findings by kind", () => {
    expect(checkFindings([{ kind: "color" }, { kind: "color" }, { kind: "spacing" }, { kind: "color" }])).toEqual({ count: 4, byKind: { color: 3, spacing: 1 } });
    expect(checkFindings([])).toEqual({ count: 0, byKind: {} });
  });

  it("says what bypasses the tokens, by kind", () => {
    expect(checkSentence({ count: 4, byKind: { color: 3, spacing: 1 } })).toBe("3 colours and 1 spacing value bypass your tokens.");
    expect(checkSentence({ count: 1, byKind: { radius: 1 } })).toBe("1 corner radius bypasses your tokens.");
    expect(checkSentence({ count: 6, byKind: { color: 1, spacing: 2, "font-size": 1, radius: 2 } })).toBe(
      "1 colour, 2 spacing values, 1 font size and 2 corner radii bypass your tokens.",
    );
    expect(checkSentence({ count: 0, byKind: {} })).toBe("Every value on this screen uses your tokens.");
  });

  it("the canvas adds up every checked screen, by kind; no screen checked is no card", () => {
    expect(sumFindings([])).toBeNull();
    expect(sumFindings([null, undefined])).toBeNull();
    expect(sumFindings([{ count: 2, byKind: { color: 2 } }, null, { count: 3, byKind: { color: 1, spacing: 2 } }])).toEqual({ count: 5, byKind: { color: 3, spacing: 2 } });
    // A screen with nothing off still counts as checked: the canvas is all clear, not unknown.
    expect(sumFindings([{ count: 0, byKind: {} }])).toEqual({ count: 0, byKind: {} });
  });

  it("the canvas's all-clear names how many screens were checked", () => {
    expect(canvasAllClear(1)).toBe("Every value on the 1 checked screen uses your tokens.");
    expect(canvasAllClear(6)).toBe("Every value on the 6 checked screens uses your tokens.");
    expect(checkSentence({ count: 0, byKind: {} }, canvasAllClear(6))).toBe("Every value on the 6 checked screens uses your tokens.");
    expect(checkSentence({ count: 1, byKind: { color: 1 } }, canvasAllClear(6))).toBe("1 colour bypasses your tokens.");
  });
});
