/**
 * #1662: on the usual ports too, a Vite-family server must prove it serves this checkout. Its process running in
 * the project folder is not enough: `vite ../copy`, run from here, serves another copy's code.
 * Real processes, real lsof; a stand-in Vite that hands out files by absolute path (`/@fs`) only from the folder it
 * serves, as Vite does.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { nodeDetectFs, type DetectedProject } from "../detect/index.js";
import { planDevServer } from "./connect.js";
import { viteFsPath } from "./find.js";
import { findRunningDevServer, platformOwnerLookup } from "./index.js";

const posix = process.platform !== "win32";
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

/** An app checkout: package.json, index.html naming /src/main.tsx, and that module. Copies are byte-identical. */
function app(dir: string, name: string): string {
  mkdirSync(path.join(dir, "src"), { recursive: true });
  writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name, scripts: { dev: "vite" } }) + "\n");
  writeFileSync(path.join(dir, "index.html"), '<!doctype html><div id="root"></div><script type="module" src="/src/main.tsx"></script>\n');
  writeFileSync(path.join(dir, "src", "main.tsx"), 'import { createRoot } from "react-dom/client";\ncreateRoot(document.getElementById("root")!);\n');
  return dir;
}

/**
 * How the stand-in Vite is configured: `base`, files `server.fs.deny` blocks, the only folders `server.fs.allow`
 * lets out, the workspace root (Vite hands out every package of a workspace by path, not only the one it serves),
 * and `noUrl` for a server that does not answer `?url`.
 */
interface ViteConfig {
  base?: string;
  deny?: string[];
  allow?: string[];
  workspace?: string;
  noUrl?: boolean;
}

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

/**
 * `node <cwd>/node_modules/.bin/<bin> dev`, run in `cwd`, serving `root`. The Vite stand-in behaves as Vite does:
 * `/` redirects to the base, files by absolute path (`<base>@fs/...`) only from inside `root` (or its workspace) and
 * as the config allows, the path decoded with `decodeURI`, `?raw` as `export default "<text>"`, and `?url&import` as
 * `export default "<url>"`: root-relative for a path inside `root`, `/@fs/<path>` otherwise, existing or not.
 */
