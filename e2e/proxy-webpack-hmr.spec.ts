// Playwright project `proxy-webpack-hmr` (derived from this file, see e2e/projects.mjs): the spec starts
// webpack-dev-server on a temp copy of the compat fixture `webpack-babel-react18` (webpack 5, React Refresh,
// no Inspa plugin, the app's own config untouched) and the local proxy (packages/cli/src/proxy) in front of it.
//
// E2E for #1632: webpack-dev-server compiles its client with the dev server's own port
// (`.../client/index.js?hostname=127.0.0.1&port=<dev port>&pathname=/ws`), so without the proxy's early
// script the page's hot-reload socket goes straight to `ws://127.0.0.1:<dev port>/ws`. With the app opened
// at the proxy's URL:
// - every WebSocket the page opens is on the proxy's host, none on the dev server's port;
// - a source edit updates the DOM with no page load (a value typed into an input survives), and the update
//   comes down the proxied socket;
// - when the dev server stops, the page's socket closes; when it is back on the same port, the client
//   reconnects, again through the proxy, and hot reload works again.
import { spawn, type ChildProcess } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { basename, join } from "node:path";
import { expect, test, type Page, type WebSocket } from "@playwright/test";
import { startProxy, type ProxyHandle } from "../packages/cli/src/proxy/index";
// @ts-expect-error the compat harness is plain .mjs with no declarations
import { acquireLock, prepareLockfileFixture } from "../scripts/compat/lib/prepare.mjs";
import { isUp, isWindows, killTree, product, removeDir } from "./helpers";

const FIXTURE = "webpack-babel-react18";

let tmp = "";
let devPort = 0;
let server: ChildProcess | undefined;
let serverLog = "";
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

/** Start the copy's webpack-dev-server on `devPort` (its own `npm run dev` command, flags for the port only) and wait until it answers. */
async function startDevServer(): Promise<void> {
  const bin = join(tmp, "node_modules", "webpack-cli", "bin", "cli.js");
  const child = spawn(process.execPath, [bin, "serve", "--mode", "development", "--host", "127.0.0.1", "--port", String(devPort)], {
    cwd: tmp,
    env: { ...process.env, NO_COLOR: "1", FORCE_COLOR: "0" },
    stdio: ["ignore", "pipe", "pipe"],
    detached: !isWindows,
    windowsHide: true,
  });
  server = child;
  child.stdout!.on("data", (b: Buffer) => (serverLog += b.toString()));
  child.stderr!.on("data", (b: Buffer) => (serverLog += b.toString()));
  const deadline = Date.now() + 120_000;
  while (!(await isUp(`http://127.0.0.1:${devPort}/`)) || !/compiled successfully/.test(serverLog)) {
    if (child.exitCode !== null) throw new Error(`webpack-dev-server exited (code ${child.exitCode}):\n${serverLog}`);
    if (Date.now() > deadline) throw new Error(`webpack-dev-server did not start in 120s:\n${serverLog}`);
    await new Promise((r) => setTimeout(r, 250));
  }
}

test.beforeAll(async () => {
  test.setTimeout(300_000);
  const fixture = join(product, "scripts", "compat", "test", "fixtures", FIXTURE);
  // The fixture's own packages, from the compat harness's cache (installed there if this lockfile never was).
  const release = (await acquireLock()) as () => Promise<void> | void;
  let modules: string;
  try {
    modules = join((prepareLockfileFixture(fixture, FIXTURE) as { workDir: string }).workDir, "node_modules");
  } finally {
    await release();
  }
  tmp = mkdtempSync(join(product, "examples", ".e2e-proxy-webpack-hmr-"));
  cpSync(fixture, tmp, { recursive: true, filter: (src) => !["node_modules", "dist", "compat.json"].includes(basename(src)) });
  symlinkSync(modules, join(tmp, "node_modules"), "dir");
  devPort = await freePort();
  await startDevServer();
  proxy = await startProxy({ target: `http://127.0.0.1:${devPort}`, root: tmp });
});

test.afterAll(async () => {
  await proxy?.close();
  if (server) await killTree(server);
  if (tmp) await removeDir(tmp);
  expect(tmp && existsSync(tmp), `temp dir ${tmp} should be removed`).toBeFalsy();
});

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

/**
 * In every document the page loads (an init script, so it runs before the app's and the proxy's scripts): watch
 * webpack-dev-server's client from inside the page, where its socket messages and its HMR log lines arrive in the
 * order the client handles them. `hotClientSettled` is true once the newest `/ws` socket is open, its `ok` (or
 * `still-ok`) has been handled, and no hot check that the client started is still running. After a dev-server
 * restart the client either finds its build current (settled at once) or starts a check
 * ("[HMR] Checking for updates on the server...") that ends in "[HMR] App is up to date." or in a full reload,
 * whose new document starts again from not settled. This replaces a 3 s "no navigation" wall-clock window (#1701).
 */
