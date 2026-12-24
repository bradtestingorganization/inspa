import { spawn as nodeSpawn, type ChildProcess, type SpawnOptions } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import http, { type RequestListener, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { DetectedProject, DetectFs } from "../detect/index.js";
import { CLIENT_PATH } from "../proxy/inject.js";
import {
  candidatePorts,
  devCommand,
  DevServerStartError,
  findOrStartDevServer,
  findRunningDevServer,
  isInside,
  parseReadyBanner,
  parseNextHome,
  platformOwnerLookup,
  startDevServer,
  type OwnerLookup,
  type SpawnFn,
} from "./index.js";
import { listenersFor, parseLsofCwd, parseLsofListeners, parseSsListeners } from "./owner.js";

const posix = process.platform !== "win32";
const PROJECT_DIR = path.resolve("/work/shop");

function project(over: Partial<DetectedProject> = {}): DetectedProject {
  return {
    dir: PROJECT_DIR,
    framework: "vite",
    reason: null,
    configFile: null,
    next: null,
    vite: { reactPlugin: "babel" },
    reactMajor: 19,
    packageManager: "npm",
    packageManagerSource: "lockfile",
    devScript: { name: "dev", command: "vite" },
    port: 5173,
    portSource: "default",
    ...over,
  };
}

/**
 * The project's package.json. Test servers hand it out at `/@fs/<any root>/package.json`, and say it is in the folder
 * they serve (`?url&import` answers `/package.json`), as the project's own Vite server would (#1662).
 */
const PKG = '{ "name": "shop", "scripts": { "dev": "vite" } }\n';
const noFiles: DetectFs = { readFile: (p) => (path.basename(p) === "package.json" ? PKG : null), exists: () => false };
const filesOf = (files: Record<string, string>): DetectFs => ({
  readFile: (p) => files[path.relative(PROJECT_DIR, p).split(path.sep).join("/")] ?? null,
  exists: (p) => path.relative(PROJECT_DIR, p).split(path.sep).join("/") in files,
});

// ---- fake listeners: tiny local servers, all closed after each test ----
const servers: Server[] = [];
const children: ChildProcess[] = [];
const tmpDirs: string[] = [];

async function listen(handler: RequestListener, host = "127.0.0.1", port = 0, proves = true): Promise<number> {
  const server = http.createServer((req, res) => {
    if (proves && req.url?.startsWith("/@fs/") && req.url.endsWith("/package.json?url&import")) {
      return void res.writeHead(200, { "content-type": "text/javascript" }).end('export default "/package.json"');
    }
    if (proves && req.url?.startsWith("/@fs/") && req.url.endsWith("/package.json"))
      return void res.writeHead(200, { "content-type": "application/json" }).end(PKG);
    return handler(req, res);
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, resolve);
  });
  servers.push(server);
  return (server.address() as AddressInfo).port;
}

const page = (body: string) => `<!doctype html><html><head><title>App</title></head><body>${body}</body></html>`;
const VITE_PAGE = page(`<script type="module" src="/@vite/client"></script><script type="module" src="/src/main.tsx"></script>`);

/** A stand-in for a Vite dev server: an HTML page and the client module. */
const viteLike =
  (html = VITE_PAGE): RequestListener =>
  (req, res) => {
    if (req.url === "/@vite/client") res.writeHead(200, { "content-type": "text/javascript" }).end("export {}");
    else res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(html);
  };
const htmlOnly =
  (html: string, status = 200): RequestListener =>
  (_req, res) => {
    res.writeHead(status, { "content-type": "text/html" }).end(html);
  };

/** An owner lookup that says every listener on a port is `pid`, running in `cwd`. */
const ownedBy = (cwd: string | null, pid = 4242): OwnerLookup => ({
  listeners: async () => [{ pid, address: "*", family: 6 }],
  cwdOf: async () => cwd,
});

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitFor(check: () => boolean | Promise<boolean>, ms = 5000): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return true;
    await new Promise((r) => setTimeout(r, 25));
  }
  return false;
}

