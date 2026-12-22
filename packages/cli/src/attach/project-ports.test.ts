/**
 * #1569: the project's own dev server is found wherever it listens (any port, IPv6, every address),
 * whichever package manager started it, and one that is still starting is seen as such.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { nodeDetectFs, type DetectedProject, type DetectFs } from "../detect/index.js";
import { planDevServer } from "./connect.js";
import { belongsTo, findRunningDevServer, platformOwnerLookup, projectPorts, type OwnerLookup } from "./index.js";
import { parseLsofCwds, parseLsofPortListeners, parseSsPortListeners } from "./owner.js";
import { findStartingDevServer, looksLikeDevServer, parseElapsed, parsePsRows } from "./starting.js";

const posix = process.platform !== "win32";

function project(dir: string, over: Partial<DetectedProject> = {}): DetectedProject {
  return {
    dir,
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
const noFiles: DetectFs = { readFile: () => null, exists: () => false };

const children: ChildProcess[] = [];
const dirs: string[] = [];
afterEach(() => {
  for (const c of children.splice(0)) {
    try {
      c.kill("SIGKILL");
    } catch {
      /* gone */
    }
  }
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function tmp(): string {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "inspa-ports-")));
  dirs.push(dir);
  return dir;
}

/** An app folder: its own package.json (what a Vite server's `/@fs` proof reads). */
function app(dir: string, name = "shop"): string {
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name, scripts: { dev: "vite" } }) + "\n");
  return dir;
}

/** A real server process in `cwd`, on a port the OS picks (never one of the usual ones). */
async function serve(cwd: string, host: string, vite: boolean): Promise<{ pid: number; port: number } | null> {
  const script = `
    const http = require("node:http");
    const s = http.createServer((q, r) => {
      if (${vite} && q.url === "/@vite/client") return r.writeHead(200, { "content-type": "text/javascript" }).end("export {}");
      if (${vite} && q.url.startsWith("/@fs/")) {
        // Like Vite: a file by absolute path, only from inside the folder it serves (its cwd here), the path decoded
        // with decodeURI; \`?url&import\` says where the file is for the server (root-relative inside its root).
        const [p, query] = q.url.split("?");
        const file = decodeURI(p.slice(4));
        const fs = require("node:fs");
        if (!file.startsWith(process.cwd() + "/")) return r.writeHead(403).end("denied");
        if (query === "url&import") return r.writeHead(200, { "content-type": "text/javascript" }).end("export default " + JSON.stringify(file.slice(process.cwd().length)));
        if (!fs.existsSync(file)) return r.writeHead(403).end("denied");
        return r.writeHead(200, { "content-type": "application/json" }).end(fs.readFileSync(file));
      }
      r.writeHead(200, { "content-type": "text/html" }).end("<!doctype html><title>x</title><script type=module src=/@vite/client></script>");
    });
    s.on("error", () => { console.log("FAIL"); process.exit(1); });
    s.listen(0, ${JSON.stringify(host)}, () => console.log("PORT " + s.address().port));
    setTimeout(() => process.exit(0), 30000);`;
  const child = spawn(process.execPath, ["-e", script], { cwd, stdio: ["ignore", "pipe", "ignore"] });
  children.push(child);
  let out = "";
  child.stdout!.on("data", (b: Buffer) => (out += b.toString()));
  const end = Date.now() + 5000;
  while (Date.now() < end && !/PORT \d+|FAIL/.test(out)) await new Promise((r) => setTimeout(r, 20));
  const port = out.match(/PORT (\d+)/)?.[1];
  return port ? { pid: child.pid!, port: Number(port) } : null;
}

const lookup = posix ? platformOwnerLookup() : null;

/**
 * A dev server the way its framework's binary runs it (`node <app>/node_modules/.bin/<bin> dev`), so `ps` shows a
 * dev server command. `page` is its HTML; `/@vite/client` answers when `vite`; `/@fs` is always refused (Vite with
 * `server.fs.deny` / `fs.allow` set, or not Vite at all).
 */