async function trackHotClient(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const state = { socket: undefined as InstanceType<typeof globalThis.WebSocket> | undefined, okHandled: false, checks: 0, checksDone: 0 };
    (window as unknown as { __inspaHotClient?: () => boolean }).__inspaHotClient = () =>
      state.socket?.readyState === WebSocket.OPEN && state.okHandled && state.checks === state.checksDone;
    const Native = window.WebSocket;
    class Watched extends Native {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(url, protocols);
        if (new URL(this.url).pathname !== "/ws") return;
        state.socket = this;
        state.okHandled = false;
        // Registered before the client sets `onmessage`, so it runs first; the timeout runs after the client's
        // handler, which is when a non-current build has already logged its "Checking for updates".
        this.addEventListener("message", (event: MessageEvent) => {
          let type: unknown;
          try {
            type = (JSON.parse(String(event.data)) as { type?: unknown }).type;
          } catch {
            return;
          }
          if (type === "ok" || type === "still-ok") setTimeout(() => state.socket === this && (state.okHandled = true));
        });
      }
    }
    window.WebSocket = Watched;
    for (const level of ["log", "info", "warn"] as const) {
      const original = console[level];
      console[level] = function (this: Console, ...args: unknown[]) {
        const text = args.map(String).join(" ");
        if (text.includes("[HMR] Checking for updates on the server")) state.checks++;
        else if (text.includes("[HMR] App is up to date") || text.includes("[HMR] Update failed")) state.checksDone++;
        return original.apply(this, args);
      };
    }
  });
}

const hotClientSettled = (page: Page) =>
  page.evaluate(() => (window as unknown as { __inspaHotClient?: () => boolean }).__inspaHotClient?.() ?? false).catch(() => false);

const markerOf = (page: Page) => page.evaluate(() => (window as unknown as { __hmrMarker?: string }).__hmrMarker);

test("webpack-dev-server behind the proxy: the hot-reload socket goes through the proxy, also after a dev-server restart", async ({ page }) => {
  test.setTimeout(240_000);
  const base = proxy!.url;
  const proxyHost = new URL(base).host;
  const file = join(tmp, "src", "ProjectDetail.tsx");
  const original = readFileSync(file, "utf8");
  expect(original, "the fixture's ProjectDetail.tsx has <dt>Owner</dt>").toContain("<dt>Owner</dt>");
  const setTerm = (text: string) => writeFileSync(file, original.replace("<dt>Owner</dt>", `<dt>${text}</dt>`));
  const term = (text: string) => page.locator("dt", { hasText: new RegExp(`^${text}$`) });

  const sockets = watchSockets(page);
  await trackHotClient(page);
  let loads = 0;
  page.on("load", () => loads++);

  await page.goto(base);
  await expect(term("Owner")).toBeVisible({ timeout: 60_000 });

  // The client computed `ws://127.0.0.1:<dev port>/ws`; the page opened it on the proxy. The first page can still
  // reload or reconnect once while the dev server's first builds settle (a second socket then carries the updates):
  // wait for the client in the current document to settle and take its socket, not simply the first one.
  await expect.poll(() => hotClientSettled(page), { timeout: 60_000, message: "hot client connected and settled" }).toBe(true);
  const hmr = [...sockets].reverse().find((ws) => !ws.isClosed())!;
  expect(hmr, "an open hot-reload socket").toBeTruthy();
  expect(new URL(hmr.url()).host).toBe(proxyHost);
  expect(new URL(hmr.url()).pathname).toBe("/ws");
  expect(sockets.filter((ws) => new URL(ws.url()).port === String(devPort))).toEqual([]);
  const frames: string[] = [];
  hmr.on("framereceived", (f) => frames.push(String(f.payload)));

  await test.step("a source edit updates the DOM without a page load, over the proxied socket", async () => {
    const marker = await plant(page, "typed before the edit");
    const loadsBefore = loads;
    setTerm("Owner name");
    await expect(term("Owner name")).toBeVisible({ timeout: 30_000 });
    expect(await markerOf(page)).toBe(marker);
    await expect(page.getByLabel("HMR probe")).toHaveValue("typed before the edit");
    expect(loads).toBe(loadsBefore);
    // webpack-dev-server announces each build on the socket: `{"type":"hash",...}` then `ok`.
    expect(frames.some((f) => f.includes('"type":"hash"'))).toBe(true);
    expect(hmr.isClosed()).toBe(false);
  });

  await test.step("the dev server stops: the proxied socket closes", async () => {
    const closed = hmr.isClosed() ? Promise.resolve() : hmr.waitForEvent("close", { timeout: 30_000 });
    await killTree(server!);
    await closed;
  });

  await test.step("the dev server is back: the client reconnects through the proxy and hot reload works again", async () => {
    const socketsBefore = sockets.length;
    serverLog = "";
    await startDevServer();
    // The client retries with a backoff. Once connected it checks the new build, which webpack-dev-server
    // usually cannot apply as a hot update after a restart ("Cannot find update. Need to do a full reload!"):
    // the page reloads. Wait for a socket opened since the restart and for the client in the current document
    // to have handled its `ok` with no check (and so no reload) still pending.
    await expect
      .poll(async () => sockets.slice(socketsBefore).some((ws) => !ws.isClosed()) && (await hotClientSettled(page)), {
        timeout: 90_000,
        message: "reconnected and settled",
      })
      .toBe(true);
    await page.waitForLoadState("load");
    for (const ws of sockets.slice(socketsBefore)) expect(new URL(ws.url()).host).toBe(proxyHost);
    await expect(term("Owner name")).toBeVisible({ timeout: 60_000 });

    const marker = await plant(page, "typed after the restart");
    const loadsBefore = loads;
    setTerm("Owner again");
    await expect(term("Owner again")).toBeVisible({ timeout: 30_000 });
    expect(await markerOf(page)).toBe(marker);
    await expect(page.getByLabel("HMR probe")).toHaveValue("typed after the restart");
    expect(loads).toBe(loadsBefore);
    for (const ws of sockets) expect(new URL(ws.url()).port).not.toBe(String(devPort));
  });
});
