import { describe, expect, it } from "vitest";
import { PROTOCOL_VERSION, TOKEN_USAGE_PROPERTIES } from "./protocol.js";
import {
  parseTokenRefs,
  refLocation,
  tokenUsageMessage,
  usageCountLabel,
  usageFromMessage,
  usageProperties,
  usagePropertiesLabel,
} from "./tokenUsage.js";

describe("tokenUsage (#356)", () => {
  it("compares the properties that fit the token's kind or name", () => {
    expect(usageProperties({ name: "--color-accent", value: "#2b59ff" })).toContain("background-color");
    expect(usageProperties({ name: "--color-accent", value: "#2b59ff" })).not.toContain("padding-top");
    expect(usageProperties({ name: "--space-2", value: "8px" })).toEqual(expect.arrayContaining(["padding-top", "row-gap", "margin-left"]));
    expect(usageProperties({ name: "--radius-md", value: "8px" })).toEqual([
      "border-top-left-radius",
      "border-top-right-radius",
      "border-bottom-right-radius",
      "border-bottom-left-radius",
    ]);
    expect(usageProperties({ name: "--font-size-sm", value: "13px" })).toEqual(["font-size"]);
    expect(usageProperties({ name: "--font-weight-medium", value: "500" })).toEqual(["font-weight"]);
    expect(usageProperties({ name: "--font-sans", value: '"Geist", sans-serif' })).toEqual(["font-family"]);
    expect(usageProperties({ name: "--shadow-card", value: "0 1px 2px #0001" })).toEqual(["box-shadow"]);
    expect(usageProperties({ name: "--z-modal", value: "100" })).toEqual([...TOKEN_USAGE_PROPERTIES]);
    // Every property the UI asks for is one the overlay accepts.
    for (const name of ["--color-a", "--space-1", "--radius-sm", "--font-size-sm", "--line-height-md", "--tracking-wide"]) {
      for (const p of usageProperties({ name, value: "1px" })) expect(TOKEN_USAGE_PROPERTIES as readonly string[]).toContain(p);
    }
  });

  it("builds the overlay request, with select for Select all", () => {
    const t = { name: "--color-accent", value: "#2b59ff" };
    expect(tokenUsageMessage(t)).toEqual({
      type: "inspa:token-usage",
      version: PROTOCOL_VERSION,
      name: "--color-accent",
      value: "#2b59ff",
      properties: usageProperties(t),
    });
    expect(tokenUsageMessage(t, true).select).toBe(true);
  });

  it("reads the overlay's answer and labels it", () => {
    expect(
      usageFromMessage({
        type: "inspa:token-usage-result",
        version: PROTOCOL_VERSION,
        name: "--color-accent",
        count: 12,
        srcs: ["a.tsx:1:1", 3 as unknown as string],
        properties: ["background-color"],
      }),
    ).toEqual({ name: "--color-accent", count: 12, srcs: ["a.tsx:1:1"], properties: ["background-color"] });
    expect(usageCountLabel(12)).toBe("12 on this page");
    expect(usageCountLabel(0)).toBe("Not used on this page");
    expect(usagePropertiesLabel(["background-color", "color"])).toBe("as background-color, color");
    expect(usagePropertiesLabel([])).toBe("");
  });

  it("parses file references", () => {
    expect(
      parseTokenRefs({
        refs: [{ file: "src/Button.css", line: 15, text: "background: var(--color-accent);" }, { file: 1 }, { file: "t.css", line: 2, text: "--x: 1;", definition: true }],
        truncated: true,
      }),
    ).toEqual({
      refs: [
        { file: "src/Button.css", line: 15, text: "background: var(--color-accent);" },
        { file: "t.css", line: 2, text: "--x: 1;", definition: true },
      ],
      truncated: true,
    });
    expect(parseTokenRefs(null)).toEqual({ refs: [], truncated: false });
    expect(refLocation({ file: "src/Button.css", line: 15 })).toBe("src/Button.css:15");
  });
});
