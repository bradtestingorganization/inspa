// Playwright project `data-snapshot` (derived from this file, see e2e/projects.mjs): a static snapshot ships its fixtures
// and the data service worker (DA-8, master doc › Architecture 3 · Data without a backend), INSPA_AGENT=fake.
//
// A throwaway copy of examples/ledgerly has its `invoices-api` and `inspa(...)` plugins removed from ITS vite.config.ts
// (no backend; the app's code is untouched) and hand-written inspa/fixtures/{data,empty,error}/GET api.invoices.json, plus
// a `recording` customers fixture that must not ship. The copy is built and assembled the way "Share > Pages snapshot"
// does, then served by a plain static file server under a subpath (/ledgerly/, like GitHub Pages) in a real Chromium
// where every request to a host other than that server is aborted. The Invoices page shows the table from the fixtures
// (Data), the zero state (Empty) and the error state (Error), switched by `__inspa_state`. Screenshots: test-results/.
import { createReadStream, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { dirname, extname, join, normalize } from "node:path";
import { tmpdir } from "node:os";
import { expect, test } from "@playwright/test";
import { assembleSnapshot, buildViteApp, frameSrc, readBuildDir, type SnapshotRecord } from "@inspa/core";
import { buildSnapshotData } from "../packages/cli/src/share-snapshot-data";
import { makeDemoCopy, removeDir } from "./helpers";

const ID = "abcd2345";
const PREFIX = "/ledgerly/";
const TYPES: Record<string, string> = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".svg": "image/svg+xml",
};

let app = "";
let site = "";
let server: Server;
let base = "";
let hits: string[] = [];
let files: ReturnType<typeof assembleSnapshot> = [];

const fixture = (state: string, name: string, content: unknown): void => {
  const dir = join(app, "inspa", "fixtures", state);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, name), `${JSON.stringify(content, null, 2)}\n`);
};

test.beforeAll(async () => {
  test.setTimeout(180_000);
  app = makeDemoCopy(".e2e-data-snapshot-");
  const config = join(app, "vite.config.ts");
  const source = readFileSync(config, "utf8");
  const off = source.replace(/plugins: \[react\(\), inspa\(.*\), invoicesApi\(\)\]/, "plugins: [react()]");
  expect(off, "the plugin list changed, update this replace").not.toBe(source);
  writeFileSync(config, off);
  fixture("data", "GET api.invoices.json", [
    { id: "INV-7001", customer: "Hand Written Ltd", amountCents: 125_000, due: "2026-12-01", status: "Paid" },
    { id: "INV-7002", customer: "Fixture Foods", amountCents: 48_250, due: "2026-12-09", status: "Overdue" },
  ]);
  fixture("empty", "GET api.invoices.json", []);
  fixture("error", "GET api.invoices.json", { status: 500, body: { message: "down" } });
  fixture("data", "GET api.customers.json", [{ name: "Recorded From A Real API" }]);
  writeFileSync(
    join(app, "inspa", "fixtures", "_manifest.json"),
    JSON.stringify({ version: 1, endpoints: { "GET api.invoices": { from: "agent-run" }, "GET api.customers": { from: "recording" } } }),
  );

  const out = join(app, ".snapshot-build");
  await buildViteApp({ root: app, outDir: out });
  const { data } = buildSnapshotData(app);
  const record: SnapshotRecord = { id: ID, title: "Ledgerly", createdAt: new Date().toISOString(), frames: [{ name: "Invoices", route: "/invoices" }] };
  files = assembleSnapshot({ record, app: readBuildDir(out), data });

  site = join(tmpdir(), `inspa-data-snapshot-${process.pid}`);
  for (const f of files) {
    const target = join(site, "s", ID, f.path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, f.data);
  }
  // A plain static file server mapped under /ledgerly/ (a Pages project site): no fallback, no /api, nothing else.
  server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    hits.push(url.pathname);
    const rel = url.pathname.startsWith(PREFIX) ? normalize(decodeURIComponent(url.pathname.slice(PREFIX.length))) : "..";
    let file = join(site, rel);
    if (rel.startsWith("..") || !existsSync(file)) return void res.writeHead(404).end("not found");
    if (statSync(file).isDirectory()) file = join(file, "index.html");
    if (!existsSync(file)) return void res.writeHead(404).end("not found");
    res.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream" });
    createReadStream(file).pipe(res);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}${PREFIX}`;
});

test.afterAll(async () => {
  server?.close();
  if (app) await removeDir(app);
  if (site) await removeDir(site);
});

test("a Pages snapshot clicks through with data, with no backend and no network", async ({ page, context }, info) => {
  // Nothing but the snapshot's own server is reachable.
  await context.route("**/*", (route) => (new URL(route.request().url()).host === new URL(base).host ? route.continue() : route.abort()));
  await page.setViewportSize({ width: 1280, height: 800 });
  const src = (state: string | null) => `${base}s/${ID}/${frameSrc({ name: "Invoices", route: "/invoices" })}${state ? `&__inspa_state=${state}` : ""}`;

  // The worker registers on the first load, and the page opens again once it controls it.
  await page.goto(src(null));
  await expect(page.getByText("Hand Written Ltd")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText("Fixture Foods")).toBeVisible();
  await page.screenshot({ path: info.outputPath("data.png") });

  // From here the worker answers: the server never sees a request for the API.
  hits = [];
  await page.goto(src("empty"));
  await expect(page.getByText("0 invoices")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText("Hand Written Ltd")).toHaveCount(0);
  await page.screenshot({ path: info.outputPath("empty.png") });

  await page.goto(src("error"));
  await expect(page.getByText("We couldn't load your invoices")).toBeVisible({ timeout: 15_000 });
  await page.screenshot({ path: info.outputPath("error.png") });
  expect(hits.filter((h) => h.includes("/api/"))).toEqual([]);

  // The worker is scoped to the snapshot's own folder, never the whole site.
  const scope = await page.evaluate(() => navigator.serviceWorker.getRegistration().then((r) => r?.scope));
  expect(scope).toBe(`${base}s/${ID}/app/`);
});

test("the snapshot ships the synthetic fixtures only and says what shipped", () => {
  const text = (p: string) => String(files.find((f) => f.path === p)!.data);
  const shipped = text("app/inspa-data/fixtures.json");
  expect(shipped).toContain("Hand Written Ltd");
  expect(shipped).not.toContain("Recorded From A Real API");
  expect(shipped).not.toContain("recording");
  expect(JSON.parse(text("snapshot.json")).data).toEqual({ fixtures: 3, states: { data: 1, empty: 1, error: 1 } });
});
