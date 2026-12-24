import { describe, expect, it } from "vitest";
import { directNeedsAgent } from "./directWrite.js";

describe("directNeedsAgent", () => {
  it("hands refusals the agent can do to the agent, and keeps the rest as errors", () => {
    for (const r of ["expression", "no-classname", "no-class", "no-rule", "ambiguous", "shared", "mismatch", "not-found"])
      expect(directNeedsAgent(r)).toBe(true);
    for (const r of ["busy", "invalid", "out-of-scope", undefined]) expect(directNeedsAgent(r)).toBe(false);
  });
});
