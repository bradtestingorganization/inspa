/**
 * #445 on an HTML/CSS project (Decisions › HTML/CSS projects: "published like any snapshot"): the template's files
 * are copied, not built, each frame opens its own page, and only web files go (no `.env`, no `inspa/` data, no
 * sources). Pushed to a local bare remote; GitHub is never called. The pushed site is served from a Pages-style
 * sub-path and checked in a real browser (skipped when Playwright's Chromium isn't installed).
 */
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fakeSecret } from "../../test-secrets.js";
import { isStaticSite } from "./build.js";
import { publishSnapshot, resolvePage, type SnapshotFrame, SnapshotRefusedError, type SnapshotRecord } from "./snapshot.js";
import { classifyPagesSupport } from "./support.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
const template = path.join(repoRoot, "templates/html-css");
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" },
  }).trim();

const frames: SnapshotFrame[] = [
  { name: "Home", route: "/" },
  { name: "Pricing", route: "/pricing.html" },
  { name: "About", route: "/about", search: "?state=sample" },
];
const support = classifyPagesSupport({
  owner: "acme",
  repo: "site",
  private: false,
  plan: "free",
  pages: { buildType: "legacy", source: { branch: "inspa-pages", path: "/" }, htmlUrl: "https://acme.github.io/site/" },
});
const probe = {
  method: "GET",
  urlPattern: "/api/team",
  status: 200,
  headers: { "content-type": "application/json" },
  body: { team: ["Ada"] },
  recordedAt: "2026-11-29T00:00:00.000Z",
  from: "synthetic",
};

let site: string;
let remoteDir: string;
let remote: string;

beforeAll(() => {
  site = mkdtempSync(path.join(tmpdir(), "inspa-html-site-"));
  cpSync(template, site, { recursive: true });
  // A nested page, linking back up to the shared styles and partials.
  mkdirSync(path.join(site, "about"));
  writeFileSync(
    path.join(site, "about/index.html"),
    `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <title>About</title>
    <link rel="stylesheet" href="../styles/tokens.css" />
    <script type="module" src="../scripts/include.js"></script>
  </head>
  <body>
    <html-include src="../components/site-header.html" data-brand="Acme"></html-include>
    <h1>About us</h1>
  </body>
</html>
`,
  );
  // What must never reach the public branch.
  writeFileSync(path.join(site, ".env"), "API_TOKEN=neverpublished123\n");
  mkdirSync(path.join(site, "inspa/fixtures"), { recursive: true });
  writeFileSync(path.join(site, "inspa/fixtures/recorded.json"), '{"from":"https://api.example.com"}\n');
  writeFileSync(path.join(site, "notes.md"), "private notes\n");
  // A manifest with no dev script: still an HTML/CSS project, but the manifest isn't part of the site.
  writeFileSync(path.join(site, "package.json"), '{"name":"site","private":true,"scripts":{"format":"prettier ."}}\n');
  writeFileSync(path.join(site, "tsconfig.json"), "{}\n");
  writeFileSync(path.join(site, "data.json"), '{"plans":3}\n');
  git(site, "init", "-q", "-b", "main");
  git(site, "add", "-A");
  git(site, "commit", "-q", "-m", "baseline", "--no-gpg-sign");
  remoteDir = mkdtempSync(path.join(tmpdir(), "inspa-html-remote-"));
  remote = path.join(remoteDir, "site.git");
  git(remoteDir, "init", "-q", "--bare", remote);
});
afterAll(() => {
  rmSync(site, { recursive: true, force: true });
  rmSync(remoteDir, { recursive: true, force: true });
});

const chromiumAvailable = await (async () => {
  try {
    const { chromium } = await import("playwright");
    return existsSync(chromium.executablePath());
  } catch {
    return false;
  }
})();

