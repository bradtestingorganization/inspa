/**
 * How `inspa` chooses between the build plugin and the local proxy (#1424), and that a proxied
 * run puts a proxy in front of the app and of every dev server it starts, and closes them all.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http, { type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  chooseAppProxy,
  clearsCrashOnFileChange,
  openApp,
  pluginConfigured,
  proxyObstacle,
  servesComponentHarness,
  stripComments,
  type OpenedApp,
} from "./app-proxy.js";
import { parseArgs, UsageError } from "./args.js";
import { serializeFixturesFile } from "@inspa/core";
import { CLIENT_PATH, FIXTURE_HEADER, SCRIPT_TAG } from "./proxy/index.js";

const PAGE = "<!doctype html><html><head><title>app</title></head><body><div id=root></div></body></html>";
const WITH_PLUGIN = `import react from "@vitejs/plugin-react";\nimport inspa from "@inspa/vite-plugin";\nexport default { plugins: [react(), inspa()] };\n`;
const WITHOUT_PLUGIN = `import react from "@vitejs/plugin-react";\nexport default { plugins: [react()] };\n`;

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

function project(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "inspa-app-proxy-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  return dir;
}

/** A stand-in for the built overlay modules. */
function overlayDir(): string {
  const dir = project({});
  mkdirSync(join(dir, "overlay"));
  writeFileSync(join(dir, "overlay", "client.js"), "export function installOverlay() {}\n");
  writeFileSync(join(dir, "overlay", "client.bundle.js"), "export function installOverlay() {}\n");
  return join(dir, "overlay");
}

/** A dev server stand-in that answers every GET with `html`. */
async function fakeDevServer(html = PAGE): Promise<{ url: string; server: Server; stop: () => Promise<void> }> {
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(html);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  let stopped: Promise<void> | undefined;
  const stop = () =>
    (stopped ??= new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    }));
  cleanups.push(stop);
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, server, stop };
}

async function opened(options: Parameters<typeof openApp>[0]): Promise<OpenedApp> {
  const app = await openApp(options);
  cleanups.push(() => app.close());
  return app;
}

const get = async (url: string) => (await fetch(url)).text();
const reachable = (url: string) =>
  fetch(url).then(
    () => true,
    () => false,
  );

