import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { includesIn, readPages, sectionLabel, sectionsOf, sharedSections } from "./sections.js";

const TEMPLATE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../templates/html-css");
const page = (body: string) => `<!doctype html><html><body>${body}</body></html>`;
const inc = (src: string) => `<html-include src="${src}"></html-include>`;

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
function project(files: Record<string, string>): string {
  const dir = mkdtempSync(path.join(tmpdir(), "inspa-sections-"));
  dirs.push(dir);
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    writeFileSync(path.join(dir, rel), text);
  }
  return dir;
}

describe("shared sections", () => {
  it("lists the template's sections with their pages and use counts", () => {
    const sections = sharedSections(TEMPLATE);
    const by = Object.fromEntries(sections.map((s) => [s.name, s]));
    expect(by["site-header"]).toMatchObject({
      file: "components/site-header.html",
      tag: "site-header",
      pages: ["index.html", "pricing.html"],
      uses: 2,
      label: "2 pages",
    });
    expect(by["site-footer"]).toMatchObject({ pages: ["index.html", "pricing.html"], label: "2 pages" });
    expect(by["feature-card"]).toMatchObject({
      tag: "site-feature-card",
      uses: 5,
      usesByPage: { "index.html": 3, "pricing.html": 2 },
      label: "5 uses",
    });
  });

  it("orders them as C07 does: most pages first, a once-per-page section before a repeated part, then first use", () => {
    // site-header, site-footer and feature-card are on both pages; feature-card repeats; button is on one page.
    expect(sharedSections(TEMPLATE).map((s) => s.name)).toEqual(["site-header", "site-footer", "feature-card", "button"]);
    const dir = project({
      "a.html": page(inc("components/z-nav.html") + inc("components/a-foot.html")),
      "b.html": page(inc("components/z-nav.html") + inc("components/a-foot.html")),
      "components/z-nav.html": "<nav>n</nav>",
      "components/a-foot.html": "<footer>f</footer>",
    });
    expect(sharedSections(dir).map((s) => s.name)).toEqual(["z-nav", "a-foot"]);
  });

  it("counts a partial used twice on one page as two uses on one page", () => {
    const dir = project({
      "index.html": page(inc("components/card.html") + inc("components/card.html")),
      "components/card.html": "<div class=card>{{title}}</div>",
    });
    expect(sharedSections(dir)).toEqual([
      expect.objectContaining({ name: "card", pages: ["index.html"], uses: 2, usesByPage: { "index.html": 2 }, label: "2 uses" }),
    ]);
  });

  it("counts nested partials once per use of their includer, on the includer's pages", () => {
    const dir = project({
      "index.html": page(inc("components/footer.html")),
      "about/team.html": page(inc("/components/footer.html") + inc("/components/footer.html")),
      "components/footer.html": `<footer>${inc("components/button.html")}</footer>`,
      "components/button.html": "<a class=btn>Go</a>",
      "components/unused.html": "<p>never</p>",
    });
    const sections = sharedSections(dir);
    expect(sections.map((s) => s.name)).toEqual(["footer", "button"]);
    // The nested src resolves against the page, as scripts/include.js does: about/components/button.html is not it.
    expect(sections[1]).toMatchObject({ pages: ["index.html"], uses: 1 });
    expect(sections[0]).toMatchObject({ pages: ["about/team.html", "index.html"], uses: 3, label: "3 uses" });
  });

  it("counts only the pages it is given, when given them", () => {
    const sections = sharedSections(TEMPLATE, ["pricing.html", "gone.html"]);
    expect(sections.find((s) => s.name === "site-header")).toMatchObject({ pages: ["pricing.html"], label: "1 page" });
    expect(sections.find((s) => s.name === "feature-card")).toMatchObject({ uses: 2, label: "2 uses" });
  });

  it("stops at an include loop", () => {
    const sections = sectionsOf(
      [{ file: "index.html", html: page(inc("components/a.html")) }],
      [
        { file: "components/a.html", html: inc("components/b.html") },
        { file: "components/b.html", html: inc("components/a.html") },
      ],
    );
    expect(sections.every((s) => s.pages.length === 1 && s.uses > 0)).toBe(true);
  });

  it("reads only pages, not partials, dotted folders or inspa's own", () => {
    const dir = project({
      "index.html": page(""),
      "components/x.html": "<p>x</p>",
      ".git/x.html": page(""),
      "inspa/drafts/d.html": page(""),
      "blog/post.html": page(""),
    });
    expect(readPages(dir).map((p) => p.file)).toEqual(["blog/post.html", "index.html"]);
  });

  it("labels and include parsing", () => {
    expect(sectionLabel(1, 1)).toBe("1 page");
    expect(sectionLabel(3, 3)).toBe("3 pages");
    expect(sectionLabel(2, 6)).toBe("6 uses");
    expect(includesIn(`<html-include data-x="a>b" src='../components/x.html?v=1'></html-include>`, "blog/p.html")).toEqual(["components/x.html"]);
    expect(includesIn(`<html-include src="https://cdn.example/x.html"></html-include>`, "index.html")).toEqual([]);
  });
});
