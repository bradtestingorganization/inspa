import { describe, expect, it } from "vitest";
import { readSections, type SharedSectionInfo } from "./sharedSections.js";

const header: SharedSectionInfo = {
  name: "site-header",
  tag: "site-header",
  file: "components/site-header.html",
  pages: ["index.html", "pricing.html"],
  uses: 2,
  usesByPage: { "index.html": 1, "pricing.html": 1 },
  label: "2 pages",
};

describe("shared sections on the canvas", () => {
  it("reads the API reply, and none from a project without sections", () => {
    expect(readSections({ sections: [header, { bad: 1 }] })).toEqual([header]);
    expect(readSections({ sections: [] })).toEqual([]);
    expect(readSections(null)).toEqual([]);
    expect(readSections({ router: "react-router" })).toEqual([]);
  });
});
