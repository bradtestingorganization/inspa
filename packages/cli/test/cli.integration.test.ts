import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { run, start, startInspaServer, type CliIO, type Session } from "../src/index.js";
import { defaultOverlayDir } from "../src/proxy/index.js";

const fixtures = fileURLToPath(new URL("./fixtures/", import.meta.url));
// Each test file run gets its own copy of fake-app, so its .inspa/lock never
// collides with another vitest run in the same checkout (#320).
const fakeApp = mkdtempSync(join(tmpdir(), "inspa-fake-app-"));
cpSync(join(fixtures, "fake-app"), fakeApp, { recursive: true });
afterAll(() => rmSync(fakeApp, { recursive: true, force: true }));
const fakeUi = join(fixtures, "fake-ui");

function io() {
  const log = { out: "", err: "" };
  const sink: CliIO = { out: (t) => (log.out += t), err: (t) => (log.err += t) };
  return { log, sink };
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitDead(pid: number, ms = 5000): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (!alive(pid)) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
  return !alive(pid);
}

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

function listenServer(handler: Parameters<typeof createServer>[1]): Promise<Server> {
  const s = createServer(handler);
  return new Promise((ok) => s.listen(0, "127.0.0.1", () => ok(s)));
}

function closeServer(s: Server) {
  return new Promise<void>((ok) => s.close(() => ok()));
}

describe("inspa start: attach with --url", () => {
  it("serves the UI, /api/health and /api/config without spawning anything", async () => {
    const { log, sink } = io();
    const opened: string[] = [];
    const session = await start(
      {
        cwd: fakeApp,
        uiDir: fakeUi,
        url: "http://localhost:5999/",
        port: 0,
        open: true,
        help: false,
        version: false,
        proxy: false,
        openBrowser: (u) => opened.push(u),
      },
      sink,
    );
    cleanups.push(session.stop);
    expect(session.dev).toBeUndefined();
    expect(log.out).toContain(`Inspa is running at ${session.url}`);
    expect(opened).toEqual([session.url]);

    expect(await (await fetch(new URL("/api/health", session.url))).json()).toEqual({ ok: true, appUrl: "http://localhost:5999/" });
    expect(await (await fetch(new URL("/api/config", session.url))).json()).toMatchObject({ appUrl: "http://localhost:5999/", edit: true });
    const html = await fetch(session.url);
    expect(html.headers.get("content-type")).toContain("text/html");
    expect(await html.text()).toContain("Fake Inspa UI");
    const js = await fetch(new URL("/app.js", session.url));
    expect(js.headers.get("content-type")).toContain("javascript");
    expect((await fetch(new URL("/some/spa/route", session.url))).status).toBe(200);
    expect((await fetch(new URL("/missing.js", session.url))).status).toBe(404);
    expect((await fetch(new URL("/api/nope", session.url))).status).toBe(404);
  });

  it("does not open the browser with --no-open", async () => {
    const opened: string[] = [];
    const session = await start(
      {
        cwd: fakeApp,
        uiDir: fakeUi,
        url: "http://localhost:5999/",
        port: 0,
        open: false,
        help: false,
        version: false,
        proxy: false,
        openBrowser: (u) => opened.push(u),
      },
      io().sink,
    );
    cleanups.push(session.stop);
    expect(opened).toEqual([]);
  });
});

// The proxy serves the overlay modules `npm run build` copies into the CLI's dist/; without them `start()` opens the app directly.
const overlayBuilt = existsSync(join(defaultOverlayDir(), "client.js"));

describe("inspa start: through the proxy by default (#1424)", () => {
  it.skipIf(!overlayBuilt)("gives the UI the proxy's URL for a project without the plugin, and closes the proxy on stop", async () => {
    const page = "<!doctype html><html><head></head><body>fake app</body></html>";
    const dev = await listenServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "text/html" });
      res.end(page);
    });
    cleanups.push(() => closeServer(dev));
    const devUrl = `http://127.0.0.1:${(dev.address() as AddressInfo).port}/`;
    const { log, sink } = io();
    const session = await start({ cwd: fakeApp, uiDir: fakeUi, url: devUrl, port: 0, open: false, help: false, version: false }, sink);
    cleanups.push(() => session.stop());

    expect(session.appUrl).not.toBe(devUrl);
    expect(log.out).toContain(`through the Inspa proxy at ${session.appUrl.replace(/\/$/, "")}`);
    expect((await (await fetch(new URL("/api/config", session.url))).json()).appUrl).toBe(session.appUrl);
    const html = await (await fetch(session.appUrl)).text();
    expect(html).toContain("fake app");
    expect(html).toContain("<script");

    await session.stop();
    await expect(fetch(session.appUrl)).rejects.toThrow();
    expect((await fetch(devUrl)).status).toBe(200); // an attached dev server is left running
  });
});

