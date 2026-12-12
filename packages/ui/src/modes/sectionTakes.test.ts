import { describe, expect, it } from "vitest";
import { sectionPageCount, sectionTakesAsk, sectionTakesMade } from "./sectionTakes.js";

const prompt = (over: Partial<{ x3: boolean; section: string | undefined; src: string | undefined }> = {}) => {
  // A key given as undefined means "none", not the default.
  const section = "section" in over ? over.section : "site-header";
  const src = "src" in over ? over.src : "components/site-header.html:3:5";
  const x3 = over.x3 ?? true;
  return {
    text: "A bolder header",
    x3,
    target: { ...(section ? { section } : {}), ...(src ? { element: { src } } : {}) },
  };
};

describe("sectionTakesAsk (DX-14, #1601)", () => {
  it("asks for three HTML takes of the section's own file, from the page it was asked on", () => {
    expect(sectionTakesAsk(prompt(), "/pricing.html")).toEqual({
      prompt: "A bolder header",
      takes: 3,
      name: "site-header",
      parent: { route: "/pricing.html", file: "components/site-header.html" },
    });
  });

  it("takes the file from a src with or without a column", () => {
    expect(sectionTakesAsk(prompt({ src: "sections/site-footer.html:7" }), "/")?.parent.file).toBe("sections/site-footer.html");
    expect(sectionTakesAsk(prompt({ src: "sections/site-footer.html" }), "/")?.parent.file).toBe("sections/site-footer.html");
  });

  it("names the set for the section in plain letters", () => {
    expect(sectionTakesAsk(prompt({ section: "Site Header!" }), "/")?.name).toBe("site-header");
    expect(sectionTakesAsk(prompt({ section: "***" }), "/")?.name).toBe("section");
  });

  it("is not a section ask without ×3, a section, an element or an HTML file", () => {
    expect(sectionTakesAsk(prompt({ x3: false }), "/")).toBeNull();
    expect(sectionTakesAsk(prompt({ section: undefined }), "/")).toBeNull();
    expect(sectionTakesAsk(prompt({ src: undefined }), "/")).toBeNull();
    expect(sectionTakesAsk(prompt({ src: "src/Header.tsx:4:2" }), "/")).toBeNull();
  });

  it("never names a file outside the project or a route that isn't a path", () => {
    expect(sectionTakesAsk(prompt({ src: "../secret.html:1" }), "/")).toBeNull();
    expect(sectionTakesAsk(prompt({ src: "components/../../x.html:1" }), "/")).toBeNull();
    expect(sectionTakesAsk(prompt({ src: "/etc/x.html:1" }), "/")).toBeNull();
    expect(sectionTakesAsk(prompt(), "pricing.html")).toBeNull();
  });

  it("says once how many pages the pick changes", () => {
    expect(sectionTakesMade("site-header", 3)).toBe("Made 3 takes of <site-header> to pick from. The one you make real changes all 3 pages");
    expect(sectionTakesMade("site-header", 1)).toBe("Made 3 takes of <site-header> to pick from. The one you make real changes the 1 page that has it");
    expect(sectionTakesMade("site-header")).toBe("Made 3 takes of <site-header> to pick from. The one you make real changes every page that has it");
  });

  it("counts a section's pages from GET /api/sections", () => {
    const answer = {
      sections: [
        { name: "site-header", label: "3 pages", pages: ["index.html", "pricing.html", "story.html"] },
        { name: "x", pages: [] },
      ],
    };
    expect(sectionPageCount(answer, "site-header")).toBe(3);
    expect(sectionPageCount(answer, "nope")).toBeUndefined();
    expect(sectionPageCount({}, "site-header")).toBeUndefined();
    expect(sectionPageCount(null, "site-header")).toBeUndefined();
  });
});
