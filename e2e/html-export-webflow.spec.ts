// Playwright project `html-export-webflow` (one project per spec, e2e/projects.mjs): the Webflow-ready export (#566
// part 4, P2-5). A project made from templates/html-css is exported twice with the export CLI: as the plain zip (the
// original site, partials filled in, which renders as the source does) and with `--webflow` (one stylesheet of class
// selectors, no :root, every var() with its literal fallback). Each page of both is opened and screenshotted whole;
// the pixel difference stays under 1% (PNGs decoded in a blank page's canvas). The Webflow CSS holds no element-only or
// id selector except those WEBFLOW.md lists. Starts no inspa and calls no Webflow; a tiny static server on a free port
// serves both unzipped exports and is closed after.
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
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

let tmp = "";
let server: Server | undefined;
let base = "";

test.beforeAll(async () => {
  tmp = mkdtempSync(path.join(tmpdir(), "inspa-e2e-webflow-"));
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
  for (const [name, flags] of [
    ["plain", []],
    ["webflow", ["--webflow"]],
  ] as const) {
    const zipFile = path.join(tmp, `${name}.zip`);
    const out = execFileSync(process.execPath, [EXPORT_CLI, project, zipFile, ...flags]).toString();
    expect(out).not.toContain("warning:");
    mkdirSync(path.join(tmp, "out", name), { recursive: true });
    execFileSync("unzip", ["-q", zipFile, "-d", path.join(tmp, "out", name)]);
  }
  const root = path.join(tmp, "out");
  server = createServer((req, res) => {
    const rel = decodeURIComponent(new URL(req.url ?? "/", "http://x").pathname).replace(/^\/+/, "");
    const file = path.join(root, rel);
    if (!file.startsWith(root + path.sep) || !statSync(file, { throwIfNoEntry: false })?.isFile()) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { "Content-Type": TYPES[path.extname(file)] ?? "application/octet-stream" }).end(readFileSync(file));
  });
  await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server!.address() as AddressInfo).port}`;
});

test.afterAll(async () => {
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
  if (tmp) rmSync(tmp, { recursive: true, force: true });
});

/** Share of pixels where any channel differs by more than 24 (anti-aliasing noise stays under that), and both sizes. */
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

for (const page of ["index.html", "pricing.html"]) {
  test(`${page} exported for Webflow looks the same as the original (under 1% of pixels differ)`, async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const tab = await ctx.newPage();
    const shot = async (name: string) => {
      const res = await tab.goto(`${base}/${name}/${page}`);
      expect(res?.status()).toBe(200);
      await tab.waitForLoadState("load");
      return tab.screenshot({ fullPage: true });
    };
    const original = await shot("plain");
    const webflow = await shot("webflow");
    // The Webflow page really uses the new stylesheet and classes, with no :root tokens defined.
    expect(await tab.evaluate(() => Array.from(document.styleSheets, (s) => s.href?.split("/").slice(-2).join("/")))).toEqual(["css/site.css"]);
    expect(await tab.evaluate(() => document.body.className)).toBe("wf-body");
    expect(await tab.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--color-accent"))).toBe("");
    const blank = await ctx.newPage();
    const diff = await compare(blank, original, webflow);
    expect(diff.b).toEqual(diff.a);
    expect(diff.ratio, `pixel difference ${(diff.ratio * 100).toFixed(2)}%`).toBeLessThan(0.01);
    await ctx.close();
  });
}

test("the Webflow stylesheet has no element-only or id selectors except those WEBFLOW.md lists", () => {
  const dir = path.join(tmp, "out", "webflow");
  const css = readFileSync(path.join(dir, "css", "site.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  const readme = readFileSync(path.join(dir, "WEBFLOW.md"), "utf8");
  const selectors = [...css.matchAll(/(^|})\s*([^{}@]+?)\s*\{/g)].flatMap((m) => m[2]!.split(",").map((s) => s.trim()));
  expect(selectors.length).toBeGreaterThan(10);
  const notClass = selectors.filter((s) => !/^(\.[\w-]+)+(:{1,2}[\w-]+)*$/.test(s));
  for (const s of notClass) expect(readme, s).toContain(`- \`${s}\``);
  expect(notClass.sort()).toEqual(["*", "*::after", "*::before"]);
  const vars = JSON.parse(readFileSync(path.join(dir, "variables.json"), "utf8")) as { variables: { name: string }[] };
  expect(vars.variables.map((v) => v.name)).toContain("color-accent");
});
