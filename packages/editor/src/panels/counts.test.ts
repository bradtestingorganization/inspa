import { beforeEach, describe, expect, it } from "vitest";
import { checksTotal, railCounts } from "./counts.js";

describe("railCounts.clearChecks", () => {
  beforeEach(() => railCounts.setState({ checksBy: {} }));

  it("drops a fixed finding from every screen that had it, read again or not", () => {
    const gap = "off-token|src/layout/PageHeader.tsx:12|gap";
    railCounts.getState().setChecks("s1", [gap, "off-token|a|color"]);
    railCounts.getState().setChecks("s6", [gap]);
    railCounts.getState().setChecks("s7", ["contrast|b|color"]);
    railCounts.getState().clearChecks([gap]);
    expect(railCounts.getState().checksBy).toEqual({ s1: ["off-token|a|color"], s6: [], s7: ["contrast|b|color"] });
    expect(checksTotal(railCounts.getState().checksBy)).toBe(2);
  });

  it("leaves the state as it was when no screen had the finding", () => {
    railCounts.getState().setChecks("s1", ["off-token|a|color"]);
    const before = railCounts.getState().checksBy;
    railCounts.getState().clearChecks(["off-token|z|gap"]);
    expect(railCounts.getState().checksBy).toBe(before);
  });
});
