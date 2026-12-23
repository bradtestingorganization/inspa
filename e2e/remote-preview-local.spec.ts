// Playwright project `remote-preview-local` (derived from this file, see e2e/projects.mjs).
//
// E2E for #851 (P0-1 part 2, item 1): `inspa --url https://…` in a clone that could run its own dev server
// (`frameUpdates.via: "local"`). Nothing starts at startup; `POST /api/frame-updates/local` starts the clone's dev
// server behind its own proxy, /api/config names it (`frameUpdates.local.url`), and an edit shows there at once.
// - "The deployed preview" is a local https server with a self-signed certificate made at test time
//   (e2e/self-signed.ts), trusted through `--ca`. It serves one static page.
// - "The clone" is a copy of the demo (makeDemoCopy: its own git repo) with `node_modules` linked to the workspace's,
//   so it is a Vite app with a dev script and installed packages: one that can run here.
// - Fixtures (#242): the clone has a recorded `inspa/fixtures/default.json`; the local dev server's proxy answers from it
//   in the mode /api/fixtures/mode sets, as the preview's proxy does (one store).
import { type ChildProcess, spawn } from "node:child_process";
import { appendFileSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import https from "node:https";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { selfSigned, type SelfSigned } from "./self-signed";
import { cliBin, designDir, isWindows, killTree, makeDemoCopy, product, removeDir, seedWorkspace } from "./helpers";

let tls: SelfSigned | undefined;
let preview: https.Server | undefined;
let previewUrl = "";
let clone = "";
let inspa: ChildProcess | undefined;
let log = "";
let baseUrl = "";

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  test.setTimeout(120_000);
  tls = selfSigned();
  preview = https.createServer({ key: tls.key, cert: tls.cert }, (_req, res) => {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
    res.end("<!doctype html><title>Preview</title><h1>The deployed preview</h1>");
  });
  await new Promise<void>((resolve, reject) => {
    preview!.once("error", reject);
    preview!.listen(0, "127.0.0.1", () => resolve());
  });
  previewUrl = `https://127.0.0.1:${(preview.address() as AddressInfo).port}`;

  // The clone: the demo's sources in their own git repo, with its packages installed (the workspace's, linked).
  clone = makeDemoCopy(".e2e-remote-local-");
  symlinkSync(join(product, "node_modules"), join(clone, "node_modules"), isWindows ? "junction" : "dir");
  appendFileSync(join(clone, ".git", "info", "exclude"), "node_modules\n");
  seedWorkspace(clone);
  // What a recording against the preview left (an API behind a VPN or sign-in): one fixture, in the clone.
  mkdirSync(join(clone, "inspa", "fixtures"), { recursive: true });
  const recorded = {
    method: "GET",
    urlPattern: "/api/me",
    status: 200,
    headers: { "content-type": "application/json" },
    body: { name: "Ada", from: "fixture" },
    recordedAt: "2026-12-10T00:00:00.000Z",
    from: previewUrl,
  };
  writeFileSync(join(clone, "inspa", "fixtures", "default.json"), `${JSON.stringify({ version: 1, name: "default", fixtures: [recorded] }, null, 2)}\n`);

  const { NODE_EXTRA_CA_CERTS: _unused, ...env } = process.env;
  inspa = spawn(process.execPath, [cliBin, "canvas", "--no-open", "--port", "0", "--url", previewUrl, "--ca", tls.certFile], {
    cwd: clone,
    env: { ...env, INSPA_AGENT: "fake", NO_COLOR: "1", FORCE_COLOR: "0", INSPA_SKIP_BROWSER_CHECK: "1" },
    stdio: ["ignore", "pipe", "pipe"],
    detached: !isWindows,
    windowsHide: true,
  });
  inspa.stdout!.on("data", (b: Buffer) => (log += b.toString()));
  inspa.stderr!.on("data", (b: Buffer) => (log += b.toString()));
  await expect.poll(() => /Inspa is running at (http:\/\/\S+)/.exec(log)?.[1] ?? "", { timeout: 90_000, message: log }).not.toBe("");
  baseUrl = /Inspa is running at (http:\/\/\S+)/.exec(log)![1]!.replace(/\/$/, "");
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (preview) {
    preview.closeAllConnections();
    await new Promise((r) => preview!.close(r));
  }
  if (clone) await removeDir(clone);
  tls?.dispose();
});

interface FrameUpdatesSaid {
  via: string;
  preview: string;
  command?: string;
  message: string;
  local?: { url: string };
}

const config = async (page: Page) =>
  ((await page.evaluate(async () => (await fetch("/api/config")).json())) as { frameUpdates?: FrameUpdatesSaid }).frameUpdates;

/** A page of the Inspa UI's origin frames `src`, as the canvas does. */
async function frame(page: Page, src: string): Promise<void> {
  await page.evaluate((url) => {
    document.documentElement.innerHTML = "<head><title>Host</title></head><body style='margin:0'></body>";
    const f = document.createElement("iframe");
    f.id = "app";
    f.title = "Your app";
    f.style.cssText = "width:1200px;height:800px;border:0";
    f.src = url;
    document.body.appendChild(f);
  }, src);
}

/** Where `needle` first is in a file of the clone: 1-based line and column. */
function place(file: string, needle: string): { line: number; column: number } {
  const lines = readFileSync(join(clone, file), "utf8").split(/\r?\n/);
  const line = lines.findIndex((l) => l.includes(needle));
  expect(line, `${needle} in ${file}`).toBeGreaterThanOrEqual(0);
  return { line: line + 1, column: lines[line]!.indexOf(needle) + 1 };
}

