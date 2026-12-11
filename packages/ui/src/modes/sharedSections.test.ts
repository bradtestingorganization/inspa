import { describe, expect, it } from "vitest";
import {
  firstPageWith,
  readSections,
  SECTION_COMPOSER_PLACEHOLDER,
  SECTION_SCOPE,
  sectionChip,
  sectionForStamp,
  sectionNote,
  sectionUsedOn,
  stampFile,
  type SharedSectionInfo,
} from "./sharedSections.js";

const header: SharedSectionInfo = {
  name: "site-header",
  tag: "site-header",
  file: "components/site-header.html",
  pages: ["index.html", "pricing.html"],
  uses: 2,
  usesByPage: { "index.html": 1, "pricing.html": 1 },
  label: "2 pages",
};
const card: SharedSectionInfo = { ...header, name: "feature-card", tag: "site-feature-card", file: "components/feature-card.html", uses: 5, label: "5 uses" };

describe("shared sections on the canvas", () => {
  it("resolves a stamped element inside a partial to its section, and page markup to none", () => {
    expect(stampFile("components/site-header.html:3:5")).toBe("components/site-header.html");
    expect(stampFile("index.html:12")).toBe("index.html");
    expect(stampFile("")).toBeNull();
    expect(sectionForStamp([header, card], "components/site-header.html:3:5")).toBe(header);
    expect(sectionForStamp([header, card], "pricing.html:14:7")).toBeNull();
    expect(sectionForStamp([header], null)).toBeNull();
  });

  it("has C07's words", () => {
    expect(sectionChip(header)).toBe("<site-header>");
    expect(SECTION_SCOPE).toBe("all pages");
    expect(SECTION_COMPOSER_PLACEHOLDER).toBe("Describe a change to every page");
    expect(sectionNote(header)).toBe("<site-header> is a shared section. Edit it once, it changes on all 2 pages.");
    expect(sectionNote({ name: "x", pages: ["a.html"] })).toBe("<x> is a shared section. Edit it once, it changes on its 1 page.");
    expect(sectionUsedOn(header)).toBe("2 pages");
    for (const word of ["commit", "branch", "repo", "git"]) expect(sectionNote(header).toLowerCase()).not.toContain(word);
  });

  it("reads the API reply, and none from a project without sections", () => {
    expect(readSections({ sections: [header, { bad: 1 }] })).toEqual([header]);
    expect(readSections({ sections: [] })).toEqual([]);
    expect(readSections(null)).toEqual([]);
    expect(readSections({ router: "react-router" })).toEqual([]);
  });

  it("picks the first page in screen order that has the section", () => {
    expect(firstPageWith(header, ["about.html", "pricing.html", "index.html"])).toBe("pricing.html");
    expect(firstPageWith(header, [])).toBe("index.html");
  });
});
