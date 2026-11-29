/** Shopify sections (#566 part 3): files, schema, settings in the markup, no page text left without a setting. */
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { staticExportResponse } from "./export.js";
import { liquidEscape, settingId, shopifySections, toLiquid, topSections, type ShopifySchema } from "./shopify.js";
import { readZip } from "./zip.js";

const TEMPLATE = new URL("../../../../templates/html-css", import.meta.url).pathname;

let tmp: string;
let dir: string;
beforeAll(() => {
  tmp = mkdtempSync(path.join(tmpdir(), "inspa-shopify-"));
  dir = path.join(tmp, "site");
  cpSync(TEMPLATE, dir, { recursive: true });
});
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

/** The `{% schema %}` JSON of a section file. */
const schemaOf = (liquid: string): ShopifySchema => JSON.parse(liquid.match(/\{% schema %\}([\s\S]*?)\{% endschema %\}/)![1]!);
/** The markup of a section: the Liquid before its stylesheet, comment and render tag dropped. */
const markupOf = (liquid: string) => liquid.split("{% stylesheet %}")[0]!.split("\n").slice(2).join("\n");
/** The text left in markup once tags and setting outputs are gone. */
const bareText = (markup: string) =>
  markup
    .replace(/\{\{ section\.settings\.[a-z0-9_]+ \| escape \}\}/g, "")
    .replace(/<[^>]*>/g, "")
    .trim();

describe("the HTML/CSS template as Shopify sections", () => {
  it("makes a section per partial and per top-level page section, with tokens and the snippet", () => {
    const { files } = shopifySections(dir);
    const paths = files.map((f) => f.path);
    expect(paths).toEqual(
      expect.arrayContaining([
        "sections/site-header.liquid",
        "sections/site-footer.liquid",
        "sections/feature-card.liquid",
        "sections/button.liquid",
        "sections/index-grid.liquid",
        "sections/pricing-grid.liquid",
        "snippets/inspa-tokens.liquid",
        "assets/inspa-tokens.css",
        "README.md",
      ]),
    );
    const tokens = files.find((f) => f.path === "assets/inspa-tokens.css")!.data.toString();
    expect(tokens).toContain("--color-accent: #0f6e66;");
    expect(files.find((f) => f.path === "snippets/inspa-tokens.liquid")!.data.toString()).toContain("'inspa-tokens.css' | asset_url | stylesheet_tag");
  });

  it("gives every section a schema that parses, with a preset and unique, Shopify-legal setting ids", () => {
    const { sections } = shopifySections(dir);
    expect(sections.length).toBeGreaterThanOrEqual(6);
    for (const s of sections) {
      const schema = schemaOf(s.liquid);
      expect(schema.name.length).toBeGreaterThan(0);
      expect(schema.name.length).toBeLessThanOrEqual(25);
      expect(schema.presets).toHaveLength(1);
      expect(schema.presets[0]!.name).toBeTruthy();
      const ids = schema.settings.map((x) => x.id);
      expect(new Set(ids).size).toBe(ids.length);
      for (const id of ids) expect(id).toMatch(/^[a-z][a-z0-9_]*$/);
    }
  });

  it("puts every text setting in the markup and leaves no page text without a setting", () => {
    for (const s of shopifySections(dir).sections) {
      const markup = markupOf(s.liquid);
      for (const setting of s.schema.settings) expect(markup).toContain(`{{ section.settings.${setting.id} | escape }}`);
      expect(bareText(markup), s.name).toBe("");
    }
  });

  it("turns the pricing cards and the hero's partials into settings with the page's text as defaults", () => {
    const { sections } = shopifySections(dir);
    const pricing = sections.find((s) => s.name === "pricing-grid")!;
    expect(pricing.schema.settings.map((x) => x.default)).toEqual([
      "Free",
      "For one person trying it out.",
      "Team",
      "For a team that designs and ships together.",
    ]);
    expect(pricing.liquid).toContain(".feature-card {");
    expect(pricing.liquid).toContain(".grid {");
    const header = sections.find((s) => s.name === "site-header")!;
    expect(header.schema.settings.find((x) => x.id === "brand")!.default).toBe("__PROJECT_NAME__");
    expect(header.schema.settings.map((x) => x.default)).toEqual(expect.arrayContaining(["Home", "Pricing"]));
    expect(header.liquid).toContain(".site-header nav a {");
    expect(header.liquid).not.toContain("body {");
    const button = sections.find((s) => s.name === "button")!;
    expect(button.liquid).toContain('href="{{ section.settings.href | escape }}"');
    expect(button.schema.settings.find((x) => x.id === "label")!.default).toBe("Get started");
  });

  it("lists the element-only rules it leaves for the theme in the README", () => {
    const { files, left } = shopifySections(dir);
    expect(left.map((r) => r.selector)).toEqual(expect.arrayContaining(["body", "h1"]));
    const readme = files.find((f) => f.path === "README.md")!.data.toString();
    expect(readme).toContain("`styles/base.css`: `body`");
    expect(readme).toContain("`sections/pricing-grid.liquid`");
  });

  it("is the shopify target of POST /api/static/export, a zip with sections, snippets and assets", () => {
    const res = staticExportResponse(dir, { target: "shopify" });
    expect(res.status).toBe(200);
    expect(res.headers["Content-Disposition"]).toBe('attachment; filename="site-shopify.zip"');
    const names = readZip(res.body as Buffer).map((e) => e.path);
    expect(names.some((n) => /^sections\/.+\.liquid$/.test(n))).toBe(true);
    expect(names).toContain("assets/inspa-tokens.css");
    expect(names).toContain("snippets/inspa-tokens.liquid");
    expect(names.some((n) => n.startsWith("styles/") || n.endsWith(".html"))).toBe(false);
  });
});