describe("choosing between the plugin and the proxy", () => {
  it("opens a project that has the plugin directly, and one without it through the proxy", () => {
    expect(chooseAppProxy(project({ "vite.config.ts": WITH_PLUGIN }), undefined)).toEqual({ proxy: false, because: "plugin" });
    expect(chooseAppProxy(project({ "vite.config.ts": WITHOUT_PLUGIN }), undefined)).toEqual({ proxy: true, because: "default" });
  });

  it("lets either flag win over what the config says", () => {
    const withPlugin = project({ "vite.config.ts": WITH_PLUGIN });
    const without = project({ "vite.config.ts": WITHOUT_PLUGIN });
    expect(chooseAppProxy(withPlugin, true)).toEqual({ proxy: true, because: "flag" });
    expect(chooseAppProxy(without, false)).toEqual({ proxy: false, because: "flag" });
  });

  it("finds the plugin in CommonJS and Next configs, and ignores one that is commented out", () => {
    expect(pluginConfigured(project({ "vite.config.cjs": `const inspa = require('@inspa/vite-plugin');\nmodule.exports = { plugins: [inspa()] };\n` }))).toBe(
      true,
    );
    expect(pluginConfigured(project({ "next.config.mjs": `import withInspa from "@inspa/next";\nexport default withInspa({});\n` }))).toBe(true);
    expect(pluginConfigured(project({ "next.config.mjs": `export default {};\n` }))).toBe(false);
    expect(
      pluginConfigured(
        project({ "vite.config.ts": `// import inspa from "@inspa/vite-plugin";\n/* import x from "@inspa/vite-plugin"; */\n${WITHOUT_PLUGIN}` }),
      ),
    ).toBe(false);
    expect(pluginConfigured(project({}))).toBe(false);
  });

  it("says the app serves the component harness only with the Vite plugin and no proxy (#1887)", () => {
    const withPlugin = project({ "vite.config.ts": WITH_PLUGIN });
    // The plugin serves /__inspa/component; the proxy answers every /__inspa/ URL itself, so behind it there is none.
    expect(servesComponentHarness(withPlugin, false)).toBe(true);
    expect(servesComponentHarness(withPlugin, true)).toBe(false);
    // A Vite app with no plugin (the zero-config default), a Next app (#1219) and a folder with no config: none.
    expect(servesComponentHarness(project({ "vite.config.ts": WITHOUT_PLUGIN }), false)).toBe(false);
    expect(servesComponentHarness(project({ "next.config.mjs": `import withInspa from "@inspa/next";\nexport default withInspa({});\n` }), false)).toBe(false);
    expect(servesComponentHarness(project({ "index.html": PAGE }), false)).toBe(false);
  });

  it("clears a crash on a file change only with a plugin's overlay and no proxy (FR-8, #950)", () => {
    const vite = project({ "vite.config.ts": WITHOUT_PLUGIN });
    const next = project({ "next.config.mjs": `import withInspa from "@inspa/next";\nexport default withInspa({});\n` });
    const bareNext = project({ "next.config.mjs": `export default {};\n` });
    // Vite as before (#442), and now Next with @inspa/next, whose overlay fires inspa:hot-update on Fast Refresh.
    expect(clearsCrashOnFileChange(vite, false)).toBe(true);
    expect(clearsCrashOnFileChange(next, false)).toBe(true);
    // Behind the proxy the dev server's socket clears it; a Next app without the plugin has no overlay to post again.
    expect(clearsCrashOnFileChange(vite, true)).toBe(false);
    expect(clearsCrashOnFileChange(next, true)).toBe(false);
    expect(clearsCrashOnFileChange(bareNext, false)).toBe(false);
    expect(clearsCrashOnFileChange(project({}), false)).toBe(false);
  });

  it("keeps URLs in strings when it strips comments", () => {
    expect(stripComments(`const a = "http://localhost:5173"; // note\n`)).toContain(`"http://localhost:5173"`);
    expect(stripComments(`const a = 1; // note\n`)).not.toContain("note");
  });

  it("parses --proxy and --no-proxy, and refuses them on subcommands", () => {
    expect(parseArgs([]).proxy).toBeUndefined();
    expect(parseArgs(["--proxy"]).proxy).toBe(true);
    expect(parseArgs(["--no-proxy"]).proxy).toBe(false);
    expect(() => parseArgs(["doctor", "--no-proxy"])).toThrow(UsageError);
  });
});