async function serveAs(cwd: string, bin: "next" | "vite", page: string): Promise<{ pid: number; port: number } | null> {
  const script = `
    const http = require("node:http");
    const s = http.createServer((q, r) => {
      if (${JSON.stringify(bin)} === "vite" && q.url === "/@vite/client") return r.writeHead(200, { "content-type": "text/javascript" }).end("export {}");
      if (q.url.startsWith("/@fs/")) return r.writeHead(403).end("denied");
      r.writeHead(200, { "content-type": "text/html" }).end(${JSON.stringify(page)});
    });
    s.listen(0, "127.0.0.1", () => console.log("PORT " + s.address().port));
    setTimeout(() => process.exit(0), 30000);`;
  const binDir = path.join(cwd, "node_modules", ".bin");
  mkdirSync(binDir, { recursive: true });
  writeFileSync(path.join(binDir, bin), script);
  const child = spawn(process.execPath, [path.join(binDir, bin), "dev"], { cwd, stdio: ["ignore", "pipe", "ignore"] });
  children.push(child);
  let out = "";
  child.stdout!.on("data", (b: Buffer) => (out += b.toString()));
  const end = Date.now() + 5000;
  while (Date.now() < end && !/PORT \d+/.test(out)) await new Promise((r) => setTimeout(r, 20));
  const port = out.match(/PORT (\d+)/)?.[1];
  return port ? { pid: child.pid!, port: Number(port) } : null;
}

describe.skipIf(!posix)("a server of this folder that cannot be confirmed: Inspa says so when it starts its own (#1569)", () => {
  const cases: [string, Partial<DetectedProject>, "next" | "vite", string][] = [
    [
      "Next (nothing proves which copy it runs)",
      { framework: "next", port: 3000, vite: null, next: { router: "app", turbopack: false } },
      "next",
      '<!doctype html><script src="/_next/static/chunks/main.js"></script>',
    ],
    ["Vite with server.fs.deny (the /@fs proof is refused)", {}, "vite", "<!doctype html><title>x</title><script type=module src=/@vite/client></script>"],
  ];
  for (const [name, over, bin, html] of cases) {
    it(name, async (ctx) => {
      const dir = app(tmp());
      const server = await serveAs(dir, bin, html);
      if (!server || !(await lookup!.allListeners!()).some((l) => l.pid === server.pid)) return ctx.skip();
      const here = project(dir, over);
      const found = await findRunningDevServer(here, { fs: nodeDetectFs });
      expect(found.server).toBeNull();
      expect(found.unconfirmed).toContainEqual(expect.objectContaining({ port: server.port, pid: server.pid }));

      const lines: string[] = [];
      const plan = planDevServer({
        cwd: dir,
        out: (t) => void lines.push(t),
        detect: () => here,
        repo: () => null,
        starting: async () => [],
        start: async () => ({
          kind: "started",
          owned: true,
          url: "http://localhost:3999",
          pid: 1,
          readyBy: "banner",
          command: "npm run dev",
          child: undefined as never,
          output: () => "",
          stop: async () => {},
        }),
      });
      const dev = await plan.connect();
      expect(dev.how).toBe("started");
      const text = lines.join("");
      const notes = text.split("Note: a dev server of this folder").length - 1;
      expect(notes, text).toBe(1);
      expect(text).toContain(`already running at http://localhost:${server.port}/ (process ${server.pid}:`);
      expect(text).toContain("could not confirm it serves this folder");
      expect(text).toContain("so it started its own at http://localhost:3999/");
      expect(text).toContain(`inspa --url http://localhost:${server.port}/`);
    });
  }

  it("names no server that is not a dev server process (an API server of the folder)", async (ctx) => {
    const dir = app(tmp());
    const server = await serve(dir, "127.0.0.1", true);
    if (!server || !(await lookup!.allListeners!()).some((l) => l.pid === server.pid)) return ctx.skip();
    const lines: string[] = [];
    const plan = planDevServer({
      cwd: dir,
      out: (t) => void lines.push(t),
      detect: () => project(dir, { framework: "next", port: 3000 }),
      repo: () => null,
      starting: async () => [],
      start: async () => ({
        kind: "started",
        owned: true,
        url: "http://localhost:3999",
        pid: 1,
        readyBy: "banner",
        command: "x",
        child: undefined as never,
        output: () => "",
        stop: async () => {},
      }),
    });
    await plan.connect();
    expect(lines.join("")).not.toContain("Note:");
  });
});