test("a clone that can run here: nothing starts until asked; then its dev server runs, and an edit shows in its design", async ({ page }) => {
  test.setTimeout(180_000);
  // At startup: the preview is fronted, no dev server is started, and the log names the command the clone could run.
  expect(log).toContain(`Attaching to dev server at ${previewUrl}`);
  expect(log).not.toMatch(/Dev server running at|Starting your dev server/i);
  expect(log).toContain("This folder can also run its own dev server (npm run dev)");

  await page.goto(`${baseUrl}/api/health`);
  const health = (await page.evaluate(async () => (await fetch("/api/health")).json())) as { appUrl: string };
  const said = await config(page);
  expect(said).toMatchObject({ via: "local", preview: previewUrl, command: "npm run dev" });
  expect(said!.local).toBeUndefined();
  expect(await page.evaluate(async () => (await fetch("/api/frame-updates/local")).json())).toEqual({ running: false });

  // Asked: the clone's dev server starts, behind its own proxy.
  const started = await page.request.post(`${baseUrl}/api/frame-updates/local`, { headers: { origin: new URL(baseUrl).origin }, data: {}, timeout: 120_000 });
  expect(started.status(), await started.text()).toBe(200);
  const { url } = (await started.json()) as { url: string };
  expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
  expect(url).not.toBe(health.appUrl.replace(/\/$/, ""));
  expect(log).toContain(`This folder's dev server is running: ${url} shows edits at once.`);
  // Asked again: the same server.
  const again = await page.request.post(`${baseUrl}/api/frame-updates/local`, { headers: { origin: new URL(baseUrl).origin }, data: {} });
  expect(((await again.json()) as { url: string }).url).toBe(url);
  expect((await config(page))!.local).toEqual({ url });
  expect(await page.evaluate(async () => (await fetch("/api/frame-updates/local")).json())).toEqual({ running: true, url });

  // The app's own frame still shows the preview.
  await frame(page, health.appUrl);
  await expect(page.frameLocator("#app").getByRole("heading", { name: "The deployed preview" })).toBeVisible();

  // The clone's dev server: its heading resolves to a file:line in the clone.
  await page.goto(`${baseUrl}/api/health`);
  await frame(page, `${url}/`);
  const heading = page.frameLocator("#app").locator("h1.page-header__title");
  await expect(heading).toBeVisible({ timeout: 60_000 });
  const h1 = place("src/layout/PageHeader.tsx", "<h1");
  await expect(heading).toHaveAttribute("data-inspa-src", `src/layout/PageHeader.tsx:${h1.line}:${h1.column}`);
  await expect(heading).not.toHaveAttribute("data-inspa-edit");

  // An edit (the fake agent, through the daemon): written to a design, and shown there.
  const res = await page.request.post(`${baseUrl}/api/edit`, {
    headers: { origin: new URL(baseUrl).origin },
    data: {
      prompt: "make the title stand out on every page",
      selection: { src: `src/layout/PageHeader.tsx:${h1.line}:${h1.column}`, component: "PageHeader", tag: "h1" },
    },
    timeout: 90_000,
  });
  expect(res.status(), await res.text()).toBe(200);
  expect(readFileSync(join(designDir(clone), "src/layout/PageHeader.tsx"), "utf8")).toMatch(/<h1 data-inspa-edit="a"/);
  // The design is open now, with a dev server of its own.
  const design = (await page.evaluate(async () => (await fetch("/api/health")).json())) as { appUrl: string };
  expect(design.appUrl).not.toBe(health.appUrl);
  await frame(page, design.appUrl);
  await expect(heading).toHaveAttribute("data-inspa-edit", "a", { timeout: 60_000 });
  // Back to the original app, for the next test.
  const opened = await page.request.post(`${baseUrl}/api/designs/open`, { headers: { origin: new URL(baseUrl).origin }, data: { slug: "original" } });
  expect(opened.status(), await opened.text()).toBe(200);
});

test("the clone's dev server answers the API from the same fixtures as the preview, in the mode set while it runs", async ({ page }) => {
  test.setTimeout(120_000);
  const origin = { origin: new URL(baseUrl).origin };
  await page.goto(`${baseUrl}/api/health`);
  const health = (await page.evaluate(async () => (await fetch("/api/health")).json())) as { appUrl: string };
  const started = await page.request.post(`${baseUrl}/api/frame-updates/local`, { headers: origin, data: {}, timeout: 120_000 });
  expect(started.status(), await started.text()).toBe(200);
  const { url } = (await started.json()) as { url: string };
  const me = (base: string) => page.request.get(new URL("/api/me", base).href);

  // --fixtures left at off: the local server's /api/me goes to the dev server, which has no such API.
  expect((await me(url)).headers()["x-inspa-fixture"]).toBeUndefined();

  // Replay, set once while Inspa runs: the preview's proxy and the local server's both answer from the fixture.
  const mode = await page.request.post(`${baseUrl}/api/fixtures/mode`, { headers: origin, data: { mode: "replay" } });
  expect(mode.status(), await mode.text()).toBe(200);
  expect(await mode.json()).toMatchObject({ mode: "replay", name: "default", count: 1 });
  for (const base of [health.appUrl, url]) {
    const res = await me(base);
    expect(res.status(), base).toBe(200);
    expect(res.headers()["x-inspa-fixture"], base).toBe("default");
    expect(await res.json()).toEqual({ name: "Ada", from: "fixture" });
  }

  // Off again: the local server's API goes back to the dev server.
  const off = await page.request.post(`${baseUrl}/api/fixtures/mode`, { headers: origin, data: { mode: "off" } });
  expect(off.status(), await off.text()).toBe(200);
  expect((await me(url)).headers()["x-inspa-fixture"]).toBeUndefined();
});