async function serveAt(dir: string, prefix: string): Promise<{ server: Server; origin: string }> {
  const types: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json" };
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    if (!url.pathname.startsWith(`/${prefix}/`)) return void res.writeHead(404).end("not found");
    let rel = decodeURIComponent(url.pathname.slice(prefix.length + 2));
    if (rel === "" || rel.endsWith("/")) rel += "index.html";
    const file = path.join(dir, rel);
    if (!file.startsWith(dir) || !existsSync(file)) return void res.writeHead(404).end("not found");
    res.writeHead(200, { "content-type": types[path.extname(file)] ?? "application/octet-stream" }).end(readFileSync(file));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return { server, origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

describe("resolvePage", () => {
  const pages = new Set(["index.html", "pricing.html", "about/index.html", "team.html"]);
  it("maps routes to page files", () => {
    expect(resolvePage("/", pages)).toBe("index.html");
    expect(resolvePage("/pricing.html", pages)).toBe("pricing.html");
    expect(resolvePage("/about", pages)).toBe("about/index.html");
    expect(resolvePage("/about/", pages)).toBe("about/index.html");
    expect(resolvePage("/team", pages)).toBe("team.html");
  });
  it("refuses a route with no page", () => {
    expect(() => resolvePage("/nope", pages)).toThrow(SnapshotRefusedError);
  });
});

describe("isStaticSite", () => {
  it("an app with its own dev script (Parcel, webpack…) isn't an HTML/CSS project, and gets the plain message", async () => {
    const app = mkdtempSync(path.join(tmpdir(), "inspa-not-static-"));
    try {
      writeFileSync(path.join(app, "index.html"), "<!doctype html><html><head></head><body></body></html>\n");
      writeFileSync(path.join(app, "package.json"), '{"scripts":{"dev":"parcel index.html"}}\n');
      expect(isStaticSite(app)).toBe(false);
      await expect(publishSnapshot({ root: app, remote: "unused", title: "x", frames, publicAcknowledged: true, support })).rejects.toThrow(
        /Vite, Next, React Router and TanStack Start apps and HTML\/CSS projects for now/,
      );
      writeFileSync(path.join(app, "package.json"), '{"scripts":{"build":"x"}}\n');
      expect(isStaticSite(app)).toBe(true);
      writeFileSync(path.join(app, "vite.config.ts"), "export default {}\n");
      expect(isStaticSite(app)).toBe(false);
    } finally {
      rmSync(app, { recursive: true, force: true });
    }
  });
});

describe("HTML/CSS project snapshot (#445)", () => {
  let published: { id: string } | undefined;

  it("copies the site's web files, one page per frame, and pushes", { timeout: 60_000 }, async () => {
    expect(isStaticSite(site)).toBe(true);
    const r = await publishSnapshot({ root: site, remote, title: "Site", frames, publicAcknowledged: true, support, fixtures: [probe] });
    if (!r.ok) throw new Error(r.message);
    expect(r.url).toBe(`https://acme.github.io/site/s/${r.id}/`);
    const files = git(remote, "ls-tree", "-r", "--name-only", "inspa-pages").split("\n");
    const mine = files.filter((f) => f.startsWith(`s/${r.id}/app/`)).map((f) => f.slice(`s/${r.id}/app/`.length));
    expect(mine).toEqual(
      expect.arrayContaining(["index.html", "pricing.html", "about/index.html", "components/site-header.html", "styles/tokens.css", "scripts/include.js"]),
    );
    expect(mine).toContain("data.json");
    for (const never of [".env", ".gitignore", "notes.md", "README.md", "inspa/fixtures/recorded.json", "package.json", "tsconfig.json"])
      expect(mine).not.toContain(never);
    const record = JSON.parse(git(remote, "show", `inspa-pages:s/${r.id}/snapshot.json`)) as SnapshotRecord;
    expect(record.kind).toBe("pages");
    expect(record.frames.map((f) => f.page)).toEqual(["index.html", "pricing.html", "about/index.html"]);
    const viewer = git(remote, "show", `inspa-pages:s/${r.id}/index.html`);
    expect(viewer).toContain('src="app/index.html"');
    expect(viewer).toContain('src="app/pricing.html"');
    expect(viewer).toContain('src="app/about/index.html?state=sample"');
    // Pages get the boot script; a partial stays as it is.
    expect(git(remote, "show", `inspa-pages:s/${r.id}/app/pricing.html`)).toContain("data-inspa-snapshot");
    expect(git(remote, "show", `inspa-pages:s/${r.id}/app/components/site-header.html`)).not.toContain("data-inspa-snapshot");
    expect(git(site, "status", "--porcelain")).toBe("");
    published = r;
  });

  it.skipIf(!chromiumAvailable)("every frame renders its page, partials and styles from a Pages-style sub-path", { timeout: 60_000 }, async () => {
    if (!published) throw new Error("the publish test didn't run");
    const out = mkdtempSync(path.join(tmpdir(), "inspa-html-served-"));
    const { chromium } = await import("playwright");
    const browser = await chromium.launch({ headless: true });
    let server: Server | undefined;
    try {
      execFileSync("sh", ["-c", `git archive inspa-pages | tar -x -C "${out}"`], { cwd: remote });
      const s = await serveAt(out, "site");
      server = s.server;
      const page = await browser.newPage();
      await page.goto(`${s.origin}/site/s/${published.id}/`);
      const [home, pricing, about] = page.frames().filter((f) => f !== page.mainFrame());
      expect(home && pricing && about).toBeTruthy();
      await pricing!.getByRole("heading", { name: "Pricing" }).waitFor({ timeout: 15_000 });
      await about!.getByRole("heading", { name: "About us" }).waitFor({ timeout: 15_000 });
      // The partials came in (relative fetches from the page's own folder) on every page, nested or not.
      for (const f of [home!, pricing!, about!]) await f.locator("header.site-header").waitFor({ timeout: 15_000 });
      expect(await about!.locator("a.brand").textContent()).toBe("Acme");
      // The nested page's stylesheet loaded from ../styles.
      expect(await about!.evaluate(() => [...document.styleSheets].some((s) => (s.href ?? "").endsWith("/app/styles/tokens.css")))).toBe(true);
      expect(about!.url()).toContain(`/site/s/${published.id}/app/about/index.html?state=sample`);
      // Fixtures answer on a nested page too, and a root-absolute request goes under app/, not the page's folder.
      const seen = await about!.evaluate(async () => {
        const team = await fetch("/api/team");
        const css = await fetch("/styles/tokens.css");
        // A synchronous XHR on a fixture is answered before send() returns.
        const x = new XMLHttpRequest();
        let loaded = false;
        x.onload = () => void (loaded = true);
        x.open("GET", "/api/team", false);
        x.send();
        return { team: await team.json(), css: css.status, sync: { status: x.status, text: x.responseText, loaded } };
      });
      expect(seen).toEqual({ team: { team: ["Ada"] }, css: 200, sync: { status: 200, text: '{"team":["Ada"]}', loaded: true } });
    } finally {
      await browser.close();
      server?.close();
      rmSync(out, { recursive: true, force: true });
    }
  });

  it("a key in a page's script blocks the publish with the file and line", { timeout: 60_000 }, async () => {
    const before = git(remote, "rev-parse", "inspa-pages");
    const key = fakeSecret("stripe-live", "plantedHtmlKey");
    writeFileSync(path.join(site, "scripts/pay.js"), `export const key = "${key}";\n`);
    try {
      const r = await publishSnapshot({ root: site, remote, title: "Site", frames, publicAcknowledged: true, support });
      if (r.ok || r.reason !== "scan") throw new Error(`expected a scan block, got ${JSON.stringify(r)}`);
      expect(r.message).toMatch(/app\/scripts\/pay\.js:1:\d+: Stripe API key/);
      expect(r.message).not.toContain(key);
      expect(git(remote, "rev-parse", "inspa-pages")).toBe(before);
    } finally {
      rmSync(path.join(site, "scripts/pay.js"));
    }
  });

  it("a frame on a page the project doesn't have is refused before anything is pushed", async () => {
    const before = git(remote, "rev-parse", "inspa-pages");
    await expect(
      publishSnapshot({ root: site, remote, title: "Site", frames: [{ name: "Gone", route: "/gone" }], publicAcknowledged: true, support }),
    ).rejects.toThrow(/no page for \/gone/);
    expect(git(remote, "rev-parse", "inspa-pages")).toBe(before);
  });
});