describe("toLiquid", () => {
  it("Liquid-escapes user text, so a {{ or {% in it never runs", () => {
    const { liquid, settings } = toLiquid('<p title="{% if x %}">Price {{ 5 }} and {%raw%}</p>', null, () => null);
    expect(liquid).toContain('title="{% raw %}{%{% endraw %} if x %}"');
    expect(settings).toHaveLength(1);
    expect(settings[0]!.default).toBe("Price {{ 5 }} and {%raw%}");
    expect(liquidEscape("a {{ b }}")).toBe("a {% raw %}{{{% endraw %} b }}");
  });

  it("decodes entities in defaults and numbers repeated kinds", () => {
    const { settings } = toLiquid("<h2>Tea &amp; cake</h2><h2>More</h2><p>x</p>", {}, () => null);
    expect(settings.map((s) => [s.id, s.default])).toEqual([
      ["heading_1", "Tea & cake"],
      ["heading_2", "More"],
      ["text_1", "x"],
    ]);
  });

  it("keeps placeholder ids unique when a plain text node took the name first", () => {
    const { settings } = toLiquid("<p>Hi</p><p>{{text_1}}</p>", {}, () => null);
    const ids = settings.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(settings[1]).toEqual({ type: "text", id: "text_1_1", label: "Text 1" }); // no page fills it: no default
  });

  it("makes setting ids Shopify-legal", () => {
    expect(settingId("data-Title")).toBe("data_title");
    expect(settingId("2col")).toBe("s_2col");
    expect(settingId("ctaLabel")).toBe("cta_label");
  });
});

describe("page sections and images", () => {
  it("finds only top-level sections", () => {
    const found = topSections('<main><section class="a"><section class="b">x</section></section><section>y</section></main>');
    expect(found.map((s) => s.attrs.get("class") ?? "")).toEqual(["a", ""]);
  });

  it("copies images to a flat assets/ and points at them with asset_url", () => {
    const d = path.join(tmp, "img");
    mkdirSync(path.join(d, "img"), { recursive: true });
    mkdirSync(path.join(d, "assets"), { recursive: true });
    writeFileSync(path.join(d, "img", "hero.png"), "png-a");
    writeFileSync(path.join(d, "assets", "hero.png"), "png-b");
    writeFileSync(
      path.join(d, "index.html"),
      '<!doctype html><html><body><section class="hero"><img src="img/hero.png" alt=""><img src="assets/hero.png" alt=""><h1>Hi</h1></section></body></html>',
    );
    const { files, sections } = shopifySections(d);
    const hero = sections.find((s) => s.name === "index-hero")!;
    expect(hero.liquid).toContain(`src="{{ 'hero.png' | asset_url }}"`);
    expect(hero.liquid).toContain(`src="{{ 'assets-hero.png' | asset_url }}"`);
    expect(files.find((f) => f.path === "assets/hero.png")!.data.toString()).toBe("png-a");
    expect(files.find((f) => f.path === "assets/assets-hero.png")!.data.toString()).toBe("png-b");
  });
});
