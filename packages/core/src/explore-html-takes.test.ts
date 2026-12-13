// DX-14 (#1601, C07, PF-Explore): Make this ×3 on an HTML/CSS page or shared section. The takes are HTML on the
// project's :root tokens; Make it real writes the picked take over the page or the section's partial in one step, so
// one Undo takes it back; the off-token count works as for TSX takes; losers fold into the pick (DX-8) as they do.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { checkExploreDraft, createExploreDraft, listExploreDrafts, makeExploreDraftReal, parentSeedReference, pickExploreDraft } from "./explore-drafts.js";
import { htmlTakeCss, htmlTakeOffToken, htmlTakePage, htmlTakePageUrl, htmlTakePreview, htmlTakeTarget } from "./prototypes.js";
import { createSession, undo, type Session } from "./session/session.js";

const sh = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

let root: string;
let s: Session;

const write = (f: string, text: string) => {
  mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
  writeFileSync(path.join(root, f), text);
};
const read = (f: string) => readFileSync(path.join(root, f), "utf8");
const sha = (f: string) =>
  createHash("sha256")
    .update(readFileSync(path.join(root, f)))
    .digest("hex");

const page = (title: string) =>
  `<!doctype html>\n<html lang="en">\n  <head>\n    <link rel="stylesheet" href="styles/tokens.css" />\n  </head>\n  <body>\n    <html-include src="components/site-header.html"></html-include>\n    <main><h1>${title}</h1></main>\n    <html-include src="components/site-footer.html"></html-include>\n  </body>\n</html>\n`;
const HEADER = `<header class="site-header"><b>Juniper Tea</b><nav><a href="shop.html">Shop</a></nav></header>\n`;
const TAKE = (n: string, style: string) => `<header class="site-header" style="${style}"><b>Juniper Tea</b><span>${n}</span></header>\n`;

