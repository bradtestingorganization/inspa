import { describe, expect, it } from "vitest";
import { findFigmaLink } from "./figma.js";

describe("findFigmaLink (#738)", () => {
  it("finds a figma.com design link with its node id", () => {
    expect(findFigmaLink("like https://figma.com/design/K9z/Name?node-id=1-2.")).toEqual({
      url: "https://figma.com/design/K9z/Name?node-id=1-2",
      fileKey: "K9z",
      nodeId: "1:2",
    });
    expect(findFigmaLink("https://www.figma.com/file/K9/x")?.nodeId).toBeUndefined();
  });
  it("ignores other links", () => {
    expect(findFigmaLink("https://www.figma.com/community/file/1")).toBeNull();
    expect(findFigmaLink("make it pop")).toBeNull();
  });
});