describe("inspa start: one session per project", () => {
  const lockPath = join(fakeApp, ".inspa", "lock");
  afterEach(() => rmSync(lockPath, { force: true }));

  it("holds .inspa/lock (pid + port + url) while running and removes it on stop", async () => {
    const session = await start(
      { cwd: fakeApp, uiDir: fakeUi, url: "http://localhost:5999/", port: 0, open: false, help: false, version: false, proxy: false },
      io().sink,
    );
    const lock = JSON.parse(readFileSync(lockPath, "utf8"));
    expect(lock).toMatchObject({ pid: process.pid, port: session.inspa.port, url: session.url });
    await session.stop();
    expect(existsSync(lockPath)).toBe(false);
  });

  it("refuses to start while another live inspa holds the lock, pointing at it", async () => {
    mkdirSync(join(fakeApp, ".inspa"), { recursive: true });
    // Our parent process is alive and isn't us: it stands in for the first `inspa`.
    writeFileSync(lockPath, JSON.stringify({ pid: process.ppid, port: 4400, url: "http://127.0.0.1:4400/", startedAt: "x" }));
    const err = await start(
      { cwd: fakeApp, uiDir: fakeUi, url: "http://localhost:5999/", port: 0, open: false, help: false, version: false, proxy: false },
      io().sink,
    ).catch((e: unknown) => e);
    expect(String(err)).toMatch(new RegExp(`already running for .*pid ${process.ppid}, http://127\\.0\\.0\\.1:4400/`));
    expect(JSON.parse(readFileSync(lockPath, "utf8")).pid).toBe(process.ppid); // untouched
  });

  it("takes over a stale lock left by a dead process", async () => {
    mkdirSync(join(fakeApp, ".inspa"), { recursive: true });
    writeFileSync(lockPath, JSON.stringify({ pid: 2 ** 31 - 2, startedAt: "x" }));
    const session = await start(
      { cwd: fakeApp, uiDir: fakeUi, url: "http://localhost:5999/", port: 0, open: false, help: false, version: false, proxy: false },
      io().sink,
    );
    expect(JSON.parse(readFileSync(lockPath, "utf8")).pid).toBe(process.pid);
    await session.stop();
  });
});

