import { describe, expect, it } from "vitest";
import type { Frame, SharedSection } from "../doc.js";
import { pageRoute, sectionRows } from "./sections.js";

const frame = (id: string, route: string, extra: Partial<Frame> = {}): Frame => ({ id, name: id, route, x: 0, y: 0, w: 10, h: 10, src: null, ...extra });
const section = (name: string, pages: string[], label = `${pages.length} pages`): SharedSection => ({ name, file: `components/${name}.html`, pages, label });

describe("shared sections in Screens (#1413, C07)", () => {
  it("maps a page file to the route the static server gives it", () => {
    expect(pageRoute("index.html")).toBe("/");
    expect(pageRoute("pricing.html")).toBe("/pricing.html");
    expect(pageRoute("pages/about.html")).toBe("/pages/about.html");
  });

  it("gives each section the first frame, in Screens order, whose page includes it", () => {
    const frames = [frame("home", "/"), frame("price", "/pricing.html")];
    const rows = sectionRows([section("site-header", ["index.html", "pricing.html"]), section("price-table", ["pricing.html"], "1 page")], frames);
    expect(rows.map((r) => [r.section.name, r.frame?.id])).toEqual([
      ["site-header", "home"],
      ["price-table", "price"],
    ]);
  });

  it("skips states and drafts, and leaves a section with no frame on the canvas without one", () => {
    const frames = [frame("home-empty", "/", { stateOf: "home" }), frame("d", "", { draft: true }), frame("home", "/index.html")];
    expect(sectionRows([section("site-header", ["index.html"])], frames)[0]!.frame?.id).toBe("home");
    expect(sectionRows([section("lonely", ["about.html"])], frames)[0]!.frame).toBeNull();
  });

  it("has no rows for a project without sections (a React app)", () => {
    expect(sectionRows(undefined, [frame("home", "/")])).toEqual([]);
    expect(sectionRows([], [frame("home", "/")])).toEqual([]);
  });
});
