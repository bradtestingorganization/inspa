/** Webflow-ready export (#566 part 4): class selectors only (or listed), every token a variable, images in images/. */
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { exportFileName, staticExportResponse } from "./export.js";
import { splitCss } from "./web-components.js";
import { elementsOf, isClassSelector, matches, parseSelector, rewrittenClass, variableType, webflowSite, withFallbacks } from "./webflow.js";
import { readZip } from "./zip.js";

const TEMPLATE = new URL("../../../../templates/html-css", import.meta.url).pathname;

let tmp: string;
let dir: string;
beforeAll(() => {
  tmp = mkdtempSync(path.join(tmpdir(), "inspa-webflow-"));
  dir = path.join(tmp, "site");
  cpSync(TEMPLATE, dir, { recursive: true });
});
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const text = (files: { path: string; data: Buffer }[], p: string) => files.find((f) => f.path === p)!.data.toString("utf8");

/** Every selector of a stylesheet, at-rule bodies included. */
function selectors(css: string): string[] {
  return splitCss(css, "x").flatMap((r) => {
    if (!r.atRule) return r.selector.split(",").map((s) => s.trim());
    if (!r.text.includes("{")) return [];
    return selectors(r.text.slice(r.text.indexOf("{") + 1, r.text.lastIndexOf("}")));
  });
}