describe("openApp", () => {
  it("returns the dev server's own URL, and no starter, for a project with the plugin", async () => {
    const dev = await fakeDevServer();
    const out: string[] = [];
    const app = await opened({ cwd: project({ "vite.config.ts": WITH_PLUGIN }), devUrl: dev.url, out: (t) => out.push(t), overlayDir: overlayDir() });
    expect(app).toMatchObject({ url: dev.url, proxied: false });
    expect(app.startDevServer).toBeUndefined();
    expect(out).toEqual([]);
  });

  it("--no-proxy opens a plugin-free project directly", async () => {
    const dev = await fakeDevServer();
    const app = await opened({ cwd: project({ "vite.config.ts": WITHOUT_PLUGIN }), devUrl: dev.url, proxy: false, out: () => {}, overlayDir: overlayDir() });
    expect(app).toMatchObject({ url: dev.url, proxied: false });
  });

  it("puts a proxy that injects the overlay in front of a plugin-free project, and closes it", async () => {
    const dev = await fakeDevServer();
    const cwd = project({ "vite.config.ts": WITHOUT_PLUGIN });
    const out: string[] = [];
    const app = await opened({ cwd, devUrl: dev.url, out: (t) => out.push(t), overlayDir: overlayDir() });
    expect(app.proxied).toBe(true);
    expect(new URL(app.url).origin).not.toBe(dev.url);
    expect((await get(app.url)).replace(/ nonce="[^"]*"/g, "")).toContain(SCRIPT_TAG);
    expect(await get(new URL(CLIENT_PATH, app.url).href)).toContain(JSON.stringify(cwd.replace(/\\/g, "/")));
    expect(out.join("")).toContain("--no-proxy");
    await app.close();
    expect(await reachable(app.url)).toBe(false);
    expect(await reachable(dev.url)).toBe(true);
    await app.close(); // twice is fine
  });

  it("--proxy on a project with the plugin still shows one overlay: the page is left as it is", async () => {
    const page = PAGE.replace("<head>", `<head><script type="module" src="/@inspa/client"></script>`);
    const dev = await fakeDevServer(page);
    const app = await opened({ cwd: project({ "vite.config.ts": WITH_PLUGIN }), devUrl: dev.url, proxy: true, out: () => {}, overlayDir: overlayDir() });
    expect(app.proxied).toBe(true);
    expect(await get(app.url)).toBe(page);
  });

  it("keeps the path of an attached URL", async () => {
    const dev = await fakeDevServer();
    const app = await opened({ cwd: project({ "vite.config.ts": WITHOUT_PLUGIN }), devUrl: `${dev.url}/app?x=1`, out: () => {}, overlayDir: overlayDir() });
    const url = new URL(app.url);
    expect(url.pathname + url.search).toBe("/app?x=1");
  });

  it("gives each dev server it starts its own proxy, with that server's folder as the root", async () => {
    const dev = await fakeDevServer();
    const variant = await fakeDevServer(PAGE.replace("app", "variant"));
    const cwd = project({ "vite.config.ts": WITHOUT_PLUGIN });
    const worktree = project({ "vite.config.ts": WITHOUT_PLUGIN });
    const app = await opened({
      cwd,
      devUrl: dev.url,
      out: () => {},
      overlayDir: overlayDir(),
      startDevServer: async () => ({ url: variant.url, stop: variant.stop }),
    });
    const started = await app.startDevServer!({ cwd: worktree, port: 0 });
    expect(started.url).not.toBe(variant.url);
    expect(started.url).not.toBe(app.url);
    const html = await get(started.url);
    expect(html).toContain("variant");
    expect(html.replace(/ nonce="[^"]*"/g, "")).toContain(SCRIPT_TAG);
    expect(await get(new URL(CLIENT_PATH, started.url).href)).toContain(JSON.stringify(worktree.replace(/\\/g, "/")));

    await started.stop();
    expect(await reachable(started.url)).toBe(false);
    expect(await reachable(variant.url)).toBe(false);
    expect(await reachable(app.url)).toBe(true);

    // A server nobody stopped: close() takes its proxy down too.
    const other = await fakeDevServer();
    const app2 = await opened({
      cwd,
      devUrl: dev.url,
      out: () => {},
      overlayDir: overlayDir(),
      startDevServer: async () => ({ url: other.url, stop: other.stop }),
    });
    const left = await app2.startDevServer!({ cwd: worktree, port: 0 });
    await app2.close();
    expect(await reachable(left.url)).toBe(false);
  });

  it("the clone's own dev server beside a preview shares the app proxy's fixtures; option servers never do (#851)", async () => {
    // A dev server whose API answers JSON, as the clone's would through its own /api.
    const api = (name: string) =>
      http.createServer((req, res) => {
        if (req.url?.startsWith("/api/")) {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ from: name, url: req.url }));
          return;
        }
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(PAGE);
      });
    const listen = async (server: Server): Promise<{ url: string; stop: () => Promise<void> }> => {
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      let stopped: Promise<void> | undefined;
      const stop = () =>
        (stopped ??= new Promise<void>((resolve) => {
          server.close(() => resolve());
          server.closeAllConnections();
        }));
      cleanups.push(stop);
      return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, stop };
    };
    const preview = await listen(api("preview"));
    const local = await listen(api("local"));
    const option = await listen(api("option"));
    const cwd = project({ "vite.config.ts": WITHOUT_PLUGIN });
    mkdirSync(join(cwd, "inspa", "fixtures"), { recursive: true });
    const fixture = {
      method: "GET",
      urlPattern: "/api/me",
      status: 200,
      headers: { "content-type": "application/json" },
      body: { from: "fixture" },
      recordedAt: "2026-12-10T00:00:00.000Z",
      from: "https://preview.example.dev",
    };
    writeFileSync(join(cwd, "inspa", "fixtures", "default.json"), serializeFixturesFile("default", [fixture]));
    const servers = [local, option];
    const app = await opened({
      cwd,
      devUrl: preview.url,
      out: () => {},
      overlayDir: overlayDir(),
      fixtures: { mode: "replay" },
      startDevServer: async () => {
        const next = servers.shift()!;
        return { url: next.url, stop: next.stop };
      },
    });
    const localServer = await app.startLocalDevServer!({ cwd, port: 0 });
    const optionServer = await app.startDevServer!({ cwd, port: 0 });
    const ask = async (base: string, path: string) => {
      const res = await fetch(new URL(path, base));
      return { fixture: res.headers.get(FIXTURE_HEADER), body: (await res.json()) as { from: string } };
    };

    // replay (--fixtures replay): the preview's proxy and the local server's answer from the fixture; an option's never.
    expect(await ask(app.url, "/api/me")).toEqual({ fixture: "default", body: { from: "fixture" } });
    expect(await ask(localServer.url, "/api/me")).toEqual({ fixture: "default", body: { from: "fixture" } });
    expect(await ask(optionServer.url, "/api/me")).toEqual({ fixture: null, body: { from: "option", url: "/api/me" } });

    // One store: a mode switch through the app's fixtures (what /api/fixtures/mode calls) reaches the local server too.
    app.fixtures!.setMode("off");
    expect(await ask(localServer.url, "/api/me")).toEqual({ fixture: null, body: { from: "local", url: "/api/me" } });

    // record: the local server's API answers land in the same file; an option server's don't.
    app.fixtures!.setMode("record");
    expect((await ask(localServer.url, "/api/invoices?b=2&a=1")).body.from).toBe("local");
    await expect.poll(() => app.fixtures!.list().map((f) => f.urlPattern)).toContain("/api/invoices?a=1&b=2");
    await ask(optionServer.url, "/api/options");
    expect(app.fixtures!.list().map((f) => f.urlPattern)).not.toContain("/api/options");

    // fallback: with the local dev server gone, the fixtures answer.
    app.fixtures!.setMode("fallback");
    await local.stop();
    expect(await ask(localServer.url, "/api/me")).toEqual({ fixture: "default", body: { from: "fixture" } });
    expect(await ask(localServer.url, "/api/invoices?a=1&b=2")).toEqual({ fixture: "default", body: { from: "local", url: "/api/invoices?b=2&a=1" } });
  });

  it("falls back to the direct URL, saying why, when the proxy can't serve the app; --proxy makes that an error", async () => {
    const cwd = project({ "vite.config.ts": WITHOUT_PLUGIN });
    const out: string[] = [];
    const ftp = await opened({ cwd, devUrl: "ftp://localhost:5173", out: (t) => out.push(t), overlayDir: overlayDir() });
    expect(ftp).toMatchObject({ url: "ftp://localhost:5173", proxied: false });
    expect(out.join("")).toContain("http:");
    // #851: an https URL (a deployed preview) is not a fallback any more: it goes through the proxy.
    const https = await opened({ cwd, devUrl: "https://localhost:5173", out: () => {}, overlayDir: overlayDir() });
    expect(https.proxied).toBe(true);
    const dev = await fakeDevServer();
    const unbuilt = await opened({ cwd, devUrl: dev.url, out: (t) => out.push(t), overlayDir: join(cwd, "missing") });
    expect(unbuilt.proxied).toBe(false);
    await expect(openApp({ cwd, devUrl: "ftp://localhost:5173", proxy: true, out: () => {}, overlayDir: overlayDir() })).rejects.toThrow(/--proxy/);
    expect(proxyObstacle(dev.url, overlayDir())).toBeUndefined();
    // #51: an overlay build without client.bundle.js is not built (the browser runs only the bundle).
    const unbundled = overlayDir();
    rmSync(join(unbundled, "client.bundle.js"));
    expect(proxyObstacle(dev.url, unbundled)).toContain("client.bundle.js");
  });
});
