/** The launcher server (#1464): route discovery from the folder, the guard, health, open, close, and `inspa desktop`. */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { run } from "../index.js";
import { DESKTOP_HELP, parseDesktopArgs, runDesktop } from "./index.js";
import { launcherInfoPath, readLauncherInfo } from "./reach.js";
import { discoverRoutes, matchRoute, routeModuleFiles, startLauncherServer, type LauncherRoute, type LauncherServer } from "./server.js";
import { OpenError, type ProjectSession, type ProjectSessions } from "./session.js";

const tmp = realpathSync(mkdtempSync(path.join(tmpdir(), "inspa-launcher-server-")));
process.on("exit", () => rmSync(tmp, { recursive: true, force: true }));
const servers: LauncherServer[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => s.close()));
});

/** Sessions that start nothing: they record what was asked. */
function fakeSessions(): ProjectSessions & { opened: Array<[string, string | undefined]>; closed: number } {
  const live: ProjectSession[] = [];
  const fake = {
    opened: [] as Array<[string, string | undefined]>,
    closed: 0,
    async open(folder: string, url?: string) {
      fake.opened.push([folder, url]);
      if (folder.endsWith("locked")) throw new OpenError(500, `Could not open ${folder}: Another Inspa is already open for this project.`);
      const s = { root: folder, editorUrl: `http://127.0.0.1:${4500 + live.length}/`, pid: 1000 + live.length };
      live.push(s);
      return s;
    },
    list: () => live,
    stop: async () => false,
    async closeAll() {
      fake.closed++;
    },
  };
  return fake;
}

async function start(opts: Partial<Parameters<typeof startLauncherServer>[0]> = {}): Promise<LauncherServer> {
  const s = await startLauncherServer({ port: 0, version: "1.2.3", sessions: fakeSessions(), ...opts });
  servers.push(s);
  return s;
}