describe("the HTML/CSS template as a Webflow-ready site", () => {
  it("ships one stylesheet, variables.json, WEBFLOW.md and the pages, and nothing of the source styles/", () => {
    const { files, warnings } = webflowSite(dir);
    expect(warnings).toEqual([]);
    expect(files.map((f) => f.path)).toEqual(["WEBFLOW.md", "css/site.css", "index.html", "pricing.html", "variables.json"]);
    for (const page of ["index.html", "pricing.html"]) {
      const html = text(files, page);
      expect(html.match(/<link\b[^>]*stylesheet[^>]*>/g)).toEqual(['<link rel="stylesheet" href="css/site.css" />']);
      expect(html).not.toContain("html-include");
      expect(html).not.toContain("include.js");
    }
  });

  it("leaves only class selectors in the stylesheet, or lists each other one in WEBFLOW.md", () => {
    const { files, kept } = webflowSite(dir);
    const css = text(files, "css/site.css");
    const readme = text(files, "WEBFLOW.md");
    const others = selectors(css).filter((s) => !isClassSelector(s));
    expect(others.sort()).toEqual([...kept].sort());
    for (const s of kept) expect(readme).toContain(`- \`${s}\``);
    expect(css).not.toMatch(/(^|\n)\s*(body|h1|p|a)\s*[,{]/);
    expect(selectors(css).filter((sel) => sel.includes("#"))).toEqual([]);
  });

  it("puts every rewritten class on an element it used to match, and lists the rewrites", () => {
    const { files, rewritten } = webflowSite(dir);
    expect(rewritten.get("body")).toBe("wf-body");
    expect(rewritten.get(".site-header nav a")).toBe("wf-site-header-nav-a");
    const pages = text(files, "index.html") + text(files, "pricing.html");
    const readme = text(files, "WEBFLOW.md");
    for (const [from, cls] of rewritten) {
      expect(readme).toContain(`| \`${from}\` | \`.${cls}\` |`);
      if (from === "h2") continue; // the template's pages have no <h2>
      expect(pages, cls).toMatch(new RegExp(`class="[^"]*\\b${cls}\\b`));
    }
    expect(text(files, "index.html")).toContain('<a class="wf-a wf-site-header-nav-a" href="pricing.html">');
    expect(text(files, "index.html")).toContain('<body class="wf-body">');
  });

  it("has every :root token in variables.json, drops :root and gives each var() its literal fallback", () => {
    const { files, variables } = webflowSite(dir);
    const json = JSON.parse(text(files, "variables.json")) as { variables: { name: string; type: string; value: string }[] };
    expect(json.variables).toEqual(variables);
    const tokensCss = text(webflowSite(dir).files, "css/site.css");
    const source = readZipText(dir, "styles/tokens.css");
    const names = [...source.matchAll(/(--[\w-]+)\s*:/g)].map((m) => m[1]!.slice(2));
    expect(json.variables.map((v) => v.name).sort()).toEqual(names.sort());
    expect(json.variables.find((v) => v.name === "color-accent")).toEqual({ name: "color-accent", type: "color", value: "#0f6e66" });
    expect(json.variables.find((v) => v.name === "space-4")).toMatchObject({ type: "size", value: "16px" });
    expect(json.variables.find((v) => v.name === "font-sans")).toMatchObject({ type: "font-family" });
    expect(tokensCss).not.toContain(":root");
    expect(tokensCss).not.toMatch(/var\(--[\w-]+\)/);
    expect(tokensCss).toContain("var(--color-accent, #0f6e66)");
  });

  it("is served as target webflow with a -webflow.zip name", () => {
    const res = staticExportResponse(dir, { target: "webflow" });
    expect(res.status).toBe(200);
    expect(res.headers["Content-Disposition"]).toBe('attachment; filename="site-webflow.zip"');
    expect(readZip(res.body as Buffer).map((e) => e.path)).toContain("variables.json");
    expect(exportFileName(dir, "webflow")).toBe("site-webflow.zip");
  });
});

function readZipText(projectDir: string, p: string): string {
  return readZip(staticExportResponse(projectDir, { target: "zip" }).body as Buffer)
    .find((e) => e.path === p)!
    .data.toString("utf8");
}

describe("images, nested tokens and selectors that stay", () => {
  let small: string;
  beforeAll(() => {
    small = path.join(tmp, "small");
    mkdirSync(path.join(small, "img", "hero"), { recursive: true });
    mkdirSync(path.join(small, "css"), { recursive: true });
    writeFileSync(path.join(small, "img", "hero", "tea.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    writeFileSync(path.join(small, "img", "bg.svg"), "<svg xmlns='http://www.w3.org/2000/svg'/>");
    writeFileSync(
      path.join(small, "css", "main.css"),
      [
        ":root { --leaf: #2e4a2a; --ink: var(--leaf); color-scheme: light; }",
        ".hero { background: url(../img/bg.svg); color: var(--ink); }",
        "#top > li { margin: 0; }",
        "@media (max-width: 600px) { .hero h2:hover { color: var(--leaf); } }",
      ].join("\n"),
    );
    writeFileSync(
      path.join(small, "index.html"),
      `<!doctype html><html><head><link rel="stylesheet" href="css/main.css"><script src="app.js"></script></head>
<body><div class="hero"><h2>Tea</h2><img src="img/hero/tea.png" srcset="img/hero/tea.png 2x" alt=""></div><ul id="top"><li>x</li></ul></body></html>`,
    );
    writeFileSync(path.join(small, "app.js"), "console.log(1)");
  });

  it("moves images into images/ and rewrites the page and CSS links to them", () => {
    const { files } = webflowSite(small);
    const paths = files.map((f) => f.path);
    expect(paths).toEqual(expect.arrayContaining(["images/tea.png", "images/bg.svg", "app.js", "css/site.css"]));
    expect(paths).not.toContain("img/hero/tea.png");
    expect(paths).not.toContain("css/main.css");
    const html = text(files, "index.html");
    expect(html).toContain('src="images/tea.png" srcset="images/tea.png 2x"');
    expect(text(files, "css/site.css")).toContain("url(../images/bg.svg)");
  });

  it("resolves nested tokens, rewrites inside @media, and lists what it can't rewrite, scripts and :root leftovers", () => {
    const { files, kept, variables } = webflowSite(small);
    const css = text(files, "css/site.css");
    expect(variables).toEqual([
      { name: "leaf", type: "color", value: "#2e4a2a" },
      { name: "ink", type: "color", value: "#2e4a2a" },
    ]);
    expect(css).toContain("color: var(--ink, #2e4a2a)");
    expect(css).toContain(".wf-hero-h2:hover");
    expect(text(files, "index.html")).toContain('<h2 class="wf-hero-h2">');
    expect(kept).toEqual(expect.arrayContaining(["#top > li", ":root"]));
    const readme = text(files, "WEBFLOW.md");
    expect(readme).toContain("- `#top > li`");
    expect(readme).toContain("index.html: app.js");
  });
});

describe("the selector helpers", () => {
  it("tells class selectors from the rest", () => {
    expect(isClassSelector(".button")).toBe(true);
    expect(isClassSelector(".a.b:hover")).toBe(true);
    expect(isClassSelector("a")).toBe(false);
    expect(isClassSelector(".a .b")).toBe(false);
    expect(parseSelector("#id")).toBeNull();
    expect(parseSelector("a > b")).toBeNull();
    expect(parseSelector("[data-x]")).toBeNull();
    expect(parseSelector(":not(.a)")).toBeNull();
    expect(rewrittenClass(parseSelector(".site-header nav a")!.parts)).toBe("wf-site-header-nav-a");
  });

  it("matches descendant chains against a tag-stack walk", () => {
    const els = elementsOf('<div class="x"><br><p><span class="y">t</span></p></div><span class="y">u</span>');
    const spans = els.filter((e) => e.tag === "span");
    const sel = parseSelector(".x p .y")!.parts;
    expect(spans.map((s) => matches(s, sel))).toEqual([true, false]);
  });

  it("types tokens as Webflow variables and adds literal fallbacks", () => {
    expect(variableType("--c", "rgb(1 2 3)")).toBe("color");
    expect(variableType("--s", "1.5rem")).toBe("size");
    expect(variableType("--n", "1.2")).toBe("number");
    expect(variableType("--p", "50%")).toBe("percentage");
    expect(variableType("--shadow", "0 1px 2px rgb(0 0 0 / 0.1)")).toBe("other");
    expect(withFallbacks("a: var(--x); b: var(--y)", new Map([["--x", "1px"]]))).toBe("a: var(--x, 1px); b: var(--y)");
  });
});
