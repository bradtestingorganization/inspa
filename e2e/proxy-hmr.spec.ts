// Playwright project `proxy-hmr` (derived from this file, see e2e/projects.mjs): the spec starts its own Vite
// dev server on a temp copy of the demo and the local proxy (packages/cli/src/proxy) in front of it.
//
// E2E for #1425: hot reload works through the proxy. With the demo opened at the proxy's URL,
// - Vite's HMR WebSocket (`vite-hmr`) connects to the proxy's port, not around it;
// - changing a source file updates the DOM with no page load (a value typed into an input survives);
// - when the dev server stops, the page's socket closes; when it is back on the same port, Vite's own
//   client reconnects through the proxy, and hot reload works again.
//
// Runs against a throwaway copy of examples/invoices (examples/.e2e-proxy-hmr-<random>/, gitignored),
// never the checked-in demo, so the edits do not reach the other specs' dev server.
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { expect, test, type Page, type WebSocket } from "@playwright/test";
import { startProxy, type ProxyHandle } from "../packages/cli/src/proxy/index";
import { isUp, isWindows, killTree, makeDemoCopy, product, removeDir } from "./helpers";

const viteBin = join(product, "node_modules", "vite", "bin", "vite.js");

let tmp = "";
let devPort = 0;
let vite: ChildProcess | undefined;
let viteLog = "";
let proxy: ProxyHandle | undefined;

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

/** Start the copy's Vite dev server on `devPort` and wait until it answers. */
async function startVite(): Promise<void> {
  const child = spawn(process.execPath, [viteBin, "--host", "127.0.0.1", "--port", String(devPort), "--strictPort"], {
    cwd: tmp,
    env: { ...process.env, NO_COLOR: "1", FORCE_COLOR: "0" },
    stdio: ["ignore", "pipe", "pipe"],
    detached: !isWindows,
    windowsHide: true,
  });
  vite = child;
  child.stdout!.on("data", (b: Buffer) => (viteLog += b.toString()));
  child.stderr!.on("data", (b: Buffer) => (viteLog += b.toString()));
  const deadline = Date.now() + 60_000;
  while (!(await isUp(`http://127.0.0.1:${devPort}/`))) {
    if (child.exitCode !== null) throw new Error(`vite exited (code ${child.exitCode}):\n${viteLog}`);
    if (Date.now() > deadline) throw new Error(`vite did not start in 60s:\n${viteLog}`);
    await new Promise((r) => setTimeout(r, 200));
  }
}

test.beforeAll(async () => {
  test.setTimeout(120_000);
  tmp = makeDemoCopy(".e2e-proxy-hmr-");
  devPort = await freePort();
  await startVite();
  proxy = await startProxy({ target: `http://127.0.0.1:${devPort}`, root: tmp });
});

test.afterAll(async () => {
  await proxy?.close();
  if (vite) await killTree(vite);
  if (tmp) await removeDir(tmp);
  expect(tmp && existsSync(tmp), `temp dir ${tmp} should be removed`).toBeFalsy();
});

/** The page's WebSockets, in the order they were opened. */
function watchSockets(page: Page): WebSocket[] {
  const sockets: WebSocket[] = [];
  page.on("websocket", (ws) => sockets.push(ws));
  return sockets;
}

/** A marker on `window` and a typed input value: both are lost by a page load, kept by a hot update. */
async function plant(page: Page, typed: string): Promise<string> {
  const marker = `m-${Date.now()}-${Math.random()}`;
  await page.evaluate((m) => {
    (window as unknown as { __hmrMarker?: string }).__hmrMarker = m;
    const input = document.createElement("input");
    input.setAttribute("aria-label", "HMR probe");
    document.body.append(input);
  }, marker);
  await page.getByLabel("HMR probe").pressSequentially(typed);
  return marker;
}

const markerOf = (page: Page) => page.evaluate(() => (window as unknown as { __hmrMarker?: string }).__hmrMarker);

