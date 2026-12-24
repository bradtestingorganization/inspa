import { describe, expect, it } from "vitest";
import { parseScopeInfo, type DeclaredBreakpoint } from "./breakpointScope.js";

const bp = (width: number, query: DeclaredBreakpoint["query"] = "max-width", file = "src/a.css"): DeclaredBreakpoint => ({ width, query, file });

describe("breakpoint scope (#395)", () => {
  it("parses the server's answer, dropping malformed entries", () => {
    expect(
      parseScopeInfo({
        breakpoints: [bp(640), { width: "x", query: "max-width", file: "a" }, { width: 3, query: "aspect", file: "a" }, null],
        rule: { selector: ".card", file: "src/Card.css" },
      }),
    ).toEqual({ breakpoints: [bp(640)], rule: { selector: ".card", file: "src/Card.css" } });
    expect(parseScopeInfo(null)).toEqual({ breakpoints: [], rule: null });
  });
});