beforeEach(async () => {
  root = mkdtempSync(path.join(tmpdir(), "inspa-explore-html-"));
  execFileSync("git", ["init", "--quiet", "-b", "main", root]);
  sh(root, "config", "user.email", "designer@example.com");
  sh(root, "config", "user.name", "Dee Signer");
  sh(root, "config", "commit.gpgsign", "false");
  write(".gitignore", ".inspa/\n");
  write("styles/tokens.css", ":root {\n  --paper: #f6f3ea;\n  --leaf: #2e4a2a;\n  --space-4: 16px;\n}\n");
  write("index.html", page("First flush"));
  write("shop.html", page("Six teas"));
  write("story.html", page("Grown at 1,800 m"));
  write("components/site-header.html", HEADER);
  write("components/site-footer.html", "<footer>Juniper Tea</footer>\n");
  sh(root, "add", ".");
  sh(root, "commit", "--quiet", "-m", "init");
  s = await createSession(root, { name: "Header takes" });
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

/** What ×3 on <site-header> keeps: three explore drafts, `<set>-a/-b/-c`, each an HTML take seeded from the partial. */
async function headerSet() {
  const references = [parentSeedReference("/index.html", "components/site-header.html", sha("components/site-header.html"))];
  const parent = { route: "/index.html", file: "components/site-header.html" };
  const styles = ["background: var(--paper); gap: var(--space-4)", "background: var(--leaf); color: var(--paper)", "background: #ff00aa; padding: 13px"];
  for (const [i, letter] of ["A", "B", "C"].entries())
    await createExploreDraft(root, s.id, {
      name: `site-header-${letter.toLowerCase()}`,
      parent,
      intent: { asked: `quieter header (take ${letter})`, references },
      files: { "A.html": TAKE(letter, styles[i]!) },
    });
}

describe("where an HTML take lands (DX-14)", () => {
  it("a page is its own target; a shared section's partial lists every page that includes it", () => {
    expect(htmlTakeTarget(root, "index.html")).toEqual({ kind: "page", file: "index.html", name: "index.html", pages: ["index.html"] });
    expect(htmlTakeTarget(root, "components/site-header.html")).toEqual({
      kind: "section",
      file: "components/site-header.html",
      name: "site-header",
      pages: ["index.html", "shop.html", "story.html"],
    });
  });

  it("refuses files that aren't the project's HTML", () => {
    for (const f of ["../index.html", "/index.html", "styles/tokens.css", "missing.html", ".git/x.html", "components/../index.html"])
      expect(htmlTakeTarget(root, f)).toBeUndefined();
  });
});

describe("previewing an HTML take where it shows (DX-14)", () => {
  it("a section take shows on every page that includes it, inline where the include was; other sections stay", () => {
    const target = htmlTakeTarget(root, "components/site-header.html")!;
    const take = TAKE("B", "background: var(--leaf)");
    for (const p of target.pages) {
      const html = htmlTakePreview(root, p, target, take)!;
      expect(html).toContain(`<div data-inspa-take="site-header" style="display: contents">${take.trim()}</div>`);
      expect(html).not.toContain('src="components/site-header.html"');
      expect(html).toContain('<html-include src="components/site-footer.html"></html-include>');
    }
    expect(htmlTakePreview(root, "missing.html", target, take)).toBeUndefined();
  });

  it("fills the take's {{placeholders}} from each include's data-* attributes, as include.js does", () => {
    write(
      "index.html",
      page("First flush").replace(
        '<html-include src="components/site-header.html">',
        '<html-include src="components/site-header.html" data-brand="Juniper &amp; Co">',
      ),
    );
    const target = htmlTakeTarget(root, "components/site-header.html")!;
    const html = htmlTakePreview(root, "index.html", target, "<header><b>{{brand}}</b>{{missing}}</header>")!;
    expect(html).toContain('<div data-inspa-take="site-header" style="display: contents"><header><b>Juniper &amp; Co</b></header></div>');
  });

  it("a page take is the page", () => {
    const target = htmlTakeTarget(root, "shop.html")!;
    expect(htmlTakePreview(root, "shop.html", target, "<p>x</p>")).toBe("<p>x</p>");
    expect(htmlTakePreview(root, "index.html", target, "<p>x</p>")).toBeUndefined();
  });
});

describe("an explore frame's HTML take page (DX-14)", () => {
  const COPY = ".inspa/explore/s1--site-header-b--0123456789ab";

  it("is the page the take was asked from, else the first page that shows the target", () => {
    const section = htmlTakeTarget(root, "components/site-header.html")!;
    const url = htmlTakePageUrl(COPY, "B", section, "/shop.html")!;
    expect(url.split("?")[0]).toBe("/shop.html");
    const q = new URL(url, "http://x").searchParams;
    expect(q.get("inspa-take")).toBe(`${COPY}/B.html`);
    expect(q.get("inspa-take-of")).toBe("components/site-header.html");
    expect(htmlTakePageUrl(COPY, "A", section, "/")!.split("?")[0]).toBe("/index.html");
    expect(htmlTakePageUrl(COPY, "A", section, "/nope.html")!.split("?")[0]).toBe(`/${section.pages[0]}`);
    expect(htmlTakePageUrl(COPY, "A", { ...section, pages: [] }, "/")).toBeUndefined();
    expect(htmlTakePageUrl(COPY, "A", htmlTakeTarget(root, "story.html")!, "/")!.split("?")[0]).toBe("/story.html");
  });

  it("serves the page with the take from its copy in place, and nothing outside an explore copy", () => {
    write(`${COPY}/B.html`, TAKE("B", "background: var(--leaf)"));
    const section = htmlTakeTarget(root, "components/site-header.html")!;
    const q = (url: string) => new URL(url, "http://x").searchParams;
    const html = htmlTakePage(root, "story.html", q(htmlTakePageUrl(COPY, "B", section, "/story.html")!))!;
    expect(html).toContain('<div data-inspa-take="site-header" style="display: contents"><header class="site-header" style="background: var(--leaf)">');
    expect(html).toContain("<h1>Grown at 1,800 m</h1>");
    // Only `.inspa/explore/<copy>/<L>.html` is read, and only a project HTML file is a target.
    write("secret.html", "<p>secret</p>");
    for (const [take, of] of [
      ["secret.html", "components/site-header.html"],
      [".inspa/explore/../../secret.html", "components/site-header.html"],
      [".inspa/explore/x/../B.html", "components/site-header.html"],
      [`${COPY}/B.tsx`, "components/site-header.html"],
      [`${COPY}/C.html`, "components/site-header.html"],
      [`${COPY}/B.html`, "../outside.html"],
      [`${COPY}/B.html`, ".git/config"],
    ])
      expect(htmlTakePage(root, "story.html", new URLSearchParams({ "inspa-take": take!, "inspa-take-of": of! }))).toBeUndefined();
  });
});

describe("the HTML take writer's token check (DX-14)", () => {
  it("reads <style> blocks and inline styles as one stylesheet", () => {
    const css = htmlTakeCss(`<style>.a { color: var(--leaf); }</style><div style="padding: 13px">x</div><p style='gap: var(--space-4)'></p>`);
    expect(css).toBe(".a { color: var(--leaf); }\n.inline { padding: 13px; }\n.inline { gap: var(--space-4); }");
  });

  it("counts raw values that aren't the project's :root tokens, and none for an on-token take", () => {
    expect(htmlTakeOffToken(root, TAKE("A", "background: var(--paper); gap: var(--space-4)"))).toEqual([]);
    const off = htmlTakeOffToken(root, TAKE("C", "background: #ff00aa; padding: 13px"));
    expect(off.map((f) => f.value).sort()).toEqual(["#ff00aa", "13px"]);
  });

  it("a ×3 take's pick metric counts its off-token values, as for TSX", async () => {
    await headerSet();
    expect((await checkExploreDraft(root, s.id, "site-header-a"))!.offToken).toBe(0);
    expect((await checkExploreDraft(root, s.id, "site-header-c"))!.offToken).toBe(2);
  });
});

describe("Make it real on an HTML take (DX-14)", () => {
  it("pick B: writes the section's partial only, once for every page; losers stay as rejected explore drafts; one Undo restores it", async () => {
    await headerSet();
    const picked = await pickExploreDraft(root, s.id, {
      name: "site-header",
      winner: "site-header-b",
      losers: ["site-header-a", "site-header-c"],
      why: "calmer",
    });
    expect(picked.rejected.map((r) => r.id).sort()).toEqual(["site-header-a", "site-header-c"]);
    const pages = ["index.html", "shop.html", "story.html"].map(read);

    const made = await makeExploreDraftReal(s, "site-header-b", { to: "route" });
    expect(made.files).toEqual(["components/site-header.html"]);
    expect(made.page).toEqual({ file: "components/site-header.html", route: "/index.html" });
    expect(made.step.summary).toBe("Make it real: <site-header> on 3 pages");
    expect(read("components/site-header.html")).toBe(TAKE("B", "background: var(--leaf); color: var(--paper)"));
    // The pages include the section, so all three show it without changing.
    expect(["index.html", "shop.html", "story.html"].map(read)).toEqual(pages);
    expect(sh(root, "status", "--porcelain")).toBe("M components/site-header.html");
    // The losers fold into the pick (DX-8): still on the explore ref, marked rejected.
    const left = await listExploreDrafts(root, s.id);
    expect(left.map((r) => [r.id, r.rejected?.pick])).toEqual([
      ["site-header-a", "site-header"],
      ["site-header-c", "site-header"],
    ]);

    await undo(s);
    expect(read("components/site-header.html")).toBe(HEADER);
    expect(sh(root, "status", "--porcelain")).toBe("");
  });

  it("a take on a page replaces that page", async () => {
    const references = [parentSeedReference("/shop.html", "shop.html", sha("shop.html"))];
    await createExploreDraft(root, s.id, {
      name: "shop-a",
      parent: { route: "/shop.html", file: "shop.html" },
      intent: { asked: "warmer shop (take A)", references },
      files: { "A.html": page("Six teas, warmer") },
    });
    const made = await makeExploreDraftReal(s, "shop-a", { to: "route" });
    expect(made.files).toEqual(["shop.html"]);
    expect(read("shop.html")).toContain("Six teas, warmer");
  });

  it("refuses when the partial changed since the take started from it, and writes nothing", async () => {
    await headerSet();
    write("components/site-header.html", "<header>edited by hand</header>\n");
    await expect(makeExploreDraftReal(s, "site-header-b", { to: "route" })).rejects.toThrow(/<site-header> has changed/);
    expect(read("components/site-header.html")).toBe("<header>edited by hand</header>\n");
  });

  it("refuses an HTML take with nothing to go onto", async () => {
    await createExploreDraft(root, s.id, { name: "loose", intent: { asked: "a loose page" }, files: { "A.html": page("Loose") } });
    await expect(makeExploreDraftReal(s, "loose", { to: "route" })).rejects.toThrow(/has no page or section to go onto/);
    // Named, it goes onto that page.
    expect((await makeExploreDraftReal(s, "loose", { to: "route", file: "story.html" })).files).toEqual(["story.html"]);
    expect(read("story.html")).toContain("Loose");
  });
});
