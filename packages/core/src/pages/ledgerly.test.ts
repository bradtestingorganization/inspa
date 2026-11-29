/**
 * #445 acceptance on the demo app: a snapshot of two Ledgerly frames builds with the app's real Vite build, scans
 * clean and pushes to a local bare remote in under a minute; a planted VITE_ key blocks it. GitHub is never called.
 * The pushed site is then served from a sub-path, as Pages serves it, and both frames are checked in a real browser
 * (skipped when Playwright's Chromium isn't installed).
 */
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fakeSecret } from "../../test-secrets.js";
import { publishSnapshot, type SnapshotFrame } from "./snapshot.js";
import { classifyPagesSupport } from "./support.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
const demo = path.join(repoRoot, "examples/ledgerly");
const SKIP = new Set(["node_modules", "dist", ".inspa", ".env.local"]);
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" },
  }).trim();

const frames: SnapshotFrame[] = [
  { name: "Invoices · Data", route: "/invoices" },
  { name: "Invoices · Empty", route: "/invoices", search: "?state=empty" },
];
const support = classifyPagesSupport({
  owner: "acme",
  repo: "ledgerly",
  private: false,
  plan: "free",
  pages: { buildType: "legacy", source: { branch: "inspa-pages", path: "/" }, htmlUrl: "https://acme.github.io/ledgerly/" },
});

/** A synthetic fixture the app never asks for: the browser test requests it by fetch and by XHR. */
const probe = {
  method: "GET",
  urlPattern: "/api/probe?kind=xhr",
  status: 202,
  headers: { "content-type": "application/json" },
  body: { probe: "sample" },
  recordedAt: "2026-11-29T00:00:00.000Z",
  from: "synthetic:probe",
};

let app: string;
let remoteDir: string;
let remote: string;