async function serve(cwd: string, root: string, bin: "vite" | "next", config: ViteConfig = {}): Promise<{ pid: number; port: number } | null> {
  const script = `
    const http = require("node:http"), fs = require("node:fs"), path = require("node:path");
    const root = ${JSON.stringify(root)}, cfg = ${JSON.stringify(config)}, base = cfg.base || "/";
    const s = http.createServer((q, r) => {
      const [p, query] = q.url.split("?");
      if (${JSON.stringify(bin)} === "vite") {
        if (base !== "/" && p === "/") return r.writeHead(302, { location: base }).end();
        if (p === base + "@vite/client") return r.writeHead(200, { "content-type": "text/javascript" }).end("export {}");
        if (p.startsWith(base + "@fs/")) {
          let file;
          try { file = decodeURI(p.slice(base.length + 3)); } catch { return r.writeHead(400).end(); }
          const rel = path.relative(root, file);
          const outside = path.relative(cfg.workspace || root, file).startsWith("..");
          const blocked = outside || (cfg.deny || []).includes(path.basename(file)) || (cfg.allow && !cfg.allow.some((a) => rel === a || rel.startsWith(a + "/")));
          if (blocked) return r.writeHead(403).end("denied");
          if (query === "url&import" && !cfg.noUrl) {
            const url = rel.startsWith("..") ? base + "@fs" + file : base + rel.split(path.sep).join("/");
            return r.writeHead(200, { "content-type": "text/javascript" }).end("export default " + JSON.stringify(encodeURI(url)) + ";\\n//# sourceMappingURL=data:application/json;base64,e30=");
          }
          if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return r.writeHead(200, { "content-type": "text/html" }).end("<!doctype html><title>fallback</title>");
          const text = fs.readFileSync(file, "utf8");
          return query === "raw" ? r.writeHead(200, { "content-type": "text/javascript" }).end("export default " + JSON.stringify(text)) : r.writeHead(200).end(text);
        }
        if (p !== base) return r.writeHead(404).end();
        return r.writeHead(200, { "content-type": "text/html" }).end('<!doctype html><script type="module" src="' + base + '@vite/client"></script><script type="module" src="' + base + 'src/main.tsx"></script>');
      }
      if (p.startsWith("/@fs/")) return r.writeHead(403).end("denied");
      r.writeHead(200, { "content-type": "text/html" }).end('<!doctype html><script src="/_next/static/chunks/main.js"></script>');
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

const lookup = posix ? platformOwnerLookup() : null;

function layout(): { here: string; copy: string } {
  const base = realpathSync(mkdtempSync(path.join(tmpdir(), "inspa-1662-")));
  dirs.push(base);
  return { here: app(path.join(base, "APP"), "shop"), copy: app(path.join(base, "APP-COPY"), "shop") };
}

describe.skipIf(!posix)("the usual ports: a Vite server must serve this checkout (#1662)", () => {
  it("QA's repro: `vite ../APP-COPY` run from APP is not attached to; Inspa starts its own and says why", async (ctx) => {
    const { here, copy } = layout();
    const server = await serve(here, copy, "vite");
    if (!server || !(await lookup!.listeners(server.port)).some((l) => l.pid === server.pid)) return ctx.skip();
    const p = project(here, { port: server.port });
    const found = await findRunningDevServer(p, { ports: [server.port], hosts: ["127.0.0.1"], fs: nodeDetectFs });
    expect(found.server).toBeNull();
    expect(found.checked[0]).toMatchObject({ verdict: "unconfirmed", pid: server.pid });

    const lines: string[] = [];
    const plan = planDevServer({
      cwd: here,
      out: (t) => void lines.push(t),
      detect: () => p,
      repo: () => null,
      starting: async () => [],
      find: (proj, o) => findRunningDevServer(proj, { ...o, ports: [server.port], hosts: ["127.0.0.1"] }),
      start: async () => ({
        kind: "started",
        owned: true,
        url: "http://localhost:5199",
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
    expect(text).toContain(`Note: a dev server of this folder is already running at http://localhost:${server.port}/ (process ${server.pid}:`);
    expect(text).toContain(`inspa --url http://localhost:${server.port}/`);
  });

  it("the project's own Vite server on a usual port is still attached to", async (ctx) => {
    const { here } = layout();
    const server = await serve(here, here, "vite");
    if (!server || !(await lookup!.listeners(server.port)).some((l) => l.pid === server.pid)) return ctx.skip();
    const found = await findRunningDevServer(project(here, { port: server.port }), { ports: [server.port], hosts: ["127.0.0.1"], fs: nodeDetectFs });
    expect(found.server).toMatchObject({ port: server.port, pid: server.pid, verifiedBy: "cwd" });
  });

  // QA round 3: the project's own server, its config moving or blocking files, is still the project's.
  const configs: [string, ViteConfig][] = [
    ["base: /base/", { base: "/base/" }],
    ["server.fs { strict: true, allow: ['src', 'node_modules'] }", { allow: ["src", "node_modules"] }],
    ["server.fs.deny ['.env', 'package.json']", { deny: [".env", "package.json"] }],
  ];
  for (const [name, config] of configs) {
    for (const usual of [true, false]) {
      it(`the project's own Vite with ${name} is attached to, on ${usual ? "a usual" : "an unusual"} port`, async (ctx) => {
        const { here } = layout();
        const server = await serve(here, here, "vite", config);
        if (!server || !(await lookup!.listeners(server.port)).some((l) => l.pid === server.pid)) return ctx.skip();
        const p = project(here);
        const found = usual
          ? await findRunningDevServer({ ...p, port: server.port }, { ports: [server.port], hosts: ["127.0.0.1"], fs: nodeDetectFs })
          : await findRunningDevServer(p, { fs: nodeDetectFs });
        expect(found.server, found.reason).toMatchObject({ port: server.port, pid: server.pid });
      });
    }
  }

  // ... and the wrong checkouts still are not, on either kind of port.
  const wrong: [string, (base: string, here: string, copy: string) => { cwd: string; root: string }][] = [
    ["`vite ../APP-COPY` run from APP", (_b, here, copy) => ({ cwd: here, root: copy })],
    [
      "a nested git worktree of APP",
      (_b, here) => {
        const wt = app(path.join(here, ".claude", "worktrees", "feat"), "shop");
        writeFileSync(path.join(wt, ".git"), "gitdir: ../../../.git/worktrees/feat\n");
        return { cwd: wt, root: wt };
      },
    ],
    ["a sibling copy of APP", (_b, _h, copy) => ({ cwd: copy, root: copy })],
  ];
  for (const [name, where] of wrong) {
    for (const usual of [true, false]) {
      it(`${name} is not attached to, on ${usual ? "a usual" : "an unusual"} port`, async (ctx) => {
        const { here, copy } = layout();
        const { cwd, root } = where(path.dirname(here), here, copy);
        const server = await serve(cwd, root, "vite");
        if (!server || !(await lookup!.listeners(server.port)).some((l) => l.pid === server.pid)) return ctx.skip();
        const p = project(here);
        const found = usual
          ? await findRunningDevServer({ ...p, port: server.port }, { ports: [server.port], hosts: ["127.0.0.1"], fs: nodeDetectFs })
          : await findRunningDevServer(p, { fs: nodeDetectFs });
        expect(found.server).toBeNull();
      });
    }
  }

  // QA round 4, defect 1: Vite decodes with decodeURI, so `& + @ , = ; $` must reach it unescaped.
  const names = ["app&amp", "a+b", "x@2,y=z;w$", "my app é", "100%20x", "(1)[x]", "it's ~new!*"];
  it("viteFsPath: every awkward folder name comes back from decodeURI as it was", () => {
    for (const name of names) {
      const dir = path.join(path.sep, "home", "me", name, "src");
      const url = viteFsPath(dir);
      expect(decodeURI(url), name).toBe(dir.split(path.sep).join("/"));
      expect(url, name).not.toMatch(/[?# ]/);
    }
    expect(viteFsPath(["", "C:", "Users", "me", "app"].join(path.sep))).toBe("/C:/Users/me/app"); // the drive's colon stays
    expect(viteFsPath(path.join(path.sep, "a?b", "c#d"))).toBe("/a%3Fb/c%23d"); // never a query or a fragment
  });
  for (const name of names) {
    it(`the project's own Vite server in a folder named ${JSON.stringify(name)} is attached to`, async (ctx) => {
      const base = realpathSync(mkdtempSync(path.join(tmpdir(), "inspa-1662-")));
      dirs.push(base);
      const here = app(path.join(base, name), "shop");
      const server = await serve(here, here, "vite");
      if (!server || !(await lookup!.listeners(server.port)).some((l) => l.pid === server.pid)) return ctx.skip();
      const found = await findRunningDevServer(project(here, { port: server.port }), { ports: [server.port], hosts: ["127.0.0.1"], fs: nodeDetectFs });
      expect(found.server, found.unconfirmed?.[0]?.why ?? found.reason).toMatchObject({ port: server.port, pid: server.pid, verifiedBy: "cwd" });
    });
  }

  // QA round 4, defect 2: in a workspace Vite hands out every package's files by path, so that alone proves nothing.
  function workspace(): { top: string; a: string; b: string } {
    const top = realpathSync(mkdtempSync(path.join(tmpdir(), "inspa-1662-")));
    dirs.push(top);
    writeFileSync(path.join(top, "package.json"), JSON.stringify({ name: "mono", private: true, workspaces: ["packages/*"] }) + "\n");
    // Same index.html and entry module in both packages, as two apps made from one template have.
    return { top, a: app(path.join(top, "packages", "a"), "mono-a"), b: app(path.join(top, "packages", "b"), "mono-b") };
  }
  for (const usual of [true, false]) {
    it(`in a workspace, \`vite ../b\` run from package a is not attached to, on ${usual ? "a usual" : "an unusual"} port`, async (ctx) => {
      const { top, a, b } = workspace();
      const server = await serve(a, b, "vite", { workspace: top });
      if (!server || !(await lookup!.listeners(server.port)).some((l) => l.pid === server.pid)) return ctx.skip();
      const p = project(a);
      const found = usual
        ? await findRunningDevServer({ ...p, port: server.port }, { ports: [server.port], hosts: ["127.0.0.1"], fs: nodeDetectFs })
        : await findRunningDevServer(p, { fs: nodeDetectFs });
      expect(found.server).toBeNull();
      const why = found.unconfirmed?.[0]?.why ?? found.checked.map((c) => c.reason).join(" ");
      expect(why).toContain(
        "hands out this folder's package.json by its path, but the folder it serves is not this folder or a folder that is part of this project",
      );
      expect(why).not.toContain("workspace"); // only what was seen
    });
    it(`in a workspace, package a's own server is attached to, on ${usual ? "a usual" : "an unusual"} port`, async (ctx) => {
      const { top, a } = workspace();
      const server = await serve(a, a, "vite", { workspace: top });
      if (!server || !(await lookup!.listeners(server.port)).some((l) => l.pid === server.pid)) return ctx.skip();
      const p = project(a);
      const found = usual
        ? await findRunningDevServer({ ...p, port: server.port }, { ports: [server.port], hosts: ["127.0.0.1"], fs: nodeDetectFs })
        : await findRunningDevServer(p, { fs: nodeDetectFs });
      expect(found.server, found.unconfirmed?.[0]?.why ?? found.reason).toMatchObject({ port: server.port, pid: server.pid });
    });
  }

  it("in a workspace with package.json blocked, the identical entry module of package b does not pass for a's", async (ctx) => {
    const { top, a, b } = workspace();
    const server = await serve(a, b, "vite", { workspace: top, deny: ["package.json"] });
    if (!server || !(await lookup!.listeners(server.port)).some((l) => l.pid === server.pid)) return ctx.skip();
    const found = await findRunningDevServer(project(a, { port: server.port }), { ports: [server.port], hosts: ["127.0.0.1"], fs: nodeDetectFs });
    expect(found.server).toBeNull();
    expect(found.unconfirmed?.[0]?.why ?? "").toContain(
      "hands out this folder's src/main.tsx by its path, but the folder it serves is not this folder or a folder that is part of this project",
    );
  });

  it("a server whose root is the folder above (the workspace's own app) is not attached to from package a", async (ctx) => {
    const { top, a } = workspace();
    app(top, "mono");
    writeFileSync(path.join(top, "package.json"), JSON.stringify({ name: "mono", private: true, workspaces: ["packages/*"] }) + "\n");
    const server = await serve(a, top, "vite", { workspace: top });
    if (!server || !(await lookup!.listeners(server.port)).some((l) => l.pid === server.pid)) return ctx.skip();
    const found = await findRunningDevServer(project(a, { port: server.port }), { ports: [server.port], hosts: ["127.0.0.1"], fs: nodeDetectFs });
    expect(found.server).toBeNull();
    expect(found.unconfirmed?.[0]?.why ?? "").toContain(`the folder it serves is ${top}, above this folder`);
  });

  it('`root: "client"`: a server whose root is a folder of this project below it is still attached to', async (ctx) => {
    const base = realpathSync(mkdtempSync(path.join(tmpdir(), "inspa-1662-")));
    dirs.push(base);
    const here = path.join(base, "APP");
    app(path.join(here, "client"), "unused");
    rmSync(path.join(here, "client", "package.json"));
    writeFileSync(path.join(here, "package.json"), JSON.stringify({ name: "shop", scripts: { dev: "vite" } }) + "\n");
    const server = await serve(here, path.join(here, "client"), "vite", { workspace: here });
    if (!server || !(await lookup!.listeners(server.port)).some((l) => l.pid === server.pid)) return ctx.skip();
    const found = await findRunningDevServer(project(here, { port: server.port }), { ports: [server.port], hosts: ["127.0.0.1"], fs: nodeDetectFs });
    expect(found.server, found.unconfirmed?.[0]?.why ?? found.reason).toMatchObject({ port: server.port, pid: server.pid, verifiedBy: "cwd" });
    expect(found.checked.find((c) => c.verdict === "accepted")?.reason).toContain("the folder it serves is this project's client");
  });

  // QA round 5: the project's own server whose config `root` is any folder of the project, however deep or late in
  // the alphabet. The stand-in serves that folder and may read the whole project, as Vite does (its package root).
  function rooted(rel: string, others: string[] = [], configText: string | null = null): { here: string; root: string; config: string | null } {
    const base = realpathSync(mkdtempSync(path.join(tmpdir(), "inspa-1662-")));
    dirs.push(base);
    const here = path.join(base, "APP");
    const root = app(path.join(here, ...rel.split("/")), "unused");
    rmSync(path.join(root, "package.json"));
    writeFileSync(path.join(here, "package.json"), JSON.stringify({ name: "shop", scripts: { dev: "vite" } }) + "\n");
    for (const o of others) mkdirSync(path.join(here, ...o.split("/")), { recursive: true });
    if (configText !== null) writeFileSync(path.join(here, "vite.config.js"), configText);
    return { here, root, config: configText === null ? null : "vite.config.js" };
  }
  const seq = (n: number, f: (i: number) => string) => Array.from({ length: n }, (_, i) => f(i + 1));
  const two = (i: number) => String(i).padStart(2, "0");
  const layouts: [string, string, string[], string | null][] = [
    ['three levels down (`root: "src/main/frontend"`)', "src/main/frontend", [], 'export default { root: "src/main/frontend" };\n'],
    ['`root: "zclient"` beside 45 other top-level folders', "zclient", seq(45, (i) => `a${two(i)}`), 'export default { root: "zclient" };\n'],
    [
      '`root: "web/client"` after 45 second-level folders',
      "web/client",
      ["assets", "docs", "lib"].flatMap((d) => seq(15, (i) => `${d}/m${two(i)}`)),
      'export default { root: "web/client" };\n',
    ],
    [
      "a root the config computes, not names (no plain string), three levels down",
      "src/main/frontend",
      seq(45, (i) => `a${two(i)}`),
      'export default { root: ["src", "main", "front" + "end"].join("/") };\n',
    ],
    ["six levels down, no config file", "a/b/c/d/e/frontend", [], null],
    [
      "in a wide tree (300 folders in three levels), last in every order",
      "zz/zz/zclient",
      seq(10, (i) => `d${two(i)}`)
        .flatMap((d) => seq(10, (i) => `${d}/e${two(i)}`))
        .flatMap((d) => [d, `${d}/f01`, `${d}/f02`]),
      null,
    ],
  ];
  for (const [name, rel, others, configText] of layouts) {
    for (const usual of [true, false]) {
      it(`the project's own Vite server with its root ${name} is attached to, on ${usual ? "a usual" : "an unusual"} port`, async (ctx) => {
        const { here, root, config } = rooted(rel, others, configText);
        const server = await serve(here, root, "vite", { workspace: here });
        if (!server || !(await lookup!.listeners(server.port)).some((l) => l.pid === server.pid)) return ctx.skip();
        const p = project(here, { configFile: config });
        const found = usual
          ? await findRunningDevServer({ ...p, port: server.port }, { ports: [server.port], hosts: ["127.0.0.1"], fs: nodeDetectFs })
          : await findRunningDevServer(p, { fs: nodeDetectFs });
        expect(found.server, found.unconfirmed?.[0]?.why ?? found.reason).toMatchObject({ port: server.port, pid: server.pid });
        expect(found.checked.find((c) => c.verdict === "accepted")?.reason).toContain(
          `the folder it serves is this project's ${rel.split("/").join(path.sep)}`,
        );
      });
    }
  }

  it("a root without an index.html (a framework's own page), deep in the project, is found by the folders that have none below them", async (ctx) => {
    const { here, root } = rooted("apps/site/web");
    rmSync(path.join(root, "index.html"));
    const server = await serve(here, root, "vite", { workspace: here });
    if (!server || !(await lookup!.listeners(server.port)).some((l) => l.pid === server.pid)) return ctx.skip();
    const found = await findRunningDevServer(project(here, { port: server.port, framework: "astro" }), {
      ports: [server.port],
      hosts: ["127.0.0.1"],
      fs: nodeDetectFs,
    });
    expect(found.server, found.unconfirmed?.[0]?.why ?? found.reason).toMatchObject({ port: server.port, pid: server.pid });
  });

  it("a deep root whose server only lets out its own src (strict fs.allow) is still found: a folder inside it names the root", async (ctx) => {
    const { here, root } = rooted("src/main/frontend");
    writeFileSync(path.join(here, "index.html"), '<!doctype html><script type="module" src="/src/main/frontend/src/main.tsx"></script>\n');
    // package.json at the top is refused; this checkout's entry module (inside the root's src) is handed out.
    const server = await serve(here, root, "vite", { workspace: here, allow: ["src"] });
    if (!server || !(await lookup!.listeners(server.port)).some((l) => l.pid === server.pid)) return ctx.skip();
    const found = await findRunningDevServer(project(here, { port: server.port }), { ports: [server.port], hosts: ["127.0.0.1"], fs: nodeDetectFs });
    expect(found.server, found.unconfirmed?.[0]?.why ?? found.reason).toMatchObject({ port: server.port, pid: server.pid });
  });

  it("a root that is nowhere in a large project is not attached to, and the note says it was not found, not whose it is", async (ctx) => {
    const { top, a, b } = workspace();
    for (const d of seq(12, (i) => `src/m${two(i)}`)) mkdirSync(path.join(a, ...d.split("/")), { recursive: true });
    const server = await serve(a, b, "vite", { workspace: top });
    if (!server || !(await lookup!.listeners(server.port)).some((l) => l.pid === server.pid)) return ctx.skip();
    const found = await findRunningDevServer(project(a, { port: server.port }), { ports: [server.port], hosts: ["127.0.0.1"], fs: nodeDetectFs });
    expect(found.server).toBeNull();
    const why = found.unconfirmed?.[0]?.why ?? "";
    expect(why).toMatch(/the folder it serves is not this folder or a folder that is part of this project \(\d+ asked about\)/);
    expect(why).not.toContain("workspace");
  });

  it("a sub-app below the project (its own package.json), served from the project folder, is not this app", async (ctx) => {
    const base = realpathSync(mkdtempSync(path.join(tmpdir(), "inspa-1662-")));
    dirs.push(base);
    const here = app(path.join(base, "APP"), "shop");
    const sub = app(path.join(here, "examples", "demo"), "demo");
    // Whether its server may read the project (a workspace) or only itself, the project's page is not what it serves.
    for (const config of [{ workspace: here }, {}]) {
      const server = await serve(here, sub, "vite", config);
      if (!server || !(await lookup!.listeners(server.port)).some((l) => l.pid === server.pid)) return ctx.skip();
      const found = await findRunningDevServer(project(here, { port: server.port }), { ports: [server.port], hosts: ["127.0.0.1"], fs: nodeDetectFs });
      expect(found.server, JSON.stringify(config)).toBeNull();
    }
  });

  it("a server that hands out the file but does not answer ?url is not attached to, and the note says so", async (ctx) => {
    const { here } = layout();
    const server = await serve(here, here, "vite", { noUrl: true });
    if (!server || !(await lookup!.listeners(server.port)).some((l) => l.pid === server.pid)) return ctx.skip();
    const found = await findRunningDevServer(project(here, { port: server.port }), { ports: [server.port], hosts: ["127.0.0.1"], fs: nodeDetectFs });
    expect(found.server).toBeNull();
    expect(found.unconfirmed?.[0]?.why ?? "").toContain("did not say (?url) whether this is the folder it serves");
  });

  it("the note says what was seen, not a guess: a server that refuses this folder's files", async (ctx) => {
    const { here, copy } = layout();
    const server = await serve(here, copy, "vite");
    if (!server || !(await lookup!.listeners(server.port)).some((l) => l.pid === server.pid)) return ctx.skip();
    const found = await findRunningDevServer(project(here, { port: server.port }), { ports: [server.port], hosts: ["127.0.0.1"], fs: nodeDetectFs });
    const why = found.unconfirmed?.[0]?.why ?? "";
    expect(why).toContain("would not hand out this folder's files by their path");
    expect(why).toContain("package.json: refused (403)");
    expect(why).toContain("src/main.tsx: refused (403)");
    expect(why).not.toContain("another copy of the app");
  });

  it("Next on a usual port keeps today's rule (its process runs in the app): nothing it serves names its root", async (ctx) => {
    const { here } = layout();
    const server = await serve(here, here, "next");
    if (!server || !(await lookup!.listeners(server.port)).some((l) => l.pid === server.pid)) return ctx.skip();
    const p = project(here, { framework: "next", port: server.port, vite: null, next: { router: "app", turbopack: false } });
    const found = await findRunningDevServer(p, { ports: [server.port], hosts: ["127.0.0.1"], fs: nodeDetectFs });
    expect(found.server).toMatchObject({ port: server.port, pid: server.pid });
  });
});
