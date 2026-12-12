import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { addHtmlMenuLink, DraftPageError, htmlPageSource, htmlPromotionTarget, makeHtmlPage, validHtmlPromotionFile } from "./prototypes.js";

// C07 (#1452): Make it real in an HTML/CSS project, on a copy of the built-in template.
const TEMPLATE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../templates/html-css");

let root: string;
const read = (f: string) => readFileSync(path.join(root, f), "utf8");

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "inspa-html-page-"));
  cpSync(TEMPLATE, root, { recursive: true });
  // The template ships a Pricing page; the tests draw it anew.
  rmSync(path.join(root, "pricing.html"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("htmlPromotionTarget", () => {
  it("puts the page beside the project's other pages, its route the file", () => {
    expect(htmlPromotionTarget(root, "pricing")).toEqual({
      slug: "pricing",
      file: "pricing.html",
      route: "/pricing.html",
    });
  });
  it("uses pages/ when the pages live there", () => {
    const only = mkdtempSync(path.join(tmpdir(), "inspa-html-pages-"));
    try {
      cpSync(path.join(root, "index.html"), path.join(only, "pages", "home.html"), { recursive: true });
      expect(htmlPromotionTarget(only, "pricing").file).toBe("pages/pricing.html");
    } finally {
      rmSync(only, { recursive: true, force: true });
    }
  });
});

describe("validHtmlPromotionFile", () => {
  it("takes an .html page inside the project", () => {
    expect(validHtmlPromotionFile("pricing.html")).toBe(true);
    expect(validHtmlPromotionFile("pages/pricing.html")).toBe(true);
  });
  it("refuses other files, paths out of the project and inspa's own folders", () => {
    for (const f of ["pricing.tsx", "../pricing.html", "/pricing.html", "a/../pricing.html", ".inspa/p.html", "inspa/drafts/p.html", "a\\b.html", ""]) {
      expect(validHtmlPromotionFile(f), f).toBe(false);
    }
  });
});

describe("htmlPageSource", () => {
  it("links the project's stylesheets, keeps the shared sections and titles the page like its siblings", () => {
    writeFileSync(path.join(root, "about.html"), read("index.html").replace("<title>__PROJECT_NAME__</title>", "<title>About · __PROJECT_NAME__</title>"));
    const html = htmlPageSource(root, "Pricing");
    expect(html).toContain('<link rel="stylesheet" href="styles/tokens.css" />');
    expect(html).toContain('<link rel="stylesheet" href="styles/components.css" />');
    expect(html).toContain('<script type="module" src="scripts/include.js"></script>');
    expect(html).toContain("<title>Pricing · __PROJECT_NAME__</title>");
    expect(html).toContain('<html-include src="components/site-header.html" data-brand="__PROJECT_NAME__"></html-include>');
    expect(html).toContain('<html-include src="components/site-footer.html"');
    expect(html).toContain("<h1>Pricing</h1>");
    // The home page's own content stays there.
    expect(html).not.toContain("Get started");
    expect(html.indexOf("site-header")).toBeLessThan(html.indexOf("<main"));
    expect(html.indexOf("site-footer")).toBeGreaterThan(html.indexOf("</main>"));
  });
  it("copies the header and footer markup the pages share when there are no partials", () => {
    const page = (body: string) =>
      `<!doctype html>\n<html lang="en">\n  <head>\n    <title>X · Shop</title>\n    <link rel="stylesheet" href="site.css" />\n  </head>\n  <body>\n${body}\n  </body>\n</html>\n`;
    const header = '    <header class="top"><nav><a href="index.html">Home</a></nav></header>';
    rmSync(path.join(root, "index.html"));
    writeFileSync(path.join(root, "index.html"), page(`${header}\n    <main><p>home</p></main>\n    <footer>© Shop</footer>`));
    writeFileSync(path.join(root, "about.html"), page(`${header}\n    <main><p>about</p></main>\n    <footer>© Shop</footer>`));
    const html = htmlPageSource(root, "Contact <us>");
    expect(html).toContain('<header class="top"><nav><a href="index.html">Home</a></nav></header>');
    expect(html).toContain("<footer>© Shop</footer>");
    expect(html).toContain('href="site.css"');
    expect(html).toContain("<h1>Contact &lt;us&gt;</h1>");
    expect(html).not.toContain("<p>home</p>");
  });
});

describe("makeHtmlPage", () => {
  it("writes pricing.html from the name or the route, and leaves the other pages alone", () => {
    const index = read("index.html");
    const header = read("components/site-header.html");
    const made = makeHtmlPage(root, { name: "Pricing", route: "/pricing" });
    expect(made).toMatchObject({
      route: "/pricing.html",
      file: "pricing.html",
      component: "Pricing",
      router: "file-routes",
      files: ["pricing.html"],
    });
    expect(read("pricing.html")).toContain('href="styles/tokens.css"');
    expect(read("index.html")).toBe(index);
    expect(read("components/site-header.html")).toBe(header);
  });
  it("refuses a page that is there already, and an unnamed one", () => {
    makeHtmlPage(root, { name: "Pricing" });
    expect(() => makeHtmlPage(root, { name: "Pricing" })).toThrow(DraftPageError);
    try {
      makeHtmlPage(root, { name: "Pricing" });
    } catch (e) {
      expect((e as DraftPageError).reason).toBe("taken");
    }
    expect(() => makeHtmlPage(root, { name: "!!" })).toThrow(DraftPageError);
    expect(() => makeHtmlPage(root, { name: "Home", route: "/index.html" })).toThrow(DraftPageError);
  });
  it("refuses Make it a page (existing) with no-router and writes nothing (#1462)", () => {
    const index = read("index.html");
    try {
      makeHtmlPage(root, { name: "Pricing", route: "/pricing", existing: true });
      expect.unreachable();
    } catch (e) {
      expect((e as DraftPageError).reason).toBe("no-router");
    }
    expect(existsSync(path.join(root, "pricing.html"))).toBe(false);
    expect(read("index.html")).toBe(index);
  });
  it("with menu, adds one link to the shared menu in the same write", () => {
    const made = makeHtmlPage(root, { name: "Contact", menu: true });
    expect(made.files).toEqual(["contact.html", "components/site-header.html"]);
    const nav = read("components/site-header.html");
    expect(nav).toContain('      <a href="pricing.html">Pricing</a>\n      <a href="contact.html">Contact</a>\n    </nav>');
    expect(nav.match(/contact\.html/g)).toHaveLength(1);
  });
  it("with menu, leaves a menu that links the page already", () => {
    // The template's header links pricing.html although the test removed the page.
    expect(makeHtmlPage(root, { name: "Pricing", menu: true }).files).toEqual(["pricing.html"]);
  });
});

describe("addHtmlMenuLink", () => {
  it("adds the link to every page's own menu, once", () => {
    const page = (n: string) =>
      `<!doctype html>\n<html>\n<body>\n  <nav>\n    <a href="index.html">Home</a>\n  </nav>\n  <main>${n}</main>\n</body>\n</html>\n`;
    rmSync(path.join(root, "components"), { recursive: true });
    writeFileSync(path.join(root, "index.html"), page("home"));
    writeFileSync(path.join(root, "about.html"), page("about"));
    writeFileSync(path.join(root, "pricing.html"), page("pricing"));
    expect(addHtmlMenuLink(root, "pricing.html", "Pricing").sort()).toEqual(["about.html", "index.html", "pricing.html"]);
    expect(read("about.html")).toContain('    <a href="index.html">Home</a>\n    <a href="pricing.html">Pricing</a>\n  </nav>');
    expect(addHtmlMenuLink(root, "pricing.html", "Pricing")).toEqual([]);
    expect(existsSync(path.join(root, "components"))).toBe(false);
  });
});