describe("inspa start: spawn npm run dev", () => {
  it("parses the Vite Local: URL, and kills the dev server on stop", async () => {
    const dir = mkdtempSync(join(tmpdir(), "inspa-cli-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const pidFile = join(dir, "pid");
    process.env.FAKE_DEV_PID_FILE = pidFile;
    cleanups.push(() => void delete process.env.FAKE_DEV_PID_FILE);

    const { log, sink } = io();
    let session: Session | undefined = await start(
      { cwd: fakeApp, uiDir: fakeUi, port: 0, open: false, help: false, version: false, proxy: false, devTimeoutMs: 20_000 },
      sink,
    );
    cleanups.push(() => session?.stop());
    expect(session.appUrl).toMatch(/^http:\/\/localhost:\d+\/$/);
    expect(log.out).toContain("Starting your dev server (npm run dev)...");
    expect(log.out).toContain(`Dev server running at ${session.appUrl}`);
    expect(session.devServer).toBe("started");
    // The parsed URL is the fake dev server's real address.
    const appPort = new URL(session.appUrl).port;
    expect(await (await fetch(`http://127.0.0.1:${appPort}/`)).text()).toContain("fake app");
    expect((await (await fetch(new URL("/api/config", session.url))).json()).appUrl).toBe(session.appUrl);

    const devPid = Number(readFileSync(pidFile, "utf8"));
    expect(alive(devPid)).toBe(true);
    await session.stop();
    session = undefined;
    expect(await waitDead(devPid)).toBe(true);
  }, 30_000);

  it("reports a dev server that exits before printing a URL", async () => {
    const { spawnDevServer } = await import("../src/devserver.js");
    await expect(spawnDevServer({ cwd: fakeApp, script: "dev-crash", timeoutMs: 20_000 })).rejects.toThrow(
      /exited \(code \d+\) before printing a "Local:" URL/,
    );
  }, 30_000);
});

describe("inspa start: attach to a dev server that is already running", () => {
  it("names its URL, starts nothing, and leaves it running after stop", async () => {
    const { createServer } = await import("node:http");
    const mine = createServer((_req, res) => res.writeHead(200, { "content-type": "text/html" }).end("<h1>already running</h1>"));
    await new Promise<void>((resolve) => mine.listen(0, "127.0.0.1", resolve));
    cleanups.push(() => new Promise<void>((resolve) => void mine.close(() => resolve())));
    const url = `http://127.0.0.1:${(mine.address() as { port: number }).port}`;

    const { log, sink } = io();
    const session = await start(
      {
        cwd: fakeApp,
        uiDir: fakeUi,
        port: 0,
        open: false,
        help: false,
        version: false,
        proxy: false,
        devServer: {
          find: async () => ({
            server: {
              kind: "attached",
              owned: false,
              url,
              host: "127.0.0.1",
              port: Number(new URL(url).port),
              pid: process.pid,
              verifiedBy: "cwd",
              reason: "test",
              stop: async () => undefined,
            },
            reason: "test",
            checked: [],
          }),
          start: async () => {
            throw new Error("a second dev server must not be started");
          },
        },
      },
      sink,
    );
    cleanups.push(() => session.stop());
    expect(session.devServer).toBe("attached");
    expect(session.dev).toBeUndefined();
    expect(session.appUrl).toBe(url + "/");
    expect(log.out).toContain(`Attaching to your dev server at ${url}/`);
    expect(log.out).not.toContain("Starting your dev server");
    await session.stop();
    expect(await (await fetch(url)).text()).toContain("already running");
  }, 30_000);
});

describe("inspa --help", () => {
  it("does not say a vite.config is required", async () => {
    const { HELP } = await import("../src/index.js");
    expect(HELP).not.toMatch(/vite\.config\.\*|the one with|next\.config/);
    expect(HELP).toContain("Opening a project attaches to your dev server when it is already running");
  });
});

describe("inspa run: friendly errors", () => {
  it("explains a folder it cannot place: what it looked for, and how to pass --url", async () => {
    const dir = mkdtempSync(join(tmpdir(), "inspa-novite-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const { log, sink } = io();
    expect(await run(["canvas", "--no-open"], sink, dir)).toBe(1);
    expect(log.err).toContain(`inspa: Inspa can't tell what kind of app is in ${dir} (no package.json in ${dir}).`);
    expect(log.err).toContain("It looked for a package.json that depends on Vite, Next.js");
    expect(log.err).toContain("inspa --url http://localhost:3000");
    expect(log.err).not.toContain("No vite.config found");
  });

  it("--url wins in a folder it cannot place: it gets past detection", async () => {
    const dir = mkdtempSync(join(tmpdir(), "inspa-novite-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const noUi = mkdtempSync(join(tmpdir(), "inspa-noui-"));
    cleanups.push(() => rmSync(noUi, { recursive: true, force: true }));
    process.env.INSPA_UI_DIR = noUi;
    cleanups.push(() => void delete process.env.INSPA_UI_DIR);
    const { log, sink } = io();
    // Past detection, it stops at the (deliberately) missing UI build.
    expect(await run(["canvas", "--no-open", "--url", "http://localhost:3000"], sink, dir)).toBe(1);
    expect(log.err).not.toContain("can't tell what kind of app");
    expect(log.err).toContain("Run `npm run build` in the Inspa folder first.");
  });

  it("accepts a Next 16 app and says what the support matrix says about Turbopack (#1532)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "inspa-next-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    writeFileSync(join(dir, "next.config.mjs"), "export default {};\n");
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({ scripts: { dev: "next dev" }, dependencies: { next: "16.0.0", react: "19.2.0", "react-dom": "19.2.0" } }),
    );
    mkdirSync(join(dir, "app"));
    const noUi = mkdtempSync(join(tmpdir(), "inspa-noui-"));
    cleanups.push(() => rmSync(noUi, { recursive: true, force: true }));
    process.env.INSPA_UI_DIR = noUi;
    cleanups.push(() => void delete process.env.INSPA_UI_DIR);
    const { log, sink } = io();
    // Past framework detection, it stops at the (deliberately) missing UI build.
    expect(await run(["canvas", "--no-open", "--url", "http://localhost:3000"], sink, dir)).toBe(1);
    const { supportSentence } = await import("../src/support-note.js");
    const said = supportSentence({ framework: "next", vite: null, next: { router: "app", turbopack: true } }, "19", false);
    expect(said).toMatch(/^Next\.js, App Router, Turbopack, React 19, without a build plugin: partly supported \(#950\)/);
    expect(log.out).toContain(said);
    expect(log.out).not.toContain("in preview");
    expect(log.out).not.toMatch(/needs `withInspa`|vite\.config/);
    expect(log.err).not.toContain("No vite.config found");
    expect(log.err).toContain("Run `npm run build` in the Inspa folder first.");
  });

  it("explains a missing UI build", async () => {
    const dir = mkdtempSync(join(tmpdir(), "inspa-noui-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    process.env.INSPA_UI_DIR = dir;
    cleanups.push(() => void delete process.env.INSPA_UI_DIR);
    const { log, sink } = io();
    expect(await run(["canvas", "--no-open", "--url", "http://localhost:5173"], sink, fakeApp)).toBe(1);
    expect(log.err).toContain("Run `npm run build` in the Inspa folder first.");
  });

  it("runs until SIGINT, then stops cleanly", async () => {
    process.env.INSPA_UI_DIR = fakeUi;
    cleanups.push(() => void delete process.env.INSPA_UI_DIR);
    const { log, sink } = io();
    let settled: number | undefined;
    const done = run(["canvas", "--no-open", "--url", "http://localhost:5173", "--port", "0"], sink, fakeApp).then((code) => (settled = code));
    while (!log.out.includes("Inspa is running at")) {
      // Fail fast if run() gave up (e.g. a lock held by another process) instead of spinning to the timeout.
      if (settled !== undefined) throw new Error(`run() exited with ${settled} before starting: ${log.err}`);
      await new Promise((r) => setTimeout(r, 20));
    }
    const url = log.out.match(/running at (\S+)/)![1]!;
    expect((await fetch(new URL("/api/health", url))).ok).toBe(true);
    process.emit("SIGINT");
    expect(await done).toBe(0);
    await expect(fetch(new URL("/api/health", url))).rejects.toThrow();
  });
});

// #1568: closing the terminal window sends SIGHUP. It must stop a started dev server, as Ctrl+C does.
describe("inspa run: SIGHUP", () => {
  it("stops the dev server it started", async () => {
    const dir = mkdtempSync(join(tmpdir(), "inspa-cli-hup-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const pidFile = join(dir, "pid");
    process.env.FAKE_DEV_PID_FILE = pidFile;
    process.env.INSPA_UI_DIR = fakeUi;
    cleanups.push(() => void delete process.env.FAKE_DEV_PID_FILE);
    cleanups.push(() => void delete process.env.INSPA_UI_DIR);
    const { log, sink } = io();
    let settled: number | undefined;
    const done = run(["canvas", "--no-open", "--no-proxy", "--port", "0"], sink, fakeApp).then((code) => (settled = code));
    while (!log.out.includes("Inspa is running at")) {
      if (settled !== undefined) throw new Error(`run() exited with ${settled} before starting: ${log.err}`);
      await new Promise((r) => setTimeout(r, 20));
    }
    expect(log.out).toContain("Starting your dev server (npm run dev)...");
    const devPid = Number(readFileSync(pidFile, "utf8"));
    expect(alive(devPid)).toBe(true);
    process.emit("SIGHUP");
    expect(await done).toBe(0);
    expect(log.out).toContain("Stopping Inspa...");
    expect(await waitDead(devPid)).toBe(true);
  }, 30_000);

  it("leaves a dev server it attached to", async () => {
    const mine = await listenServer((_req, res) => res.writeHead(200, { "content-type": "text/html" }).end("<h1>already running</h1>"));
    cleanups.push(() => new Promise<void>((resolve) => void mine.close(() => resolve())));
    const url = `http://127.0.0.1:${(mine.address() as AddressInfo).port}`;
    process.env.INSPA_UI_DIR = fakeUi;
    cleanups.push(() => void delete process.env.INSPA_UI_DIR);
    const { log, sink } = io();
    let settled: number | undefined;
    const done = run(["canvas", "--no-open", "--no-proxy", "--port", "0"], sink, fakeApp, {
      devServer: {
        find: async () => ({
          server: {
            kind: "attached",
            owned: false,
            url,
            host: "127.0.0.1",
            port: Number(new URL(url).port),
            pid: process.pid,
            verifiedBy: "cwd",
            reason: "test",
            stop: async () => undefined,
          },
          reason: "test",
          checked: [],
        }),
        start: async () => {
          throw new Error("a second dev server must not be started");
        },
      },
    }).then((code) => (settled = code));
    while (!log.out.includes("Inspa is running at")) {
      if (settled !== undefined) throw new Error(`run() exited with ${settled} before starting: ${log.err}`);
      await new Promise((r) => setTimeout(r, 20));
    }
    process.emit("SIGHUP");
    expect(await done).toBe(0);
    expect(await (await fetch(url)).text()).toContain("already running");
  }, 30_000);
});

describe("startInspaServer", () => {
  it("picks the next free port when the requested one is busy", async () => {
    const busy = await listenServer((_q, r) => r.end());
    cleanups.push(() => closeServer(busy));
    const port = (busy.address() as AddressInfo).port;
    const s = await startInspaServer({ uiDir: fakeUi, appUrl: "http://x/", port });
    cleanups.push(s.close);
    expect(s.port).toBeGreaterThan(port);
    expect(s.url).toBe(`http://127.0.0.1:${s.port}/`);
  });
});
