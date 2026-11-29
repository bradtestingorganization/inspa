// Playwright project `html-export-web-components` (one project per spec, e2e/projects.mjs): shared sections as web
// components (#566 part 2, P2-5). A project made from templates/html-css is exported with `--web-components`; each
// page is rebuilt with only the generated `<site-*>` tags and `components/index.js` (no partials, no include runtime),
// and every section is screenshotted next to the same section of the exported page: the pixel difference stays under
// 1% (PNGs decoded in a blank page's canvas). Starts no inspa; a tiny static server on a free port serves the unzipped export (module scripts don't run from
// file://) and is closed after.
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, type Page, test } from "@playwright/test";

const ROOT = path.join(import.meta.dirname, "..");
const TEMPLATE = path.join(ROOT, "templates", "html-css");
const EXPORT_CLI = path.join(ROOT, "packages", "core", "dist", "html-export", "export-cli.js");
const hasUnzip = spawnSync("unzip", ["-v"], { stdio: "ignore" }).status === 0;

test.skip(!hasUnzip, "needs the system unzip");

const TYPES: Record<string, string> = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".md": "text/plain" };
const SECTIONS = ".site-header, main, .site-footer, .feature-card, .button";

let tmp = "";
let site = "";
let server: Server | undefined;
let base = "";
const tags = new Map<string, string>();

test.beforeAll(async () => {
  tmp = mkdtempSync(path.join(tmpdir(), "inspa-e2e-wc-"));
  const project = path.join(tmp, "juniper-tea");
  cpSync(TEMPLATE, project, { recursive: true });
  const fill = (d: string) => {
    for (const entry of readdirSync(d)) {
      const abs = path.join(d, entry);
      if (statSync(abs).isDirectory()) fill(abs);
      else writeFileSync(abs, readFileSync(abs, "utf8").split("__PROJECT_NAME__").join("Juniper Tea"));
    }
  };
  fill(project);
  const zipFile = path.join(tmp, "juniper-tea.zip");
  const out = execFileSync(process.execPath, [EXPORT_CLI, project, zipFile, "--web-components"]).toString();
  expect(out).not.toContain("warning:");
  site = path.join(tmp, "site");
  execFileSync("unzip", ["-q", zipFile, "-d", site]);
  for (const name of readdirSync(path.join(project, "components"))) {
    const js = readdirSync(path.join(site, "components")).find((f) => f.endsWith(`${name.replace(/\.html$/, "")}.js`));
    expect(js, `a module for ${name}`).toBeTruthy();
    tags.set(name, js!.replace(/\.js$/, ""));
  }
  // Each page again, with only the generated tags: the source page, its includes swapped for tags, the include
  // runtime swapped for components/index.js.
  for (const page of ["index.html", "pricing.html"]) {
    const html = readFileSync(path.join(project, page), "utf8")
      .replace(/<html-include src="components\/([\w-]+\.html)"([^>]*)><\/html-include>/g, (_m, file: string, rest: string) => {
        const tag = tags.get(file)!;
        return `<${tag}${rest}></${tag}>`;
      })
      .replace('<script type="module" src="scripts/include.js"></script>', '<script type="module" src="components/index.js"></script>');
    expect(html).not.toContain("html-include");
    writeFileSync(path.join(site, `tags-${page}`), html);
  }
  server = createServer((req, res) => {
    const rel = decodeURIComponent(new URL(req.url ?? "/", "http://x").pathname).replace(/^\/+/, "") || "index.html";
    const file = path.join(site, rel);
    if (!file.startsWith(site + path.sep) || !statSync(file, { throwIfNoEntry: false })?.isFile()) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { "Content-Type": TYPES[path.extname(file)] ?? "application/octet-stream" }).end(readFileSync(file));
  });
  await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server!.address() as AddressInfo).port}`;
});

/**
 * Two PNG screenshots compared in a blank page's canvas: their sizes, and the share of pixels where any channel
 * differs by more than 24 (anti-aliasing noise stays under that).
 */
function compare(blank: Page, a: Buffer, b: Buffer): Promise<{ a: [number, number]; b: [number, number]; ratio: number }> {
  return blank.evaluate(
    async ([x, y]) => {
      const decode = async (b64: string) => {
        const img = new Image();
        img.src = `data:image/png;base64,${b64}`;
        await img.decode();
        const c = document.createElement("canvas");
        c.width = img.naturalWidth;
        c.height = img.naturalHeight;
        const g = c.getContext("2d")!;
        g.drawImage(img, 0, 0);
        return g.getImageData(0, 0, c.width, c.height);
      };
      const [p, q] = [await decode(x), await decode(y)];
      let off = 0;
      if (p.width === q.width && p.height === q.height) {
        for (let i = 0; i < p.data.length; i += 4) {
          if ([0, 1, 2, 3].some((k) => Math.abs(p.data[i + k]! - q.data[i + k]!) > 24)) off++;
        }
      }
      return { a: [p.width, p.height] as [number, number], b: [q.width, q.height] as [number, number], ratio: off / (p.width * p.height) };
    },
    [a.toString("base64"), b.toString("base64")] as const,
  );
}

test.afterAll(async () => {
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
  if (tmp) rmSync(tmp, { recursive: true, force: true });
});

test("the export holds one module per partial, index.js and the README", () => {
  const names = readdirSync(path.join(site, "components")).sort();
  expect(names).toEqual(["README.md", "index.js", ...[...tags.values()].map((t) => `${t}.js`)].sort());
  for (const tag of tags.values()) expect(tag).toMatch(/^site-[a-z0-9-]+$/);
  const readme = readFileSync(path.join(site, "components", "README.md"), "utf8");
  expect(readme).toContain('<script type="module" src="components/index.js"></script>');
});

for (const page of ["index.html", "pricing.html"]) {
  test(`${page} built only from the tags looks the same, section by section`, async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: { width: 1200, height: 900 } });
    const original = await ctx.newPage();
    const tagged = await ctx.newPage();
    const errors: string[] = [];
    tagged.on("pageerror", (e) => errors.push(e.message));
    await original.goto(`${base}/${page}`);
    await tagged.goto(`${base}/tags-${page}`);
    await tagged.evaluate((names) => Promise.all(names.map((n) => customElements.whenDefined(n))), [...tags.values()]);
    await tagged.waitForFunction(() => document.querySelectorAll("[data-site-component]").length > 0);
    await Promise.all([original.evaluate(() => document.fonts.ready), tagged.evaluate(() => document.fonts.ready)]);

    const count = await original.locator(SECTIONS).count();
    expect(count).toBeGreaterThan(3);
    expect(await tagged.locator(SECTIONS).count()).toBe(count);
    expect(await tagged.locator("html-include").count()).toBe(0);
    const decoder = await browser.newContext();
    const blank = await decoder.newPage();
    for (let i = 0; i < count; i++) {
      const res = await compare(blank, await original.locator(SECTIONS).nth(i).screenshot(), await tagged.locator(SECTIONS).nth(i).screenshot());
      expect(res.b, `section ${i} size`).toEqual(res.a);
      expect(res.ratio, `section ${i} differs`).toBeLessThan(0.01);
    }
    const full = await compare(blank, await original.screenshot({ fullPage: true }), await tagged.screenshot({ fullPage: true }));
    expect(full.b).toEqual(full.a);
    expect(full.ratio).toBeLessThan(0.01);
    expect(errors).toEqual([]);
    await ctx.close();
    await decoder.close();
  });
}