function post(s: LauncherServer, route: string, body: unknown, headers: Record<string, string> = {}): Promise<Response> {
  return fetch(new URL(route, s.url), {
    method: "POST",
    headers: { "content-type": "application/json", "x-inspa-token": s.token, ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

/** A GET with a `Host` header of our choosing (fetch won't let us set it). */
function getWithHost(s: LauncherServer, route: string, host: string): Promise<number> {
  return new Promise((ok, fail) => {
    const req = request({ host: "127.0.0.1", port: s.port, path: route, headers: { host } }, (res) => {
      res.resume();
      ok(res.statusCode ?? 0);
    });
    req.on("error", fail);
    req.end();
  });
}

function routesDir(name: string, files: Record<string, string>): string {
  const dir = path.join(tmp, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(tmp, "package.json"), '{"type":"module"}\n');
  for (const [file, text] of Object.entries(files)) writeFileSync(path.join(dir, file), text);
  return dir;
}

describe("route discovery", () => {
  it("serves every route module in routes/, with no list in between", async () => {
    // Not the exact list: every PR that drops a route file here would have to edit this line, and two such PRs conflict.
    expect(routeModuleFiles()).toEqual(expect.arrayContaining(["health.ts", "open.ts"]));
    const s = await start();
    expect(s.routes.map((r) => `${r.method} ${r.path}`)).toEqual(expect.arrayContaining(["GET /api/launcher/health", "POST /api/launcher/open"]));
  });

  it("picks up a new file dropped in the folder: `route`, `routes`, helpers and tests", async () => {
    const dir = routesDir("extra", {
      "a-one.js": 'export const route = { method: "GET", path: "/api/launcher/one", handle: ({ launcher }) => ({ body: { version: launcher.version } }) };\n',
      "b-many.js":
        "export const routes = [\n" +
        '  { method: "POST", path: "/api/launcher/echo", handle: async ({ json }) => ({ status: 201, body: await json() }) },\n' +
        '  { method: "GET", path: "/api/launcher/files/*", handle: ({ res, path }) => { res.writeHead(200, { "content-type": "text/plain" }); res.end(path); } },\n' +
        '  { method: "GET", path: "/api/launcher/boom", handle: () => { throw new Error("it broke"); } },\n' +
        '  { method: "GET", path: "/api/launcher/hook", handle: ({ launcher }) => { launcher.state.set("hook", true); launcher.onClose(() => { globalThis.__launcherHookClosed = true; }); return { body: {} }; } },\n' +
        "];\n",
      "helper.js": "export const nothing = 1;\n",
      "a-one.test.js": 'throw new Error("tests are not loaded");\n',
    });
    expect(routeModuleFiles(dir)).toEqual(["a-one.js", "b-many.js", "helper.js"]);
    const s = await start({ routesDir: dir });
    expect(s.routes.map((r) => r.path)).toEqual([
      "/api/launcher/one",
      "/api/launcher/echo",
      "/api/launcher/files/*",
      "/api/launcher/boom",
      "/api/launcher/hook",
    ]);
    expect(await (await fetch(new URL("/api/launcher/one", s.url))).json()).toEqual({ version: "1.2.3" });
    const echo = await post(s, "/api/launcher/echo", { hi: "é" });
    expect([echo.status, await echo.json()]).toEqual([201, { hi: "é" }]);
    expect(await (await fetch(new URL("/api/launcher/files/a/b.txt", s.url))).text()).toBe("/api/launcher/files/a/b.txt");
    const boom = await fetch(new URL("/api/launcher/boom", s.url));
    expect([boom.status, await boom.json()]).toEqual([500, { error: "it broke" }]);
    expect((await post(s, "/api/launcher/echo", "{not json")).status).toBe(400);
    expect((await post(s, "/api/launcher/echo", JSON.stringify({ big: "x".repeat(70_000) }))).status).toBe(413);
    // A route's onClose hook runs when the launcher closes.
    await fetch(new URL("/api/launcher/hook", s.url));
    await s.close();
    expect((globalThis as { __launcherHookClosed?: boolean }).__launcherHookClosed).toBe(true);
  });

  it("refuses to start when two modules define the same route", async () => {
    const one = 'export const route = { method: "GET", path: "/api/launcher/same", handle: () => ({ body: {} }) };\n';
    const dir = routesDir("dup", { "a.js": one, "b.js": one });
    await expect(discoverRoutes(dir)).rejects.toThrow("Launcher route GET /api/launcher/same is defined twice: in a.js and b.js");
  });

  it("matches an exact path before a prefix, and the longest prefix", () => {
    const r = (method: LauncherRoute["method"], p: string): LauncherRoute => ({ method, path: p, handle: () => undefined });
    const routes = [r("GET", "/a/*"), r("GET", "/a/b/*"), r("GET", "/a/b/c"), r("POST", "/a/b/c")];
    expect(matchRoute(routes, "GET", "/a/b/c")?.path).toBe("/a/b/c");
    expect(matchRoute(routes, "GET", "/a/b/d")?.path).toBe("/a/b/*");
    expect(matchRoute(routes, "GET", "/a/x")?.path).toBe("/a/*");
    expect(matchRoute(routes, "GET", "/a")).toBeUndefined();
    expect(matchRoute(routes, "DELETE", "/a/b/c")).toBeUndefined();
  });
});

describe("launcher server", () => {
  it("binds to loopback and answers health with no project", async () => {
    const s = await start();
    expect(s.url).toBe(`http://127.0.0.1:${s.port}/`);
    const res = await fetch(new URL("/api/launcher/health", s.url));
    expect(res.status).toBe(200);
    const health = await res.json();
    expect(health).toMatchObject({ ok: true, name: "inspa-launcher", version: "1.2.3", pid: process.pid, projects: [] });
    // What the launcher runs on (#1469): outside the desktop app, not the bundled runtime.
    expect(health.runtime).toMatchObject({ node: process.versions.node, bundled: false });
    expect((await fetch(new URL("/api/launcher/nope", s.url))).status).toBe(404);
    // `/` is the launcher's page (routes/ui.ts, #1465).
    expect((await fetch(new URL("/api/", s.url))).status).toBe(404);
  });

  it("applies guard.ts: Host, Origin or token, and JSON bodies", async () => {
    const s = await start();
    expect(await getWithHost(s, "/api/launcher/health", "evil.example:80")).toBe(403);
    expect(await getWithHost(s, "/api/launcher/health", `localhost:${s.port}`)).toBe(200);
    const body = { path: "/x" };
    expect((await post(s, "/api/launcher/open", body, { "x-inspa-token": "" })).status).toBe(403);
    expect((await post(s, "/api/launcher/open", body, { "x-inspa-token": "wrong" })).status).toBe(403);
    expect((await post(s, "/api/launcher/open", body, { "x-inspa-token": "", origin: "https://evil.example" })).status).toBe(403);
    expect((await post(s, "/api/launcher/open", body, { "content-type": "text/plain" })).status).toBe(415);
    expect((await post(s, "/api/launcher/open", body, { "x-inspa-token": "", origin: `http://127.0.0.1:${s.port}` })).status).toBe(200);
  });

  it("POST /api/launcher/open starts the project's session and answers its editor URL", async () => {
    const sessions = fakeSessions();
    const s = await start({ sessions });
    const res = await post(s, "/api/launcher/open", { path: "/work/app", url: "http://localhost:5173" });
    expect([res.status, await res.json()]).toEqual([200, { editorUrl: "http://127.0.0.1:4500/" }]);
    expect(sessions.opened).toEqual([["/work/app", "http://localhost:5173"]]);
    const health = (await (await fetch(new URL("/api/launcher/health", s.url))).json()) as { projects: unknown };
    expect(health.projects).toEqual([{ path: "/work/app", editorUrl: "http://127.0.0.1:4500/" }]);
  });

  it("answers 400 for a malformed open and passes a failed start on with its reason", async () => {
    const sessions = fakeSessions();
    const s = await start({ sessions });
    for (const body of [{}, { path: 5 }, { path: "relative/app" }, { path: "/work/app", url: "not a url" }, { path: "/work/app", url: "file:///etc" }]) {
      const res = await post(s, "/api/launcher/open", body);
      expect(res.status).toBe(400);
      expect(((await res.json()) as { error: string }).error).toMatch(/path|url/);
    }
    expect(sessions.opened).toEqual([]);
    const res = await post(s, "/api/launcher/open", { path: "/work/locked" });
    expect([res.status, await res.json()]).toEqual([500, { error: "Could not open /work/locked: Another Inspa is already open for this project." }]);
  });

  it("answers 422 in the CLI's words, with askUrl, for a folder Inspa can't place (real sessions)", async () => {
    const dir = path.join(tmp, "not-an-app");
    mkdirSync(dir, { recursive: true });
    const s = await start({ sessions: undefined });
    const res = await post(s, "/api/launcher/open", { path: dir });
    expect(res.status).toBe(422);
    const body = (await res.json()) as { error: string; askUrl?: boolean };
    expect(body.askUrl).toBe(true);
    expect(body.error).toContain(`${dir} doesn't look like an app Inspa can open: Inspa can't tell what kind of app is in it (no package.json in`);
    expect(body.error).toContain("enter the address it runs on.");
    const missing = await post(s, "/api/launcher/open", { path: path.join(tmp, "missing") });
    expect(missing.status).toBe(422);
  });

  it("close stops the project sessions and the server", async () => {
    const sessions = fakeSessions();
    const s = await start({ sessions });
    await s.close();
    await s.close();
    expect(sessions.closed).toBe(1);
    await expect(fetch(new URL("/api/launcher/health", s.url))).rejects.toThrow();
  });
});

describe("inspa desktop", () => {
  it("parses its options", () => {
    expect(parseDesktopArgs([])).toEqual({ port: 0, open: true, json: false, help: false });
    expect(parseDesktopArgs(["--port", "0", "--no-open", "--json"])).toEqual({ port: 0, open: false, json: true, help: false });
    expect(parseDesktopArgs(["-p", "4500"]).port).toBe(4500);
    expect(parseDesktopArgs(["--port=4501"]).port).toBe(4501);
    expect(() => parseDesktopArgs(["--port", "x"])).toThrow(/--port must be 0-65535/);
    expect(() => parseDesktopArgs(["--port"])).toThrow(/--port must be 0-65535/);
    expect(() => parseDesktopArgs(["--nope"])).toThrow("Unknown option: --nope");
    expect(() => parseDesktopArgs(["extra"])).toThrow("Unexpected argument: extra");
  });

  it("is dispatched by the CLI's run()", async () => {
    let out = "";
    let err = "";
    const io = { out: (t: string) => void (out += t), err: (t: string) => void (err += t) };
    expect(await run(["desktop", "--help"], io)).toBe(0);
    expect(out).toBe(DESKTOP_HELP);
    expect(await run(["desktop", "--bogus"], io)).toBe(1);
    expect(err).toContain("Unknown option: --bogus");
  });

  it("`inspa` in a project folder serves Home with that project first", async () => {
    const app = path.join(tmp, "typed");
    mkdirSync(app);
    vi.stubEnv("INSPA_CONFIG_DIR", path.join(tmp, "typed-config"));
    writeFileSync(path.join(app, "package.json"), JSON.stringify({ scripts: { dev: "vite" }, devDependencies: { vite: "7" } }));
    let out = "";
    let launcher!: LauncherServer;
    let done!: Promise<number>;
    await new Promise<void>((ok) => {
      const io = { out: (t: string) => void (out += t), err: () => undefined };
      done = run(["--port", "0", "--no-open", "--no-proxy"], io, app, { home: { onStart: (l) => ((launcher = l), ok()) } });
    });
    const { projects } = (await (await fetch(new URL("/api/launcher/recents", launcher.url))).json()) as { projects: Array<{ path: string }> };
    expect(projects[0]?.path).toBe(app);
    process.emit("SIGTERM");
    expect(await done).toBe(0);
    expect(out).toContain(`Inspa is running at ${launcher.url}`);
    vi.unstubAllEnvs();
  });

  it("--json prints one line {url, token, pid}, serves health, and stops cleanly", async () => {
    let out = "";
    const opened: string[] = [];
    let launcher!: LauncherServer;
    const started = new Promise<void>((ok) => {
      void runDesktop(
        ["--port", "0", "--no-open", "--json"],
        { out: (t) => void (out += t), err: () => undefined },
        { openBrowser: (u) => opened.push(u), onStart: (l) => ((launcher = l), ok()) },
      ).then((code) => (exit = code));
    });
    let exit: number | undefined;
    await started;
    expect(out.endsWith("\n") && out.trim().split("\n")).toHaveLength(1);
    const line = JSON.parse(out) as { url: string; token: string; pid: number };
    expect(Object.keys(line)).toEqual(["url", "token", "pid"]);
    expect(line).toEqual({ url: launcher.url, token: launcher.token, pid: process.pid });
    expect(opened).toEqual([]);
    const health = (await (await fetch(new URL("/api/launcher/health", line.url))).json()) as { ok: boolean };
    expect(health.ok).toBe(true);
    await launcher.close();
    await new Promise((ok) => setTimeout(ok, 0));
    expect(exit).toBe(0);
    await expect(fetch(new URL("/api/launcher/health", line.url))).rejects.toThrow();
  });

  it("records where it is for a project's editor (the Inspa logo), and forgets it when it stops", async () => {
    const before = process.env.INSPA_CONFIG_DIR;
    process.env.INSPA_CONFIG_DIR = path.join(tmp, "record-cfg");
    try {
      let launcher!: LauncherServer;
      const started = new Promise<void>((ok) => {
        void runDesktop(["--port", "0", "--no-open", "--json"], { out: () => undefined, err: () => undefined }, { onStart: (l) => ((launcher = l), ok()) });
      });
      await started;
      expect(readLauncherInfo(launcherInfoPath())).toEqual({ url: launcher.url, pid: process.pid, version: expect.any(String) });
      await launcher.close();
      expect(readLauncherInfo(launcherInfoPath())).toBeNull();
    } finally {
      if (before === undefined) delete process.env.INSPA_CONFIG_DIR;
      else process.env.INSPA_CONFIG_DIR = before;
    }
  });
});