beforeAll(() => {
  // Under examples/ (git-ignored `.e2e-*`) so the copy resolves vite, react and @inspa/vite-plugin from the workspace.
  app = mkdtempSync(path.join(repoRoot, "examples", ".e2e-snapshot-"));
  cpSync(demo, app, { recursive: true, filter: (src) => !SKIP.has(path.basename(src)) });
  git(app, "init", "-q", "-b", "main");
  git(app, "add", "-A");
  git(app, "commit", "-q", "-m", "baseline", "--no-gpg-sign");
  remoteDir = mkdtempSync(path.join(tmpdir(), "inspa-ledgerly-remote-"));
  remote = path.join(remoteDir, "ledgerly.git");
  git(remoteDir, "init", "-q", "--bare", remote);
});
afterAll(() => {
  rmSync(app, { recursive: true, force: true });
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

/** Serve `dir` at `/<prefix>/`, the way GitHub Pages serves a project site. */
async function serveAt(dir: string, prefix: string): Promise<{ server: Server; origin: string }> {
  const types: Record<string, string> = {
    ".html": "text/html",
    ".js": "text/javascript",
    ".css": "text/css",
    ".json": "application/json",
    ".svg": "image/svg+xml",
  };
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

describe("Ledgerly snapshot (#445)", () => {
  let published: { id: string; ms: number } | undefined;

  it("two frames build, scan clean and push in under a minute", { timeout: 120_000 }, async () => {
    const r = await publishSnapshot({ root: app, remote, title: "Ledgerly invoices", frames, publicAcknowledged: true, support, fixtures: [probe] });
    if (!r.ok) throw new Error(r.message);
    expect(r.ms).toBeLessThan(60_000);
    expect(r.url).toBe(`https://acme.github.io/ledgerly/s/${r.id}/`);
    const files = git(remote, "ls-tree", "-r", "--name-only", "inspa-pages").split("\n");
    expect(files).toContain(`s/${r.id}/index.html`);
    expect(files).toContain(`s/${r.id}/app/index.html`);
    expect(files).toContain(`s/${r.id}/app/api/invoices`);
    expect(files.some((f) => f.endsWith(".map"))).toBe(false);
    // The project itself is untouched.
    expect(git(app, "status", "--porcelain")).toBe("");
    published = r;
  });

  it.skipIf(!chromiumAvailable)("renders both frames from a Pages-style sub-path with the app's sample data", { timeout: 60_000 }, async () => {
    if (!published) throw new Error("the publish test didn't run");
    const site = mkdtempSync(path.join(tmpdir(), "inspa-ledgerly-site-"));
    const { chromium } = await import("playwright");
    const browser = await chromium.launch({ headless: true });
    let server: Server | undefined;
    try {
      execFileSync("sh", ["-c", `git archive inspa-pages | tar -x -C "${site}"`], { cwd: remote });
      const s = await serveAt(site, "ledgerly");
      server = s.server;
      const page = await browser.newPage();
      await page.goto(`${s.origin}/ledgerly/s/${published.id}/`);
      const [data, empty] = page.frames().filter((f) => f !== page.mainFrame());
      expect(data && empty).toBeTruthy();
      await data!.getByText("Northwind Traders").waitFor({ timeout: 15_000 });
      expect(await data!.getByRole("row").count()).toBeGreaterThan(10);
      await empty!.getByText("No invoices yet").waitFor({ timeout: 15_000 });
      // Requests the app makes with XMLHttpRequest get what fetch gets: fixtures answered, root-absolute paths under app/.
      const seen = await data!.evaluate(async () => {
        const xhr = (url: string, type: XMLHttpRequestResponseType = "") =>
          new Promise<{ status: number; type: string | null; body: unknown; events: string[] }>((resolve) => {
            const x = new XMLHttpRequest();
            const events: string[] = [];
            x.onreadystatechange = () => x.readyState === 4 && events.push("readystatechange");
            x.addEventListener("load", () => events.push("load"));
            x.onloadend = () => resolve({ status: x.status, type: x.getResponseHeader("content-type"), body: x.response, events: [...events, "loadend"] });
            x.open("GET", url);
            x.responseType = type;
            x.send();
          });
        const fetched = await fetch("/api/probe?kind=xhr");
        return {
          fixtureText: await xhr("/api/probe?kind=xhr"),
          fixtureJson: await xhr("/api/probe?kind=xhr", "json"),
          fetched: { status: fetched.status, body: await fetched.json() },
          file: await xhr("/api/invoices", "json"),
          missing: (await xhr("/api/nothing-here")).status,
        };
      });
      expect(seen.fixtureText).toEqual({ status: 202, type: "application/json", body: '{"probe":"sample"}', events: ["readystatechange", "load", "loadend"] });
      expect(seen.fixtureJson.body).toEqual({ probe: "sample" });
      expect(seen.fetched).toEqual({ status: 202, body: { probe: "sample" } });
      expect(seen.file.status).toBe(200);
      expect(Array.isArray(seen.file.body) && seen.file.body.length).toBeGreaterThan(10);
      expect(seen.missing).toBe(404);
    } finally {
      await browser.close();
      server?.close();
      rmSync(site, { recursive: true, force: true });
    }
  });

  it("a planted VITE_ key blocks the publish with the file and line", { timeout: 120_000 }, async () => {
    const before = git(remote, "rev-parse", "inspa-pages");
    const key = fakeSecret("stripe-live", "plantedLedgerlyKey");
    writeFileSync(path.join(app, ".env.local"), `VITE_PLANTED_KEY=${key}\n`);
    const html = readFileSync(path.join(app, "index.html"), "utf8");
    writeFileSync(path.join(app, "index.html"), html.replace("<head>", '<head>\n    <meta name="payments" content="%VITE_PLANTED_KEY%">'));
    const r = await publishSnapshot({ root: app, remote, title: "Ledgerly invoices", frames, publicAcknowledged: true, support });
    expect(r.ok).toBe(false);
    if (r.ok || r.reason !== "scan") throw new Error(`expected a scan block, got ${JSON.stringify(r)}`);
    expect(r.findings.map((f) => [f.file, f.what])).toEqual(
      expect.arrayContaining([
        ["app/index.html", "built env value VITE_PLANTED_KEY"],
        ["app/index.html", "Stripe API key"],
      ]),
    );
    expect(r.message).toMatch(/app\/index\.html:\d+:\d+: built env value VITE_PLANTED_KEY/);
    expect(r.message).not.toContain(key);
    expect(git(remote, "rev-parse", "inspa-pages")).toBe(before);
  });

  it("blocks the value Vite really builds: .env.production over .env.local, and a reference expanded", { timeout: 120_000 }, async () => {
    // Plain values, not credential-shaped: only the built-env half of the scan can find them.
    git(app, "checkout", "--", "index.html");
    rmSync(path.join(app, ".env.local"), { force: true });
    const before = git(remote, "rev-parse", "inspa-pages");
    writeFileSync(path.join(app, ".env"), "SERVER_SECRET=expandedsecret99\nVITE_EXPANDED=$SERVER_SECRET\n");
    writeFileSync(path.join(app, ".env.local"), "VITE_PROBE=localvalue12345\n");
    writeFileSync(path.join(app, ".env.production"), "VITE_PROBE=prodvalue12345\n");
    const html = readFileSync(path.join(app, "index.html"), "utf8");
    writeFileSync(
      path.join(app, "index.html"),
      html.replace("<head>", '<head>\n    <meta name="probe" content="%VITE_PROBE%">\n    <meta name="expanded" content="%VITE_EXPANDED%">'),
    );
    const r = await publishSnapshot({ root: app, remote, title: "Ledgerly invoices", frames, publicAcknowledged: true, support });
    if (r.ok || r.reason !== "scan") throw new Error(`expected a scan block, got ${JSON.stringify(r)}`);
    expect(r.findings.map((f) => [f.file, f.what, f.masked])).toEqual([
      ["app/index.html", "built env value VITE_PROBE", "prod…"],
      ["app/index.html", "built env value VITE_EXPANDED", "expa…"],
    ]);
    expect(git(remote, "rev-parse", "inspa-pages")).toBe(before);
  });
});
