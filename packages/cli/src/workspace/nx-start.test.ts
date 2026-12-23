// Starting an Nx app (#1610): only with the Nx the workspace has installed. Nothing is ever downloaded:
// no `npx`, `dlx` or `bunx` is spawned, and without `node_modules/.bin/nx` the start is refused in plain words.
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { planDevServer } from "../attach/connect.js";
import type { SpawnFn } from "../attach/start.js";
import { startDevServer } from "../attach/start.js";
import { run } from "../index.js";
import { devStartFor, pickApp } from "./pick.js";

/** Commands that fetch and run a package that is not installed. */
const CAN_INSTALL = /(^|[\\/\s])(npx|pnpx|bunx|dlx|npm\s+exec|npm\s+x|yarn\s+dlx|pnpm\s+dlx)(\.cmd)?(\s|$)/;

describe.skipIf(process.platform === "win32")("starting an Nx app never downloads Nx", () => {
  let tmp: string;
  let root: string;
  let cache: string;
  const write = (file: string, text: string) => {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), text);
  };
  const project = (name: string, targets: Record<string, unknown>) => JSON.stringify({ name, projectType: "application", targets });
  const out = () => undefined;
  const nothingRunning = async () => ({ server: null, reason: "nothing answers", checked: [] });

  beforeEach(() => {
    tmp = realpathSync(mkdtempSync(path.join(tmpdir(), "inspa-nx-start-")));
    root = path.join(tmp, "org");
    cache = path.join(tmp, "npm-cache");
    mkdirSync(cache);
    // Any package manager a child might still reach has an empty cache and a registry nobody listens on.
    vi.stubEnv("npm_config_cache", cache);
    vi.stubEnv("npm_config_registry", "http://127.0.0.1:9");
    vi.stubEnv("npm_config_offline", "");
    vi.stubEnv("INSPA_CONFIG_DIR", path.join(tmp, "config"));
    write(".git/HEAD", "ref: refs/heads/main\n");
    write("nx.json", "{}");
    write(
      "package.json",
      JSON.stringify({ name: "org", dependencies: { react: "^19.0.0" }, devDependencies: { vite: "^6.0.0", nx: "^20.0.0", "@nx/vite": "^20.0.0" } }),
    );
    for (const [name, port] of [
      ["shop", 5869],
      ["portal", 5870],
    ] as const) {
      write(`apps/${name}/project.json`, project(name, { serve: { executor: "@nx/vite:dev-server" }, build: { executor: "@nx/vite:build" } }));
      write(`apps/${name}/vite.config.ts`, `export default { server: { port: ${port} } };\n`);
      write(`apps/${name}/index.html`, "<div id=root></div>\n");
    }
    write("libs/docs/project.json", project("docs", { build: { executor: "@nx/vite:build" }, lint: { executor: "@nx/eslint:lint" } }));
    write("libs/docs/vite.config.ts", "export default { server: { port: 5871 } };\n");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(tmp, { recursive: true, force: true });
  });

  const io = () => {
    const said = { out: "", err: "" };
    return { said, io: { out: (t: string) => void (said.out += t), err: (t: string) => void (said.err += t) } };
  };

  it("without Nx installed: says so, says to install first, starts nothing and fetches nothing", async () => {
    const picked = await pickApp({ cwd: root, app: "shop", out });
    const start = devStartFor(picked);
    expect(start.run).toBeUndefined();
    expect(start.cannotStart).toContain("Nx is not installed in this workspace");
    expect(start.cannotStart).toContain(`no node_modules/.bin/nx in ${root}`);
    expect(start.cannotStart).toContain("shop:serve");
    expect(start.cannotStart).toMatch(/Install the workspace's dependencies first \(npm install in /);
    expect(start.cannotStart).toContain("--url http://localhost:5869");

    // Through the planner with the real starter: a spawn would fail the test.
    const spawned: string[] = [];
    const spawn: SpawnFn = (command, args) => {
      spawned.push([command, ...args].join(" "));
      throw new Error("nothing may be spawned");
    };
    const plan = planDevServer({ cwd: picked.dir, out, ...start, find: nothingRunning, start: (p, o) => startDevServer(p, { ...o, spawn }) });
    await expect(plan.connect()).rejects.toThrow(/Nx is not installed in this workspace/);
    expect(spawned).toEqual([]);

    // And the CLI itself, for real, by name and from the app's folder: exit 1, the same words, an untouched cache.
    for (const [argv, cwd] of [
      [["canvas", "--no-open", "--app", "shop"], root],
      [["canvas", "--no-open"], path.join(root, "apps", "portal")],
    ] as const) {
      const { said, io: cli } = io();
      expect(await run(argv, cli, cwd)).toBe(1);
      expect(said.err).toMatch(/^inspa: Nx is not installed in this workspace/);
      expect(said.err).not.toContain("package.json has no");
      expect(said.out).not.toContain("Starting your dev server");
    }
    expect(readdirSync(cache)).toEqual([]);
    expect(existsSync(path.join(root, "node_modules"))).toBe(false);
  }, 60_000);

  it("with Nx installed: runs the workspace's own binary at the root, with no command that could install", async () => {
    // A stand-in for the workspace's nx: records how it was called and serves like a dev server would.
    const bin = path.join(root, "node_modules", ".bin", "nx");
    mkdirSync(path.dirname(bin), { recursive: true });
    writeFileSync(
      bin,
      `#!${process.execPath}
const fs = require("node:fs");
fs.writeFileSync(${JSON.stringify(path.join(tmp, "called.json"))}, JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd(), registry: process.env.npm_config_registry }));
require("node:http").createServer((_q, r) => r.end("ok")).listen(0, "127.0.0.1", function () {
  console.log("  Local:   http://127.0.0.1:" + this.address().port + "/");
});
`,
    );
    chmodSync(bin, 0o755);

    const picked = await pickApp({ cwd: root, app: "shop", out });
    const start = devStartFor(picked);
    expect(start.cannotStart).toBeUndefined();
    expect(start.run).toEqual({ command: bin, args: ["run", "shop:serve"], cwd: root, label: "nx run shop:serve" });

    const spawned: string[] = [];
    const { spawn: realSpawn } = await import("node:child_process");
    const spawn: SpawnFn = (command, args, options) => {
      spawned.push([command, ...args].join(" "));
      return realSpawn(command, args, options);
    };
    const lines: string[] = [];
    const plan = planDevServer({
      cwd: picked.dir,
      out: (t) => void lines.push(t),
      ...start,
      find: nothingRunning,
      start: (p, o) => startDevServer(p, { ...o, spawn }),
    });
    const dev = await plan.connect();
    try {
      expect(dev.how).toBe("started");
      expect(lines[0]).toBe(`Starting your dev server (nx run shop:serve, in ${root})...\n`);
      expect(spawned).toEqual([`${bin} run shop:serve`]);
      for (const line of spawned) expect(line).not.toMatch(CAN_INSTALL);
      const called = JSON.parse(readFileSync(path.join(tmp, "called.json"), "utf8")) as { argv: string[]; cwd: string; registry: string };
      expect(called).toEqual({ argv: ["run", "shop:serve"], cwd: root, registry: "http://127.0.0.1:9" });
      expect((await fetch(dev.url)).status).toBe(200);
    } finally {
      await dev.stop();
    }
    expect(readdirSync(cache)).toEqual([]);
  }, 60_000);

  it("the guard itself: the forms that can install are caught, the local ones are not", () => {
    for (const line of ["npx nx run a:serve", "pnpm dlx nx run a:serve", "bunx nx", "yarn dlx nx", "npm exec nx", "/usr/local/bin/npx nx"])
      expect(line).toMatch(CAN_INSTALL);
    for (const line of ["/repo/node_modules/.bin/nx run a:serve", "pnpm run dev", "npm run dev", "yarn run dev", "bun run dev"])
      expect(line).not.toMatch(CAN_INSTALL);
  });

  it("an Nx project with no dev-server target: names the project and its targets, not a package.json", async () => {
    const dir = path.join(root, "libs", "docs");
    const picked = await pickApp({ cwd: dir, out });
    expect(picked).toMatchObject({ dir, app: null });
    const start = devStartFor(picked);
    expect(start.run).toBeUndefined();
    expect(start.cannotStart).toContain(
      "The Nx project docs (libs/docs) has the targets build, lint, and none of them is a dev server Inspa knows how to start.",
    );
    expect(start.cannotStart).toMatch(/"dev" or "serve" target/);
    expect(start.cannotStart).toContain("pass its address with --url: inspa --url http://localhost:5871");

    const { said, io: cli } = io();
    expect(await run(["canvas", "--no-open"], cli, dir)).toBe(1);
    expect(said.err).toMatch(/^inspa: The Nx project docs \(libs\/docs\) has the targets build, lint/);
    expect(said.err).not.toContain("package.json");
    expect(readdirSync(cache)).toEqual([]);
  }, 60_000);

  it("a project with its own dev script, or outside Nx, gets no special treatment", async () => {
    write(
      "apps/shop/package.json",
      JSON.stringify({ name: "shop", scripts: { dev: "vite" }, dependencies: { react: "^19.0.0" }, devDependencies: { vite: "^6.0.0" } }),
    );
    expect(devStartFor(await pickApp({ cwd: path.join(root, "apps", "shop"), out }))).toEqual({});
    const solo = path.join(tmp, "solo");
    mkdirSync(solo);
    writeFileSync(path.join(solo, "package.json"), JSON.stringify({ name: "solo" }));
    expect(devStartFor(await pickApp({ cwd: solo, out }))).toEqual({});
  });
});
