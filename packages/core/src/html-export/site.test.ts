/** What an HTML/CSS project ships (#301), on the real template (templates/html-css). */
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  collectSite,
  dropScripts,
  inlineIncludes,
  isIncludeRuntime,
  isPage,
  parseAttributes,
  relativizeCss,
  relativizeHtml,
  relativizeRef,
  resolveRef,
} from "./site.js";

const TEMPLATE = fileURLToPath(new URL("../../../../templates/html-css", import.meta.url));

/** A project made from the template as the launcher makes it (name put in), plus everything that must not ship. */
function templateProject(into: string, name = "Juniper Tea"): string {
  const dir = path.join(into, "juniper");
  cpSync(TEMPLATE, dir, { recursive: true });
  const fill = (d: string) => {
    for (const entry of readdirSync(d)) {
      const abs = path.join(d, entry);
      if (statSync(abs).isDirectory()) fill(abs);
      else writeFileSync(abs, readFileSync(abs, "utf8").split("__PROJECT_NAME__").join(name));
    }
  };
  fill(dir);
  const put = (rel: string, text: string) => {
    mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    writeFileSync(path.join(dir, rel), text);
  };
  put(".inspa/workspace.json", "{}");
  put(".git/HEAD", "ref: refs/heads/main\n");
  put(".env", "TOKEN=x");
  put("inspa/canvas.json", "{}");
  put("inspa/drafts/hero/index.html", "<!doctype html><html></html>");
  put("handoffs/2026-11-29-x/HANDOFF.md", "# x");
  put("inspa-handoff.json", "{}");
  put("node_modules/x/index.js", "");
  put("styles/.DS_Store", "x");
  put("package.json", "{}");
  return dir;
}