test("the demo behind the proxy hot-reloads over the proxied WebSocket, and reconnects after a dev-server restart", async ({ page }) => {
  test.setTimeout(180_000);
  const base = proxy!.url;
  const proxyHost = new URL(base).host;
  const file = join(tmp, "src", "billing", "InvoiceTable.tsx");
  const original = readFileSync(file, "utf8");
  // The heading's text comes from the real source, so the test follows edits to the file.
  const heading = />([^<>{}]+)<\/th>/.exec(original)?.[1];
  expect(heading, "a column heading with plain text in InvoiceTable.tsx").toBeTruthy();
  const setHeading = (text: string) => writeFileSync(file, original.replace(`>${heading}</th>`, `>${text}</th>`));

  const sockets = watchSockets(page);
  let loads = 0;
  page.on("load", () => loads++);

  await page.goto(base);
  await expect(page.getByRole("columnheader", { name: heading!, exact: true })).toBeVisible({ timeout: 30_000 });

  // Vite's client opened its socket on the page's own host, i.e. the proxy. (When that fails it falls
  // back to the dev server's own port, which would make this test pass without the proxy: rule it out.)
  await expect.poll(() => sockets.length).toBeGreaterThan(0);
  const hmr = sockets[0]!;
  expect(new URL(hmr.url()).host).toBe(proxyHost);
  expect(sockets.filter((ws) => new URL(ws.url()).port === String(devPort))).toEqual([]);
  const frames: string[] = [];
  hmr.on("framereceived", (f) => frames.push(String(f.payload)));

  await test.step("a source edit updates the DOM without a page load", async () => {
    const marker = await plant(page, "typed before the edit");
    const loadsBefore = loads;
    setHeading("Client (hot)");
    await expect(page.getByRole("columnheader", { name: "Client (hot)", exact: true })).toBeVisible({ timeout: 30_000 });
    expect(await markerOf(page)).toBe(marker);
    await expect(page.getByLabel("HMR probe")).toHaveValue("typed before the edit");
    expect(loads).toBe(loadsBefore);
    // The update came down the proxied socket.
    expect(frames.some((f) => f.includes('"update"') && f.includes("InvoiceTable"))).toBe(true);
    expect(hmr.isClosed()).toBe(false);
  });

  await test.step("the dev server stops: the proxied socket closes", async () => {
    const closed = hmr.isClosed() ? Promise.resolve() : hmr.waitForEvent("close", { timeout: 30_000 });
    await killTree(vite!);
    await closed;
    // The proxy is still up and says what is wrong.
    const res = await page.request.get(`${base}/`);
    expect(res.status()).toBe(502);
  });

  await test.step("the dev server is back: Vite's client reconnects through the proxy and hot reload works again", async () => {
    const socketsBefore = sockets.length;
    await startVite();
    // Vite's client pings (a WebSocket through the proxy) until the server answers, then reloads the page.
    await expect
      .poll(async () => (await markerOf(page).catch(() => "navigating")) === undefined, { timeout: 60_000, message: "the page reloads after the restart" })
      .toBe(true);
    await expect(page.getByRole("columnheader", { name: "Client (hot)", exact: true })).toBeVisible({ timeout: 30_000 });
    const later = sockets.slice(socketsBefore);
    expect(later.length).toBeGreaterThan(0);
    for (const ws of later) expect(new URL(ws.url()).host).toBe(proxyHost);

    const marker = await plant(page, "typed after the restart");
    const loadsBefore = loads;
    setHeading("Client (again)");
    await expect(page.getByRole("columnheader", { name: "Client (again)", exact: true })).toBeVisible({ timeout: 30_000 });
    expect(await markerOf(page)).toBe(marker);
    await expect(page.getByLabel("HMR probe")).toHaveValue("typed after the restart");
    expect(loads).toBe(loadsBefore);
  });
});