describe.skipIf(!posix)("findRunningDevServer: a server of this folder on a port of its own (real processes)", () => {
  for (const host of ["127.0.0.1", "::1", "0.0.0.0", "::"]) {
    it(`finds it far above the usual ports, listening on ${host}`, async (ctx) => {
      const dir = app(tmp());
      const server = await serve(dir, host, true);
      if (!server) return ctx.skip(); // no IPv6 here
      if (!(await lookup!.allListeners!()).some((l) => l.pid === server.pid)) return ctx.skip(); // no lsof/ss here
      const found = await findRunningDevServer(project(dir), { fs: nodeDetectFs });
      expect(found.server).toMatchObject({ port: server.port, pid: server.pid, verifiedBy: "cwd" });
      expect(found.server!.reason).toContain(String(server.pid));
    });
  }

  it("does not take another server of the folder (an API, another tool) for the dev server", async (ctx) => {
    const dir = app(tmp());
    const server = await serve(dir, "127.0.0.1", false);
    if (!server || !(await lookup!.allListeners!()).some((l) => l.pid === server.pid)) return ctx.skip();
    const found = await findRunningDevServer(project(dir), { fs: noFiles });
    expect(found.server).toBeNull();
    expect(found.checked.find((c) => c.port === server.port)?.verdict).toBe("not-dev-server");
  });

  it("projectPorts lists only ports of processes inside the folder", async (ctx) => {
    const dir = app(tmp());
    const inside = await serve(dir, "127.0.0.1", true);
    const outside = await serve(app(tmp()), "127.0.0.1", true);
    const below = await serve(app(path.join(dir, "packages", "web"), "web"), "127.0.0.1", true);
    if (!inside || !outside || !(await lookup!.allListeners!()).some((l) => l.pid === inside.pid)) return ctx.skip();
    const ports = await projectPorts(project(dir), lookup);
    expect(ports).toContain(inside.port);
    expect(ports).not.toContain(outside.port);
    expect(ports).not.toContain(below!.port);
  });

  /** Another copy or app below or beside this one, running a server that looks the same, off the usual ports. */
  const others: [string, (root: string) => string, (root: string) => string][] = [
    [
      "a nested git worktree of the same app (.claude/worktrees/feat)",
      (r) => app(r),
      (r) => {
        const wt = app(path.join(r, ".claude", "worktrees", "feat"));
        writeFileSync(path.join(wt, ".git"), "gitdir: ../../../.git/worktrees/feat\n");
        return wt;
      },
    ],
    ["a sibling copy of the same app", (r) => app(path.join(r, "shop")), (r) => app(path.join(r, "shop-copy"))],
    ["the other app of a monorepo", (r) => app(path.join(r, "apps", "a"), "a"), (r) => app(path.join(r, "apps", "b"), "b")],
    ["an app below the folder Inspa runs in (a monorepo root)", (r) => app(r, "root"), (r) => app(path.join(r, "apps", "b"), "b")],
  ];
  for (const [name, mine, theirs] of others) {
    it(`never attaches to ${name}`, async (ctx) => {
      const root = tmp();
      const here = mine(root);
      const there = theirs(root);
      const server = await serve(there, "127.0.0.1", true);
      if (!server || !(await lookup!.allListeners!()).some((l) => l.pid === server.pid)) return ctx.skip();
      const found = await findRunningDevServer(project(here), { fs: nodeDetectFs });
      expect(found.server).toBeNull();
      // Nor on a usual port: the same rule for a server on the port Inspa expects.
      const onUsual = await findRunningDevServer(project(here, { port: server.port }), { ports: [server.port], hosts: ["127.0.0.1"], fs: nodeDetectFs });
      expect(onUsual.server).toBeNull();
    });
  }

  it("attaches through a symlinked path to the real root", async (ctx) => {
    const real = app(tmp());
    const link = path.join(tmp(), "link-to-shop");
    symlinkSync(real, link);
    const server = await serve(real, "127.0.0.1", true);
    if (!server || !(await lookup!.allListeners!()).some((l) => l.pid === server.pid)) return ctx.skip();
    const found = await findRunningDevServer(project(link), { fs: nodeDetectFs });
    expect(found.server).toMatchObject({ port: server.port, pid: server.pid });
  });

  it("starts its own instead of attaching to a copy that serves another root, for inspa as a whole", async (ctx) => {
    const root = app(tmp());
    const copy = app(path.join(root, ".claude", "worktrees", "feat"));
    const server = await serve(copy, "127.0.0.1", true);
    if (!server || !(await lookup!.allListeners!()).some((l) => l.pid === server.pid)) return ctx.skip();
    const lines: string[] = [];
    let started = 0;
    const plan = planDevServer({
      cwd: root,
      out: (t) => void lines.push(t),
      detect: () => project(root),
      repo: () => null,
      start: async () => {
        started++;
        throw new Error("started its own");
      },
    });
    await expect(plan.connect()).rejects.toThrow("started its own");
    expect(started).toBe(1);
    expect(lines.join("")).not.toContain(`:${server.port}`);
  });
});