let tmp: string;
beforeEach(() => {
  tmp = mkdtempSync(path.join(tmpdir(), "inspa-site-"));
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

const text = (files: { path: string; data: Buffer }[], p: string) => files.find((f) => f.path === p)!.data.toString("utf8");

describe("collectSite on the HTML/CSS template", () => {
  it("ships the pages and styles, and nothing else", () => {
    const files = collectSite(templateProject(tmp));
    expect(files.map((f) => f.path)).toEqual(["index.html", "pricing.html", "styles/base.css", "styles/components.css", "styles/tokens.css"]);
  });

  it("inlines every partial, filled in as include.js fills it, and drops the include runtime", () => {
    const warnings: string[] = [];
    const files = collectSite(templateProject(tmp), { warnings });
    expect(warnings).toEqual([]);
    const index = text(files, "index.html");
    expect(index).not.toMatch(/html-include|include\.js|\{\{/);
    expect(index).toContain('<a class="brand" href="index.html">Juniper Tea</a>');
    expect(index).toContain('<a class="button" href="pricing.html">Get started</a>');
    expect(index).toContain("Colours, spaces and type live in styles/tokens.css.");
    expect(index.match(/class="feature-card"|<!-- @component FeatureCard/g)?.length).toBeGreaterThanOrEqual(3);
    expect(index).toContain('<link rel="stylesheet" href="styles/tokens.css" />');
    const pricing = text(files, "pricing.html");
    expect(pricing).toContain("For a team that designs and ships together.");
    expect(pricing).not.toContain("<html-include");
  });

  it("is the same for the same tree", () => {
    const dir = templateProject(tmp);
    expect(collectSite(dir)).toEqual(collectSite(dir));
  });

  it("makes root-absolute links relative to the file that holds them", () => {
    const dir = templateProject(tmp);
    mkdirSync(path.join(dir, "blog"));
    mkdirSync(path.join(dir, "assets"));
    writeFileSync(path.join(dir, "assets", "logo.svg"), "<svg/>");
    writeFileSync(path.join(dir, "components", "logo.html"), '<img src="/assets/logo.svg" alt="">');
    writeFileSync(
      path.join(dir, "blog", "post.html"),
      `<!doctype html><html><head><link rel="stylesheet" href="/styles/base.css?v=2"><script type="module" src="/scripts/include.js"></script></head>
<body style="background: url('/assets/logo.svg')"><a href="/">Home</a> <a href="/blog/">Blog</a> <a href="https://example.com/x">out</a> <a href="//cdn.example.com/y">cdn</a>
<html-include src="/components/logo.html"></html-include><img srcset="/assets/logo.svg 1x, /assets/logo.svg 2x"></body></html>`,
    );
    writeFileSync(path.join(dir, "styles", "base.css"), `@import "/styles/tokens.css";\nbody { background: url(/assets/logo.svg) }\n.a { background: url("data:image/png;base64,AA") }`);
    const files = collectSite(dir);
    expect(files.map((f) => f.path)).toContain("assets/logo.svg");
    expect(files.map((f) => f.path)).toContain("blog/post.html");
    const post = text(files, "blog/post.html");
    expect(post).toContain('href="../styles/base.css?v=2"');
    expect(post).not.toContain("include.js");
    expect(post).toContain("url('../assets/logo.svg')");
    expect(post).toContain('<a href="../index.html">Home</a>');
    expect(post).toContain('<a href="index.html">Blog</a>');
    expect(post).toContain('href="https://example.com/x"');
    expect(post).toContain('href="//cdn.example.com/y"');
    expect(post).toContain('<img src="../assets/logo.svg" alt="">');
    expect(post).toContain('srcset="../assets/logo.svg 1x, ../assets/logo.svg 2x"');
    const css = text(files, "styles/base.css");
    expect(css).toContain('@import "tokens.css";');
    expect(css).toContain("url(../assets/logo.svg)");
    expect(css).toContain('url("data:image/png;base64,AA")');
  });

  it("leaves out dotted files, partials, inspa folders, project metadata and links out of the project", () => {
    const dir = templateProject(tmp);
    writeFileSync(path.join(dir, "notes.txt"), "x");
    symlinkSync(tmpdir(), path.join(dir, "assets-out"));
    mkdirSync(path.join(dir, "assets"));
    symlinkSync(path.join(tmp), path.join(dir, "assets", "up"));
    const paths = collectSite(dir).map((f) => f.path);
    expect(paths).toContain("notes.txt"); // a file outside the template's folders still ships
    for (const p of paths) {
      expect(p).not.toMatch(/(^|\/)\./);
      expect(p).not.toMatch(/^(inspa|handoffs|components|node_modules)\//);
      expect(p).not.toMatch(/^(inspa-handoff\.json|README\.md|package\.json)$/);
      expect(p).not.toMatch(/^assets\/up|^assets-out/);
    }
  });

  it("ships every file a page needs wherever it sits: a root styles.css, a sections/ partial, an img/ asset (C07)", () => {
    const dir = path.join(tmp, "c07");
    const put = (rel: string, data: string | Buffer) => {
      mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
      writeFileSync(path.join(dir, rel), data);
    };
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 1, 2, 3]);
    put(
      "index.html",
      '<!doctype html><html><head><link rel="stylesheet" href="styles.css"><script src="js/app.js"></script></head>' +
        '<body><html-include src="sections/site-header.html" data-title="Juniper"></html-include><img src="img/hero.png" alt=""></body></html>',
    );
    put("styles.css", "body { background: url(img/hero.png) #fafafa; }");
    put("sections/site-header.html", '<header class="site-header"><img src="/img/logo.png" alt="">{{title}}</header>');
    put("img/hero.png", png);
    put("img/logo.png", png);
    put("js/app.js", "document.body.dataset.app = 'ok';");
    put("hero.png", png);
    const warnings: string[] = [];
    const files = collectSite(dir, { warnings });
    expect(files.map((f) => f.path)).toEqual(["hero.png", "img/hero.png", "img/logo.png", "index.html", "js/app.js", "styles.css"]);
    expect(warnings).toEqual([]);
    expect(files.find((f) => f.path === "img/hero.png")!.data.equals(png)).toBe(true);
    const index = text(files, "index.html");
    expect(index).toContain('<header class="site-header"><img src="img/logo.png" alt="">Juniper</header>');
    expect(index).not.toContain("html-include");
    // Every reference the page and its stylesheet make resolves to a shipped file.
    const shipped = new Set(files.map((f) => f.path));
    for (const ref of [...index.matchAll(/(?:href|src)="([^"]+)"/g)].map((m) => m[1]!)) expect(shipped).toContain(resolveRef("index.html", ref));
    expect(shipped).toContain(resolveRef("styles.css", "img/hero.png"));
  });

  it("warns about every reference to a file it leaves out on purpose", () => {
    const dir = templateProject(tmp);
    writeFileSync(
      path.join(dir, "about.html"),
      '<!doctype html><html><body><a href="README.md">readme</a> <a href="components/button.html">btn</a>' +
        '<img src="inspa/shot.png"><script src="scripts/include.js"></script><a href="nope.html">gone</a></body></html>',
    );
    writeFileSync(path.join(dir, "inspa", "shot.png"), "x");
    writeFileSync(path.join(dir, "styles", "extra.css"), "a { background: url(../.secret/bg.png) }");
    mkdirSync(path.join(dir, ".secret"));
    writeFileSync(path.join(dir, ".secret", "bg.png"), "x");
    const warnings: string[] = [];
    collectSite(dir, { warnings });
    expect(warnings).toEqual([
      "about.html: README.md is left out of the export (project metadata)",
      "about.html: components/button.html is left out of the export (a partial)",
      "about.html: inspa/shot.png is left out of the export (inspa's own files)",
      "styles/extra.css: ../.secret/bg.png is left out of the export (a dotted name)",
    ]);
  });

  it("ships user scripts but not the include runtime", () => {
    const dir = templateProject(tmp);
    writeFileSync(path.join(dir, "scripts", "menu.js"), "document.body.dataset.menu = 'ok';");
    const paths = collectSite(dir).map((f) => f.path);
    expect(paths).toContain("scripts/menu.js");
    expect(paths).not.toContain("scripts/include.js");
  });

  it("writes the browser's text for a missing partial and reports it", () => {
    const dir = templateProject(tmp);
    writeFileSync(path.join(dir, "about.html"), '<!doctype html><html><body><html-include src="components/nope.html"></html-include></body></html>');
    const warnings: string[] = [];
    const about = text(collectSite(dir, { warnings }), "about.html");
    expect(about).toContain("Missing partial: components/nope.html");
    expect(warnings).toEqual(["about.html: missing partial components/nope.html"]);
  });
});

describe("inlineIncludes", () => {
  const partials: Record<string, string> = {
    "components/card.html": '<div class="card"><h3>{{title}}</h3>{{ body }}<html-include src="components/tag.html" data-label="{{title}}"></html-include></div>',
    "components/tag.html": "<b>{{label}}</b>{{missing}}",
    "components/loop.html": '<html-include src="components/loop.html"></html-include>',
  };
  const read = (p: string) => partials[p] ?? null;

  it("fills placeholders, escapes values, and resolves nested partials against the page", () => {
    const out = inlineIncludes('<html-include src="components/card.html" data-title="Fish &amp; &quot;chips&quot; <1>" data-body="ok"></html-include>', "index.html", read);
    expect(out).toBe('<div class="card"><h3>Fish &amp; &quot;chips&quot; &lt;1&gt;</h3>ok<b>Fish &amp; &quot;chips&quot; &lt;1&gt;</b></div>');
  });

  it("resolves a page's src from the page's folder", () => {
    const seen: string[] = [];
    inlineIncludes('<html-include src="../components/tag.html"></html-include>', "blog/post.html", (p) => (seen.push(p), "x"));
    expect(seen).toEqual(["components/tag.html"]);
  });

  it("leaves an include with no src, and stops an include loop", () => {
    expect(inlineIncludes("<html-include>kept</html-include>", "index.html", read)).toBe("<html-include>kept</html-include>");
    const warnings: string[] = [];
    expect(inlineIncludes('<html-include src="components/loop.html"></html-include>', "index.html", read, warnings)).toBe("Missing partial: components/loop.html");
    expect(warnings[0]).toMatch(/include loop/);
  });

  it("never reads outside the project", () => {
    const seen: string[] = [];
    const out = inlineIncludes('<html-include src="../../etc/passwd"></html-include>', "index.html", (p) => (seen.push(p), "x"));
    expect(seen).toEqual([]);
    expect(out).toBe("Missing partial: ../../etc/passwd");
  });
});

describe("helpers", () => {
  it("tells pages from partials and finds the include runtime", () => {
    expect(isPage("<!doctype html>\n<html lang=en>")).toBe(true);
    expect(isPage('<a class="button">x</a>')).toBe(false);
    expect(isIncludeRuntime(readFileSync(path.join(TEMPLATE, "scripts", "include.js"), "utf8"))).toBe(true);
    expect(isIncludeRuntime("console.log('html-include')")).toBe(false);
  });

  it("parses attributes as the HTML parser does", () => {
    const a = parseAttributes(` src="a.html" DATA-Title='x &amp; y' data-n=3 hidden data-e="&#65;&#x42;"`);
    expect(Object.fromEntries(a)).toEqual({ src: "a.html", "data-title": "x & y", "data-n": "3", hidden: "", "data-e": "AB" });
  });

  it("resolves and relativizes references", () => {
    expect(resolveRef("blog/post.html", "../a.html?x#y")).toBe("a.html");
    expect(resolveRef("index.html", "/styles/a.css")).toBe("styles/a.css");
    expect(resolveRef("index.html", "https://x.y/a")).toBeNull();
    expect(resolveRef("index.html", "../a")).toBeNull();
    expect(relativizeRef("index.html", "/styles/a.css")).toBe("styles/a.css");
    expect(relativizeRef("a/b/c.html", "/styles/a.css#x")).toBe("../../styles/a.css#x");
    expect(relativizeRef("styles/a.css", "/styles/a.css")).toBe("a.css");
    expect(relativizeRef("index.html", "/")).toBe("index.html");
    expect(relativizeRef("index.html", "styles/a.css")).toBe("styles/a.css");
    expect(relativizeRef("index.html", "//cdn/x")).toBe("//cdn/x");
    expect(relativizeCss("a{b:url( '/assets/x.png' )}", "styles/a.css")).toBe("a{b:url('../assets/x.png')}");
    expect(relativizeHtml(`<a href='/x.html' data-href="/y">`, "index.html")).toBe(`<a href='x.html' data-href="/y">`);
  });

  it("drops only the scripts it is told to", () => {
    const html = '<head>\n    <script type="module" src="scripts/include.js"></script>\n    <script src="scripts/menu.js"></script>\n</head>';
    expect(dropScripts(html, "index.html", new Set(["scripts/include.js"]))).toBe('<head>\n    <script src="scripts/menu.js"></script>\n</head>');
  });
});