function get(url: string): Promise<number | null> {
  return new Promise((resolve) => {
    const req = http.get(url, { agent: false }, (res) => {
      res.resume();
      resolve(res.statusCode ?? null);
    });
    req.on("error", () => resolve(null));
  });
}

async function freePort(): Promise<number> {
  const server = http.createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

function tmpDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "inspa-attach-"));
  tmpDirs.push(dir);
  return dir;
}

/** Run a node script as a real child process (killed after the test, with its group). */
function runNode(script: string, options: SpawnOptions): ChildProcess {
  const child = nodeSpawn(process.execPath, ["-e", script], { ...options, shell: false });
  children.push(child);
  return child;
}

afterEach(async () => {
  for (const child of children.splice(0)) {
    if (child.pid === undefined) continue;
    try {
      process.kill(posix ? -child.pid : child.pid, "SIGKILL");
    } catch {
      try {
        child.kill("SIGKILL");
      } catch {
        /* gone */
      }
    }
  }
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.closeAllConnections();
          server.close(() => resolve());
        }),
    ),
  );
  for (const dir of tmpDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("findRunningDevServer: the listener's working directory", () => {
  it("accepts a server whose process runs in the project, and never stops it", async () => {
    const port = await listen(htmlOnly(page("a custom server, no framework marks")));
    const found = await findRunningDevServer(project({ port }), {
      ports: [port],
      owners: ownedBy(path.join(PROJECT_DIR, "apps", "web")),
      fs: noFiles,
    });
    expect(found.server).toMatchObject({ kind: "attached", owned: false, port, pid: 4242, verifiedBy: "cwd" });
    expect(found.reason).toContain("4242");
    await found.server!.stop();
    expect(await get(`${found.server!.url}/`)).toBe(200);
  });

  it("turns down a server whose process runs elsewhere, even with the right fingerprint, and says why", async () => {
    const port = await listen(viteLike());
    const found = await findRunningDevServer(project({ port }), {
      ports: [port],
      owners: ownedBy(path.resolve("/work/other-app")),
      fs: filesOf({ "index.html": VITE_PAGE }),
    });
    expect(found.server).toBeNull();
    expect(found.reason).toContain(path.resolve("/work/other-app"));
    expect(found.reason).toContain(String(port));
    const turnedDown = found.checked.filter((c) => c.verdict === "other-project");
    expect(turnedDown.length).toBeGreaterThan(0);
    expect(turnedDown.every((c) => c.verifiedBy === "cwd")).toBe(true);
  });

  it("treats a sibling folder with the same prefix as outside", () => {
    expect(isInside(path.resolve("/work/shop-admin"), PROJECT_DIR)).toBe(false);
    expect(isInside(path.join(PROJECT_DIR, "packages", "web"), PROJECT_DIR)).toBe(true);
    expect(isInside(PROJECT_DIR, PROJECT_DIR)).toBe(true);
    expect(isInside(path.dirname(PROJECT_DIR), PROJECT_DIR)).toBe(false);
  });

  it("moves on to a fallback port when the first one belongs to another app", async () => {
    const theirs = await listen(viteLike());
    const ours = await listen(viteLike());
    const owners: OwnerLookup = {
      listeners: async (port) => [{ pid: port === ours ? 7 : 8, address: "127.0.0.1", family: 4 }],
      cwdOf: async (pid) => (pid === 7 ? PROJECT_DIR : path.resolve("/work/other-app")),
    };
    const found = await findRunningDevServer(project({ port: theirs }), { ports: [theirs, ours], owners, fs: noFiles });
    expect(found.server).toMatchObject({ port: ours, pid: 7, verifiedBy: "cwd" });
    expect(found.checked.some((c) => c.port === theirs && c.verdict === "other-project")).toBe(true);
  });

  it("judges two servers on one port number by the address each listens on", async (ctx) => {
    const port = await listen(htmlOnly(page("theirs")), "127.0.0.1");
    try {
      await listen(htmlOnly(page("ours")), "::1", port);
    } catch {
      return ctx.skip(); // no IPv6 loopback here, or the port is taken on it
    }
    const owners: OwnerLookup = {
      listeners: async () => [
        { pid: 1, address: "127.0.0.1", family: 4 },
        { pid: 2, address: "::1", family: 6 },
      ],
      cwdOf: async (pid) => (pid === 2 ? PROJECT_DIR : path.resolve("/work/other-app")),
    };
    const found = await findRunningDevServer(project({ port }), { ports: [port], hosts: ["127.0.0.1", "::1"], owners, fs: noFiles });
    expect(found.server).toMatchObject({ host: "::1", pid: 2 });
    expect(found.server!.url).toBe(`http://[::1]:${port}`);
    expect(found.checked.find((c) => c.host === "127.0.0.1")?.verdict).toBe("other-project");
  });

  it.skipIf(!posix)("reads the real working directory of a real listener", async (ctx) => {
    const lookup = platformOwnerLookup();
    const mine = await listen(htmlOnly(page("probe")));
    if (!lookup || !(await lookup.listeners(mine)).some((l) => l.pid === process.pid)) return ctx.skip(); // no lsof/ss here

    const server = `
      const http = require("node:http");
      const s = http.createServer((q, r) => r.writeHead(200, { "content-type": "text/html" }).end("<!doctype html><title>x</title>"));
      s.listen(0, "127.0.0.1", () => console.log("PORT " + s.address().port));
      setTimeout(() => process.exit(0), 30000);`;
    const start = async (cwd: string) => {
      const child = runNode(server, { cwd, stdio: ["ignore", "pipe", "inherit"] });
      let out = "";
      child.stdout!.on("data", (b: Buffer) => (out += b.toString()));
      expect(await waitFor(() => /PORT \d+/.test(out))).toBe(true);
      return { pid: child.pid!, port: Number(out.match(/PORT (\d+)/)![1]) };
    };
    const dir = tmpDir();
    const inside = await start(dir);
    const outside = await start(tmpDir());
    const here = project({ dir, framework: "unknown", port: inside.port });

    const found = await findRunningDevServer(here, { ports: [outside.port, inside.port], hosts: ["127.0.0.1"] });
    expect(found.server).toMatchObject({ port: inside.port, pid: inside.pid, verifiedBy: "cwd" });
    expect(found.checked.find((c) => c.port === outside.port)).toMatchObject({ verdict: "other-project", pid: outside.pid, verifiedBy: "cwd" });
  });
});

describe("findRunningDevServer: the fingerprint, where the directory cannot be read", () => {
  const windows = { platform: "win32" as const };

  it("accepts the framework's dev server on Windows", async () => {
    const port = await listen(viteLike());
    const found = await findRunningDevServer(project({ port }), { ...windows, ports: [port], fs: noFiles });
    expect(found.server).toMatchObject({ port, verifiedBy: "fingerprint", pid: null, owned: false });
  });

  it("turns down a server of another kind", async () => {
    const port = await listen(htmlOnly(page("<h1>Some other tool's dashboard</h1>")));
    const found = await findRunningDevServer(project({ port }), { ...windows, ports: [port], fs: noFiles });
    expect(found.server).toBeNull();
    expect(found.reason).toMatch(/does not look like a vite dev server/);
  });

  it("turns down the same framework serving another app's entry script", async () => {
    const port = await listen(viteLike(page(`<script type="module" src="/src/other-entry.ts"></script>`)));
    const fs = filesOf({ "index.html": page(`<script type="module" src="/src/main.tsx"></script>`) });
    const found = await findRunningDevServer(project({ port }), { ...windows, ports: [port], fs });
    expect(found.server).toBeNull();
    expect(found.reason).toContain("/src/main.tsx");

    const same = await listen(viteLike());
    // The same entry script is not proof: every Vite and React app names /src/main.tsx. It must hand out this folder's files.
    const twin = await findRunningDevServer(project({ port: same }), { ...windows, ports: [same], fs });
    expect(twin.server).toBeNull();
    expect(twin.checked[0]?.verdict).toBe("unconfirmed");
  });

  it("knows Next by its page and has nothing to go on for an unknown framework", async () => {
    const port = await listen(htmlOnly(page(`<script src="/_next/static/chunks/main.js"></script>`), 404));
    const next = project({ framework: "next", vite: null, port });
    expect((await findRunningDevServer(next, { ...windows, nextHome: async () => PROJECT_DIR, ports: [port], fs: noFiles })).server?.verifiedBy).toBe(
      "fingerprint",
    );
    expect((await findRunningDevServer(project({ port }), { ...windows, ports: [port], fs: noFiles })).server).toBeNull();
    const unknown = await findRunningDevServer(project({ framework: "unknown", port }), { ...windows, ports: [port], fs: noFiles });
    expect(unknown.server).toBeNull();
    expect(unknown.reason).toMatch(/unknown/);
  });

  it("falls back to it on macOS/Linux when the listener cannot be seen or the lookup fails", async () => {
    const port = await listen(viteLike());
    const blind: OwnerLookup = { listeners: async () => [], cwdOf: async () => null };
    const broken: OwnerLookup = {
      listeners: async () => {
        throw new Error("lsof: not found");
      },
      cwdOf: async () => null,
    };
    for (const owners of [blind, broken, ownedBy(null)]) {
      const found = await findRunningDevServer(project({ port }), { ports: [port], owners, fs: noFiles });
      expect(found.server).toMatchObject({ port, verifiedBy: "fingerprint" });
    }
    const other = await listen(htmlOnly(page("not vite")));
    expect((await findRunningDevServer(project({ port: other }), { ports: [other], owners: blind, fs: noFiles })).server).toBeNull();
  });

  // #1381: every Next dev server answers /_next/, so where the lookup cannot name the process, another Next app's
  // server looked like this one's, and two Next projects side by side each opened the other's app.
  it("does not take a Next server on its page alone when the lookup cannot name its process", async () => {
    const port = await listen(htmlOnly(page(`<script src="/_next/static/chunks/main.js"></script>`), 404));
    const next = project({ framework: "next", vite: null, port });
    const blind: OwnerLookup = { listeners: async () => [], cwdOf: async () => null };
    const broken: OwnerLookup = {
      listeners: async () => {
        throw new Error("lsof: not found");
      },
      cwdOf: async () => null,
    };
    for (const owners of [blind, broken, ownedBy(null)]) {
      const found = await findRunningDevServer(next, { ports: [port], owners, fs: noFiles });
      expect(found.server).toBeNull();
      expect(found.checked.find((c) => c.port === port)).toMatchObject({ verdict: "unconfirmed", verifiedBy: "fingerprint" });
    }
    // Still the cwd decides where the lookup names the process: this project's server is attached to, another's is not.
    expect((await findRunningDevServer(next, { ports: [port], owners: ownedBy(PROJECT_DIR), fs: noFiles })).server).toMatchObject({ port, verifiedBy: "cwd" });
    expect((await findRunningDevServer(next, { ports: [port], owners: ownedBy(path.resolve("/work/other-app")), fs: noFiles })).server).toBeNull();
  });

  it("on Windows, takes a Next server only when it runs the Next installed in this project", async () => {
    const port = await listen(htmlOnly(page(`<script src="/_next/static/chunks/main.js"></script>`), 404));
    const next = project({ framework: "next", vite: null, port });
    const verdict = async (home: string | null) => {
      const { server, checked } = await findRunningDevServer(next, { ports: [port], owners: null, nextHome: async () => home, fs: noFiles });
      return server ? "attached" : checked.find((c) => c.port === port)!.verdict;
    };
    expect(await verdict(PROJECT_DIR)).toBe("attached");
    expect(await verdict(path.resolve("/work/other-app"))).toBe("other-project");
    expect(await verdict(path.dirname(PROJECT_DIR))).toBe("unconfirmed");
    expect(await verdict(null)).toBe("unconfirmed");
    const line = (dir: string) => `"C:\\Program Files\\nodejs\\node.exe" "${dir}\\next\\dist\\server\\lib\\start-server.js"`;
    expect(parseNextHome(line("C:\\my work\\a\\node_modules"))).toBe("C:\\my work\\a");
    expect(parseNextHome(line("C:\\a\\node_modules\\.pnpm\\next@15.1.0\\node_modules"))).toBe("C:\\a");
    expect(parseNextHome("node server.js")).toBeNull();
  });
});

describe("findRunningDevServer: what counts as a dev server", () => {
  const inProject = { owners: ownedBy(PROJECT_DIR), fs: noFiles };

  it("needs an HTML answer", async () => {
    const port = await listen((_req, res) => res.writeHead(200, { "content-type": "application/json" }).end("{}"));
    const found = await findRunningDevServer(project({ port }), { ports: [port], ...inProject });
    expect(found.server).toBeNull();
    expect(found.checked.some((c) => c.verdict === "not-html")).toBe(true);
    expect(found.reason).toContain("application/json");
  });

  it("follows a redirect on the same origin to the page", async () => {
    const port = await listen((req, res) => {
      if (req.url === "/") res.writeHead(307, { location: "/en" }).end();
      else res.writeHead(200, { "content-type": "text/html" }).end(page("en"));
    });
    expect((await findRunningDevServer(project({ port }), { ports: [port], ...inProject })).server).not.toBeNull();
  });

  it("never attaches to Inspa's own proxy", async () => {
    const port = await listen(viteLike(page(`<script type="module" src="${CLIENT_PATH}"></script>`)));
    const found = await findRunningDevServer(project({ port }), { ports: [port], ...inProject });
    expect(found.server).toBeNull();
    expect(found.checked.some((c) => c.verdict === "inspa")).toBe(true);
  });

  it("reports that nothing is running when nothing answers", async () => {
    const port = await freePort();
    const found = await findRunningDevServer(project({ port }), { ports: [port], ...inProject });
    expect(found.server).toBeNull();
    expect(found.checked.length).toBeGreaterThan(0);
    expect(found.checked.every((c) => c.verdict === "no-answer")).toBe(true);
    expect(found.reason).toContain(String(port));
  });

  it("tries the detected port first, then the ports after it, then the framework default", () => {
    const ports = candidatePorts(project({ port: 4000 }));
    expect(ports[0]).toBe(4000);
    expect(ports).toContain(4001);
    expect(ports).toContain(5173);
    expect(ports.indexOf(4001)).toBeLessThan(ports.indexOf(5173));
    expect(new Set(ports).size).toBe(ports.length);
    expect(candidatePorts(project({ framework: "next", port: 3000 }))).toContain(3001);
    expect(candidatePorts(project({ framework: "unknown", port: null }))).toEqual([]);
  });
});

describe("listener lookup parsing", () => {
  it("reads lsof's field output", () => {
    const out = "p811\nf23\ntIPv6\nn*:5173\np902\nf19\ntIPv4\nn127.0.0.1:5173\nf20\ntIPv6\nn[::1]:5173\n";
    expect(parseLsofListeners(out)).toEqual([
      { pid: 811, address: "*", family: 6 },
      { pid: 902, address: "127.0.0.1", family: 4 },
      { pid: 902, address: "::1", family: 6 },
    ]);
    expect(parseLsofListeners("")).toEqual([]);
    expect(parseLsofCwd("p811\nfcwd\nn/Users/dev/shop\n")).toBe("/Users/dev/shop");
    expect(parseLsofCwd("")).toBeNull();
  });

  it("reads ss's rows, and skips the ones without a process", () => {
    const out = [
      `LISTEN 0      511        127.0.0.1:5173       0.0.0.0:*    users:(("node",pid=3301,fd=24))`,
      `LISTEN 0      511            [::1]:5173          [::]:*    users:(("node",pid=3302,fd=21))`,
      `LISTEN 0      511                *:5173             *:*    users:(("node",pid=3303,fd=19),("node",pid=3304,fd=19))`,
      `LISTEN 0      4096         0.0.0.0:5173       0.0.0.0:*`,
    ].join("\n");
    expect(parseSsListeners(out)).toEqual([
      { pid: 3301, address: "127.0.0.1", family: 4 },
      { pid: 3302, address: "::1", family: 6 },
      { pid: 3303, address: "*", family: 6 },
      { pid: 3304, address: "*", family: 6 },
    ]);
  });

  it("picks the listener a connection reached: the exact address before a wildcard", () => {
    const all = [
      { pid: 1, address: "*", family: 6 as const },
      { pid: 2, address: "127.0.0.1", family: 4 as const },
    ];
    expect(listenersFor(all, "127.0.0.1", 4).map((l) => l.pid)).toEqual([2]);
    expect(listenersFor(all, "::1", 6).map((l) => l.pid)).toEqual([1]);
    expect(listenersFor([all[0]!], "::ffff:127.0.0.1", 6).map((l) => l.pid)).toEqual([1]);
    expect(listenersFor([{ pid: 3, address: "*", family: 4 }], "::1", 6)).toEqual([]);
  });

  it("has no lookup on Windows, and asks lsof on macOS", async () => {
    expect(platformOwnerLookup("win32")).toBeNull();
    const calls: string[] = [];
    const lookup = platformOwnerLookup("darwin", async (command, args) => {
      calls.push([command, ...args].join(" "));
      return args.includes("cwd") ? "p5\nfcwd\nn/Users/dev/shop\n" : "p5\nf9\ntIPv4\nn*:3000\n";
    })!;
    expect(await lookup.listeners(3000)).toEqual([{ pid: 5, address: "*", family: 4 }]);
    expect(await lookup.cwdOf(5)).toBe("/Users/dev/shop");
    expect(calls.every((c) => c.startsWith("lsof "))).toBe(true);
    const none = platformOwnerLookup("darwin", async () => null)!;
    expect(await none.listeners(3000)).toEqual([]);
    expect(await none.cwdOf(5)).toBeNull();
  });
});

describe("devCommand and parseReadyBanner", () => {
  it("passes extra arguments the way each package manager wants them", () => {
    expect(devCommand("npm", "dev", ["--port", "5180"])).toEqual({ command: "npm", args: ["run", "dev", "--", "--port", "5180"] });
    for (const pm of ["pnpm", "yarn", "bun"] as const) {
      expect(devCommand(pm, "start", ["--port", "5180"])).toEqual({ command: pm, args: ["run", "start", "--port", "5180"] });
    }
    expect(devCommand("npm", "dev").args).toEqual(["run", "dev"]);
  });

  it("finds the URL in each framework's ready banner", () => {
    const banners: Array<[string, string]> = [
      [
        "  VITE v6.0.3  ready in 312 ms\n\n  \u001b[32m➜\u001b[39m  \u001b[1mLocal\u001b[22m:   \u001b[36mhttp://localhost:5173/\u001b[39m\n",
        "http://localhost:5173",
      ],
      ["   ▲ Next.js 15.1.0\n   - Local:        http://localhost:3000\n   - Network:      http://192.168.1.4:3000\n", "http://localhost:3000"],
      ["ready - started server on 0.0.0.0:3000, url: http://localhost:3000\n", "http://localhost:3000"],
      [" astro  v5.1.1 ready in 204 ms\n\n┃ Local    http://localhost:4321/\n┃ Network  use --host to expose\n", "http://localhost:4321"],
      ["Compiled successfully!\n\nYou can now view shop in the browser.\n\n  Local:            http://localhost:3000\n", "http://localhost:3000"],
      [
        "<i> [webpack-dev-server] Project is running at:\n<i> [webpack-dev-server] Loopback: http://localhost:8080/, http://[::1]:8080/\n",
        "http://localhost:8080",
      ],
      ["ℹ ｢wds｣: Project is running at http://localhost:8081/\n", "http://localhost:8081"],
      ["  ➜  Local:   http://localhost:5174/\n  ➜  press h + enter to show help\n", "http://localhost:5174"],
      ["[remix-serve] http://localhost:3000 (http://192.168.1.4:3000)\n", "http://localhost:3000"],
      ["  ➜  Local:   http://0.0.0.0:5173/\n", "http://localhost:5173"],
    ];
    for (const [output, url] of banners) expect(parseReadyBanner(output)).toBe(url);
    expect(parseReadyBanner("> shop@1.0.0 dev\n> vite\n")).toBeUndefined();
  });
});

describe.skipIf(!posix)("startDevServer", () => {
  interface Call {
    command: string;
    args: readonly string[];
    options: SpawnOptions;
  }
  /** An injected spawn: records the command it was asked to run, and runs `script` with node instead. */
  function fakeSpawn(script: string): { spawn: SpawnFn; calls: Call[] } {
    const calls: Call[] = [];
    const spawn: SpawnFn = (command, args, options) => {
      calls.push({ command, args, options });
      return runNode(script, options);
    };
    return { spawn, calls };
  }
  const IDLE = "setInterval(() => {}, 1000); setTimeout(() => process.exit(0), 30000);";
  /** A package manager that starts the "server" as its own child, as npm does, then prints a banner. */
  const TREE = `
    const { spawn } = require("node:child_process");
    const server = spawn(process.execPath, ["-e", ${JSON.stringify(IDLE)}], { stdio: "ignore" });
    console.log("SERVER " + server.pid + " BROWSER=" + process.env.BROWSER);
    console.log("  ➜  Local:   http://localhost:5173/");
    ${IDLE}`;

  it("runs the detected script with the detected package manager and BROWSER=none, and is ready on the banner", async () => {
    const dir = tmpDir();
    for (const pm of ["npm", "pnpm"] as const) {
      const { spawn, calls } = fakeSpawn(TREE);
      const seen: string[] = [];
      const server = await startDevServer(project({ dir, packageManager: pm, devScript: { name: "start", command: "vite" } }), {
        spawn,
        ports: [],
        args: ["--host"],
        onOutput: (text) => seen.push(text),
      });
      try {
        expect(calls).toHaveLength(1);
        expect(calls[0]!.command).toBe(pm);
        expect(calls[0]!.args).toEqual(pm === "npm" ? ["run", "start", "--", "--host"] : ["run", "start", "--host"]);
        expect(calls[0]!.options.cwd).toBe(dir);
        expect(calls[0]!.options.env?.BROWSER).toBe("none");
        // Create React App: a lint error would keep every later change off the page.
        expect(calls[0]!.options.env?.DISABLE_ESLINT_PLUGIN).toBe("true");
        expect(server).toMatchObject({ kind: "started", owned: true, url: "http://localhost:5173", readyBy: "banner" });
        expect(server.command).toContain(`${pm} run start`);
        expect(server.output()).toContain("BROWSER=none");
        expect(seen.join("")).toContain("Local:");
      } finally {
        await server.stop();
      }
    }
  });

  it("stop() ends the whole process tree, and can be called twice", async () => {
    const { spawn } = fakeSpawn(TREE);
    const server = await startDevServer(project({ dir: tmpDir() }), { spawn, ports: [] });
    const grandchild = Number(server.output().match(/SERVER (\d+)/)![1]);
    expect(alive(server.pid!)).toBe(true);
    expect(alive(grandchild)).toBe(true);
    await Promise.all([server.stop(), server.stop()]);
    expect(alive(grandchild)).toBe(false);
    expect(server.child.exitCode !== null || server.child.signalCode !== null).toBe(true);
  });

  it("stop() also ends a server that ignores SIGTERM", async () => {
    const stubborn = `process.on("SIGTERM", () => {}); console.log("Local: http://localhost:5173/"); ${IDLE}`;
    const { spawn } = fakeSpawn(stubborn);
    const server = await startDevServer(project({ dir: tmpDir() }), { spawn, ports: [], killGraceMs: 150 });
    await new Promise((r) => setTimeout(r, 100)); // let it install its handler
    await server.stop();
    expect(await waitFor(() => !alive(server.pid!), 2000)).toBe(true);
  });

  it("is ready when the port answers, for a server that prints no banner", async () => {
    const port = await freePort();
    const quiet = `require("node:http").createServer((q, r) => r.end("ok")).listen(${port}, "127.0.0.1"); setTimeout(() => process.exit(0), 30000);`;
    const { spawn } = fakeSpawn(quiet);
    const server = await startDevServer(project({ dir: tmpDir(), port }), { spawn, ports: [port], pollMs: 30 });
    try {
      expect(server.readyBy).toBe("port");
      expect(new URL(server.url).port).toBe(String(port));
      expect(await get(`${server.url}/`)).toBe(200);
    } finally {
      await server.stop();
    }
    expect(await waitFor(async () => (await get(`http://127.0.0.1:${port}/`)) === null)).toBe(true);
  });

  it("does not take a port that answered before the start for its own, and stops the server on timeout", async () => {
    const taken = await listen(htmlOnly(page("another app")));
    const { spawn } = fakeSpawn(`console.log("PID " + process.pid); ${IDLE}`);
    const err = await startDevServer(project({ dir: tmpDir(), port: taken }), { spawn, ports: [taken], pollMs: 30, timeoutMs: 700 }).catch((e) => e);
    expect(err).toBeInstanceOf(DevServerStartError);
    expect(err.code).toBe("timeout");
    const pid = Number((err as DevServerStartError).output.match(/PID (\d+)/)![1]);
    expect(alive(pid)).toBe(false);
    expect(await get(`http://127.0.0.1:${taken}/`)).toBe(200);
  });

  it("rejects with the output when the script exits before it is ready", async () => {
    const { spawn } = fakeSpawn(`console.error("Error: Cannot find module 'vite'"); process.exit(3);`);
    const err = await startDevServer(project({ dir: tmpDir() }), { spawn, ports: [] }).catch((e) => e);
    expect(err).toBeInstanceOf(DevServerStartError);
    expect(err).toMatchObject({ code: "exited", exitCode: 3 });
    expect(err.output).toContain("Cannot find module");
    expect(err.message).toContain("npm run dev");
  });

  it("rejects without running anything when the project has no dev script", async () => {
    const { spawn, calls } = fakeSpawn(IDLE);
    const err = await startDevServer(project({ devScript: null }), { spawn }).catch((e) => e);
    expect(err).toMatchObject({ name: "DevServerStartError", code: "no-script" });
    expect(calls).toHaveLength(0);
  });

  it("findOrStartDevServer attaches when the project's server runs, and starts one when it does not", async () => {
    const port = await listen(viteLike());
    const { spawn, calls } = fakeSpawn(TREE);
    const dir = tmpDir();
    const find = { ports: [port], owners: ownedBy(dir), fs: noFiles };
    const attached = await findOrStartDevServer(project({ dir, port }), { find, start: { spawn, ports: [] } });
    expect(attached.server).toMatchObject({ owned: false, port });
    expect(calls).toHaveLength(0);
    await attached.server.stop();
    expect(await get(`http://127.0.0.1:${port}/`)).toBe(200);

    const elsewhere = { ...find, owners: ownedBy(path.resolve("/work/other-app")) };
    const started = await findOrStartDevServer(project({ dir, port }), { find: elsewhere, start: { spawn, ports: [] } });
    try {
      expect(started.server.owned).toBe(true);
      expect(started.found.server).toBeNull();
      expect(started.found.reason).toContain(path.resolve("/work/other-app"));
      expect(calls).toHaveLength(1);
    } finally {
      await started.server.stop();
    }
    expect(await get(`http://127.0.0.1:${port}/`)).toBe(200);
  });
});

describe("startDevServer on Windows (spawn options only)", () => {
  it("runs the package manager through a shell, without a process group", async () => {
    const calls: SpawnOptions[] = [];
    const spawn: SpawnFn = (_command, _args, options) => {
      calls.push(options);
      const child = Object.assign(new EventEmitter(), { pid: undefined, exitCode: null, signalCode: null, stdout: null, stderr: null, kill: () => true });
      setTimeout(() => child.emit("error", new Error("spawn pnpm ENOENT")), 5);
      return child as unknown as ChildProcess;
    };
    const err = await startDevServer(project({ packageManager: "pnpm" }), { spawn, ports: [], platform: "win32" }).catch((e) => e);
    expect(err).toMatchObject({ code: "spawn-failed" });
    expect(err.message).toContain("pnpm run dev");
    expect(calls[0]).toMatchObject({ shell: true, detached: false });
    expect(calls[0]!.env?.BROWSER).toBe("none");
  });
});