describe("projectPorts and the all-ports lookup", () => {
  it("is empty without a lookup that can list every port, and keeps only processes in the app's own root", async () => {
    const dir = path.resolve("/work/shop");
    expect(await projectPorts(project(dir), null)).toEqual([]);
    expect(await projectPorts(project(dir), { listeners: async () => [], cwdOf: async () => dir })).toEqual([]);
    const owners: OwnerLookup = {
      listeners: async () => [],
      cwdOf: async () => null,
      allListeners: async () => [
        { pid: 1, address: "::1", family: 6, port: 6001 },
        { pid: 2, address: "*", family: 4, port: 6002 },
        { pid: 1, address: "*", family: 6, port: 24678 },
      ],
      cwdsOf: async () =>
        new Map([
          [1, dir],
          [2, path.resolve("/work/shop-admin")],
          [3, path.join(dir, "web")],
        ]),
    };
    expect(await projectPorts(project(dir), owners)).toEqual([6001, 24678]);
  });

  it("belongsTo: the root and plain folders below it; never past another package.json or .git", () => {
    const root = path.resolve("/work/shop");
    const marked = new Set([path.join(root, "apps", "b", "package.json"), path.join(root, ".claude", "worktrees", "feat", ".git")]);
    const exists = (p: string) => marked.has(p);
    expect(belongsTo(root, root, exists)).toBe(true);
    expect(belongsTo(path.join(root, "src"), root, exists)).toBe(true);
    expect(belongsTo(path.join(root, "apps", "b"), root, exists)).toBe(false);
    expect(belongsTo(path.join(root, "apps", "b", "src"), root, exists)).toBe(false);
    expect(belongsTo(path.join(root, ".claude", "worktrees", "feat"), root, exists)).toBe(false);
    expect(belongsTo(path.resolve("/work"), root, exists)).toBe(false);
    expect(belongsTo(path.resolve("/work/shop-copy"), root, exists)).toBe(false);
  });

  it("parses lsof and ss over every port, and lsof's cwd of several processes", () => {
    expect(parseLsofPortListeners("p10\nf5\ntIPv6\nn[::1]:5178\nf6\ntIPv4\nn*:6000\np11\nf3\ntIPv6\nn*:7000\n")).toEqual([
      { pid: 10, address: "::1", family: 6, port: 5178 },
      { pid: 10, address: "*", family: 4, port: 6000 },
      { pid: 11, address: "*", family: 6, port: 7000 },
    ]);
    expect(parseSsPortListeners('LISTEN 0 511 0.0.0.0:5180 0.0.0.0:* users:(("node",pid=9,fd=20))\nLISTEN 0 4096 127.0.0.53%lo:53 0.0.0.0:*')).toEqual([
      { pid: 9, address: "*", family: 4, port: 5180 },
    ]);
    expect(parseLsofCwds("p1\nfcwd\nn/a/b\np2\nfcwd\nn/c d\n")).toEqual(
      new Map([
        [1, "/a/b"],
        [2, "/c d"],
      ]),
    );
  });
});

