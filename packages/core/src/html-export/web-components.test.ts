// @vitest-environment jsdom
/** Shared sections as web components (#566 part 2): names, the CSS split, and a page built only from the tags. */
import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { exportSiteZip, staticExportResponse } from "./export.js";
import { collectSite } from "./site.js";
import { classesIn, readPartials, ruleOwner, splitCss, webComponents, webComponentTag } from "./web-components.js";
import { readZip } from "./zip.js";

// jsdom replaces the global URL, so resolve the template from this file's path.
const TEMPLATE = path.join(path.dirname(fileURLToPath(import.meta.url)), "../../../../templates/html-css");

let tmp: string;
let dir: string;
beforeAll(() => {
  tmp = mkdtempSync(path.join(tmpdir(), "inspa-wc-"));
  dir = path.join(tmp, "site");
  cpSync(TEMPLATE, dir, { recursive: true });
});
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const build = () => {
  const sheets = collectSite(dir).filter((f) => f.path.endsWith(".css"));
  return webComponents(readPartials(dir), sheets);
};

describe("webComponentTag", () => {
  it("is site- plus the partial's kebab name, a valid custom element name", () => {
    expect(webComponentTag("components/feature-card.html")).toBe("site-feature-card");
    expect(webComponentTag("components/button.html")).toBe("site-button");
    expect(webComponentTag("components/site-header.html")).toBe("site-header");
    expect(webComponentTag("components/pricing_table.html")).toBe("site-pricing-table");
    expect(webComponentTag("components/2col.html")).toBe("site-page2col");
    for (const p of readPartials(dir)) expect(webComponentTag(p.file)).toMatch(/^[a-z][a-z0-9]*-[a-z0-9-]*$/);
  });
});

describe("the CSS split", () => {
  it("gives a rule to the one partial holding all its classes, and keeps the rest shared", () => {
    const classes = new Map([
      ["site-header", classesIn('<header class="site-header"><div class="container"><a class="brand">x</a></div></header>')],
      ["site-footer", classesIn('<footer class="site-footer"><div class="container">x</div></footer>')],
    ]);
    const rules = splitCss(
      ".brand{a:1}\n.site-header .container{b:2}\n.container{c:3}\nh1{d:4}\n.brand,#x{e:5}\n@media (x){.brand{f:6}}\n.site-footer:hover{g:7}",
      "s.css",
    );
    expect(rules.map((r) => ruleOwner(r, classes))).toEqual(["site-header", "site-header", null, null, null, null, "site-footer"]);
  });

  it("bundles each template partial's own rules and lists the shared ones in the README", () => {
    const { files, shared } = build();
    const card = files.find((f) => f.path === "components/site-feature-card.js")!.data.toString();
    expect(card).toContain(".feature-card h3");
    expect(card).not.toContain(".site-header");
    const header = files.find((f) => f.path === "components/site-header.js")!.data.toString();
    expect(header).toContain(".brand");
    expect(header).toContain(".site-header nav a");
    expect(shared.map((r) => r.selector)).toEqual(expect.arrayContaining([":root", ".container", ".grid", "body"]));
    const readme = files.find((f) => f.path === "components/README.md")!.data.toString();
    expect(readme).toContain('<script type="module" src="components/index.js"></script>');
    for (const tag of ["site-header", "site-footer", "site-button", "site-feature-card"]) expect(readme).toContain(`<${tag}>`);
    expect(readme).toContain("`styles/base.css`: `.container`");
  });
});

describe("the generated elements", () => {
  it("index.js imports every element", () => {
    const { files } = build();
    const index = files.find((f) => f.path === "components/index.js")!.data.toString();
    expect(index.match(/^import /gm)).toHaveLength(4);
  });

  it("a page built only from the tags renders the same text and classes as the original page", async () => {
    const { files } = build();
    // Run each module as the browser would (vite won't import files from outside the project, so evaluate them).
    for (const f of files.filter((x) => x.path.endsWith(".js") && !x.path.endsWith("index.js"))) {
      new Function(f.data.toString().replace(/^export default .*$/m, ""))();
    }
    const original = collectSite(dir)
      .find((f) => f.path === "index.html")!
      .data.toString();
    const source = readFileSync(path.join(dir, "index.html"), "utf8");
    const tagged = source.replace(
      /<html-include src="components\/([\w-]+)\.html"([^>]*)><\/html-include>/g,
      (_m, name: string, rest: string) => `<${webComponentTag(`components/${name}.html`)}${rest}></${webComponentTag(`components/${name}.html`)}>`,
    );
    expect(tagged).not.toContain("html-include src");

    const body = (html: string) => html.match(/<body>([\s\S]*)<\/body>/)![1]!;
    const shape = (root: Element) => ({
      text: root.textContent!.replace(/\s+/g, " ").trim(),
      classes: [...root.querySelectorAll("[class]")].map((e) => e.className),
      tags: [...root.querySelectorAll("*")].map((e) => e.tagName.toLowerCase()).filter((t) => !t.startsWith("site-")),
    });
    document.body.innerHTML = body(original);
    const want = shape(document.body);
    document.body.innerHTML = body(tagged);
    const got = shape(document.body);
    expect(got).toEqual(want);
    expect(document.head.querySelector('style[data-site-component="site-header"]')).not.toBeNull();

    const card = document.querySelector("site-feature-card")!;
    card.setAttribute("data-title", "<New>");
    expect(card.querySelector("h3")!.textContent).toBe("<New>");
  });
});

describe("export targets", () => {
  it("adds components/ only with webComponents, and serves the web-components target", () => {
    const plain = exportSiteZip(dir).files.map((f) => f.path);
    expect(plain.some((p) => p.startsWith("components/"))).toBe(false);
    const withWc = exportSiteZip(dir, { webComponents: true }).files.map((f) => f.path);
    expect(withWc).toEqual(expect.arrayContaining(["components/index.js", "components/README.md", "components/site-header.js"]));
    const res = staticExportResponse(dir, { target: "web-components" });
    expect(res.status).toBe(200);
    expect(readZip(res.body as Buffer).map((e) => e.path)).toEqual(withWc);
  });
});
