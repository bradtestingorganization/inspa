/** HTML/CSS projects: the template scaffold, detection, and the built-in static server (stamps, live reload, safety). */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSharedSectionsRoutes, staticPageRoutes } from "../routes/app-routes.js";
import { createStaticProject, isStaticProject, staticTemplateFiles } from "./project.js";
import { EVENTS_PATH, resolveStaticPath, startStaticServer, type StaticServer } from "./server.js";

let dir = "";
let server: StaticServer | null = null;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "inspa-static-"));
});
afterEach(async () => {
  await server?.close();
  server = null;
  rmSync(dir, { recursive: true, force: true });
});

describe("the HTML/CSS template", () => {
  it("has pages, tokens, base styles, partials and the include script, with the name put in", () => {
    const files = staticTemplateFiles("Acme <Site>");
    for (const f of [
      "index.html",
      "pricing.html",
      "styles/tokens.css",
      "styles/base.css",
      "styles/components.css",
      "scripts/include.js",
      "components/site-header.html",
      "components/button.html",
      "README.md",
    ]) {
      expect(files[f], f).toBeTruthy();
    }
    expect(files["index.html"]).toContain("<title>Acme Site</title>");
    expect(Object.values(files).join("")).not.toContain("__PROJECT_NAME__");
    expect(files["styles/tokens.css"]).toMatch(/--color-accent:\s*#/);
    expect(files["components/button.html"]).toMatch(/@component Button/);
  });

  it("scaffolds a committed project Inspa recognises as HTML/CSS", () => {
    const made = createStaticProject(dir, "Landing page");
    expect(made.path).toBe(path.join(dir, "landing-page"));
    expect(existsSync(path.join(made.path, ".git"))).toBe(true);
    expect(isStaticProject(made.path)).toBe(true);
    // Each page is a screen on the canvas.
    expect(staticPageRoutes(made.path).routes.map((r) => [r.path, r.label])).toEqual([
      ["/", "Landing page"],
      ["/pricing.html", "Pricing · Landing page"],
    ]);
  });

  it("serves its shared sections at /api/sections, and none for a project with its own dev server (#1413)", async () => {
    const made = createStaticProject(path.join(dir, "site"), "Acme");
    const get = (root: string) =>
      new Promise<{ status: number; body: { sections: { name: string; label: string; pages: string[] }[] } }>((resolve) => {
        const res = {
          statusCode: 200,
          headers: {} as Record<string, unknown>,
          setHeader(k: string, v: unknown) {
            this.headers[k] = v;
          },
          writeHead(status: number) {
            this.statusCode = status;
            return this;
          },
          end(text?: string) {
            resolve({ status: this.statusCode, body: JSON.parse(String(text)) });
          },
        };
        const handled = createSharedSectionsRoutes({ projectRoot: root } as never)({ method: "GET" } as never, res as never, "/api/sections");
        expect(handled).toBe(true);
      });
    const { body } = await get(made.path);
    // C07's order: the sections on most pages first, a once-per-page section before a repeated part.
    expect(body.sections.map((s) => [s.name, s.label])).toEqual([
      ["site-header", "2 pages"],
      ["site-footer", "2 pages"],
      ["feature-card", "5 uses"],
      ["button", "1 page"],
    ]);
    writeFileSync(path.join(made.path, "package.json"), JSON.stringify({ scripts: { dev: "vite" } }));
    expect((await get(made.path)).body.sections).toEqual([]);
  });

  it("is not HTML/CSS when the folder has a dev server of its own", () => {
    writeFileSync(path.join(dir, "index.html"), "<html></html>");
    expect(isStaticProject(dir)).toBe(true);
    writeFileSync(path.join(dir, "package.json"), JSON.stringify({ scripts: { dev: "vite" } }));
    expect(isStaticProject(dir)).toBe(false);
    writeFileSync(path.join(dir, "package.json"), JSON.stringify({ scripts: { start: "webpack serve" } }));
    expect(isStaticProject(dir)).toBe(false);
    writeFileSync(path.join(dir, "package.json"), JSON.stringify({ scripts: { start: "gulp watch" } }));
    expect(isStaticProject(dir)).toBe(true);
    rmSync(path.join(dir, "package.json"));
    writeFileSync(path.join(dir, "vite.config.ts"), "export default {}");
    expect(isStaticProject(dir)).toBe(false);
  });
});

describe("the static server", () => {
  beforeEach(() => {
    mkdirSync(path.join(dir, "components"));
    mkdirSync(path.join(dir, ".git"));
    writeFileSync(
      path.join(dir, "index.html"),
      `<!doctype html>\n<html>\n<head><link rel="stylesheet" href="styles.css"></head>\n<body>\n  <h1 class="t">Hello</h1>\n</body>\n</html>\n`,
    );
    writeFileSync(path.join(dir, "components", "card.html"), `<!-- @component Card -->\n<article>{{title}}</article>\n`);
    writeFileSync(path.join(dir, "styles.css"), "h1 { color: var(--color-text); }\n");
    writeFileSync(path.join(dir, ".git", "config"), "secret");
  });

  it("stamps pages and partials with their own file, line and column, and adds live reload to pages only", async () => {
    server = await startStaticServer({ root: dir });
    const page = await (await fetch(server.url)).text();
    expect(page).toContain(`<h1 data-inspa-src="index.html:5:3" data-inspa-component="Index" class="t">`);
    expect(page).toContain(EVENTS_PATH);
    const partialRes = await fetch(`${server.url}components/card.html`);
    expect(partialRes.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    const partial = await partialRes.text();
    expect(partial).toContain(`<article data-inspa-src="components/card.html:2:1" data-inspa-component="Card">`);
    expect(partial).not.toContain(EVENTS_PATH);
    const css = await fetch(`${server.url}styles.css`);
    expect(css.headers.get("content-type")).toContain("text/css");
    expect(css.headers.get("cache-control")).toBe("no-store");
  });

  it("serves nothing outside the folder and no dotted path", async () => {
    server = await startStaticServer({ root: dir });
    expect((await fetch(`${server.url}.git/config`)).status).toBe(404);
    expect((await fetch(`${server.url}%2e%2e/%2e%2e/etc/passwd`)).status).toBe(404);
    expect((await fetch(`${server.url}missing.html`)).status).toBe(404);
    expect((await fetch(server.url, { method: "POST" })).status).toBe(405);
    expect(resolveStaticPath(path.resolve(dir), "/../x")).toBeNull();
  });

  it("serves a page with an explore copy's HTML take in place of its section, and no other dotted file (DX-14)", async () => {
    writeFileSync(
      path.join(dir, "about.html"),
      `<!doctype html>\n<html>\n<body>\n<html-include src="components/card.html" data-title="Tea"></html-include>\n</body>\n</html>\n`,
    );
    const copy = ".inspa/explore/s1--card-b--0123456789ab";
    mkdirSync(path.join(dir, copy), { recursive: true });
    writeFileSync(path.join(dir, copy, "B.html"), `<article class="bold">{{title}}</article>\n`);
    server = await startStaticServer({ root: dir });
    const q = (take: string, of = "components/card.html") => `?${new URLSearchParams({ "inspa-take": take, "inspa-take-of": of })}`;
    const res = await fetch(`${server.url}about.html${q(`${copy}/B.html`)}`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/html");
    const html = await res.text();
    expect(html).toContain(`<div data-inspa-take="card" style="display: contents"><article class="bold">Tea</article></div>`);
    expect(html).toContain(EVENTS_PATH);
    // A page that doesn't show the section, a take outside an explore copy, a dotted target: not found.
    expect((await fetch(`${server.url}index.html${q(`${copy}/B.html`)}`)).status).toBe(404);
    expect((await fetch(`${server.url}about.html${q(".git/config")}`)).status).toBe(404);
    expect((await fetch(`${server.url}about.html${q(`${copy}/B.html`, ".git/config")}`)).status).toBe(404);
    expect((await fetch(`${server.url}${copy}/B.html`)).status).toBe(404);
  });

  it("can serve without live reload (for screenshots)", async () => {
    server = await startStaticServer({ root: dir, liveReload: false });
    expect(await (await fetch(server.url)).text()).not.toContain(EVENTS_PATH);
  });

  it("tells the page to swap stylesheets when a .css file changes, and to reload for anything else", async () => {
    server = await startStaticServer({ root: dir });
    const res = await fetch(`${server.url}${EVENTS_PATH.slice(1)}`);
    const reader = res.body!.getReader();
    // Wait for the event about `file`: macOS FSEvents can replay the setup writes first.
    const next = async (file: string): Promise<string> => {
      for (;;) {
        let text = "";
        while (!text.includes("data:")) text += new TextDecoder().decode((await reader.read()).value);
        if (text.includes(`"file":"${file}"`)) return text;
      }
    };
    await new Promise((r) => setTimeout(r, 300));
    const writeCss = () => writeFileSync(path.join(dir, "styles.css"), "h1 { color: red; }\n");
    writeCss();
    // A replayed setup write of index.html can share the stylesheet's 60 ms batch, and a batch with any
    // non-CSS change is a reload: write the stylesheet again until it arrives on its own.
    let css = await next("styles.css");
    for (let i = 0; i < 5 && css.includes(`"type":"reload"`); i++) {
      await new Promise((r) => setTimeout(r, 200));
      writeCss();
      css = await next("styles.css");
    }
    expect(css).toContain(`"type":"css"`);
    await new Promise((r) => setTimeout(r, 100));
    writeFileSync(path.join(dir, "index.html"), readFileSync(path.join(dir, "index.html"), "utf8") + "\n");
    expect(await next("index.html")).toContain(`"type":"reload"`);
    // Saved by replacing the file, as Inspa's own edits are: every save is heard, not only the first.
    for (let i = 0; i < 3; i++) {
      await new Promise((r) => setTimeout(r, 200));
      writeFileSync(path.join(dir, "index.new"), `<h1>${i}</h1>\n`);
      renameSync(path.join(dir, "index.new"), path.join(dir, "index.html"));
      expect(await next("index.html")).toContain(`"type":"reload"`);
    }
    await reader.cancel();
  });
});