describe("findStartingDevServer", () => {
  it("reads ps elapsed times and rows", () => {
    expect(parseElapsed("00:07")).toBe(7);
    expect(parseElapsed("01:02:03")).toBe(3723);
    expect(parseElapsed("2-00:00:01")).toBe(172801);
    expect(parseElapsed("x")).toBeNull();
    expect(parsePsRows("  12   00:05 npm run dev\n 13 1:00:00 /bin/zsh\n")).toEqual([
      { pid: 12, ageS: 5, command: "npm run dev" },
      { pid: 13, ageS: 3600, command: "/bin/zsh" },
    ]);
  });

  it("knows the dev script under every package manager, and the dev server binaries", () => {
    const p = { devScript: { name: "dev", command: "vite" } };
    for (const cmd of [
      "npm run dev",
      "node /usr/local/lib/node_modules/npm/bin/npm-cli.js run dev",
      "pnpm dev",
      "pnpm run dev",
      "yarn dev",
      "node /opt/yarn/bin/yarn.js dev",
      "bun run dev",
      "node /w/shop/node_modules/.bin/vite",
      "node /w/shop/node_modules/vite/bin/vite.js --port 4000",
      "node /w/shop/node_modules/.bin/vite ../shop-copy --port 5174 --strictPort",
      "node /w/shop/node_modules/.bin/next dev",
      "next-server (v15.0.0)",
      "node node_modules/.bin/astro dev",
      "node node_modules/react-scripts/bin/react-scripts.js start",
      "node node_modules/.bin/webpack serve",
    ]) {
      expect(looksLikeDevServer(cmd, p), cmd).toBe(true);
    }
    for (const cmd of [
      "npm run build",
      "node node_modules/.bin/vitest",
      "node node_modules/.bin/vite build",
      "node node_modules/.bin/vite preview --port 4173",
      "npm run devtools",
      "/bin/zsh",
      "node node_modules/.bin/next build",
    ]) {
      expect(looksLikeDevServer(cmd, p), cmd).toBe(false);
    }
  });

  it("keeps young processes inside the folder only", async () => {
    const dir = path.resolve("/work/shop");
    const exec = async () => "  21 00:03 pnpm dev\n  22 05:00 pnpm dev\n  23 00:04 npm run dev\n  24 00:01 /bin/zsh\n  25 00:02 npm run dev\n";
    const owners: OwnerLookup = {
      listeners: async () => [],
      cwdOf: async () => null,
      cwdsOf: async () =>
        new Map([
          [21, dir],
          [22, dir],
          [23, path.resolve("/work/other")],
          [25, path.join(dir, ".claude", "worktrees", "feat")],
        ]),
    };
    expect(await findStartingDevServer(project(dir), { platform: "darwin", exec, owners })).toEqual([{ pid: 21, ageS: 3, command: "pnpm dev" }]);
    expect(await findStartingDevServer(project(dir), { platform: "win32", exec, owners })).toEqual([]);
  });

  it.skipIf(!posix)("sees a real dev server process that has not opened its port yet", async (ctx) => {
    const dir = tmp();
    mkdirSync(path.join(dir, "node_modules", ".bin"), { recursive: true });
    const bin = path.join(dir, "node_modules", ".bin", "vite");
    writeFileSync(bin, "setTimeout(() => {}, 30000);\n");
    const child = spawn(process.execPath, [bin], { cwd: dir, stdio: "ignore" });
    children.push(child);
    await new Promise((r) => setTimeout(r, 300));
    if (!lookup) return ctx.skip();
    const found = await findStartingDevServer(project(dir));
    expect(found.map((s) => s.pid)).toContain(child.pid);
  });
});
