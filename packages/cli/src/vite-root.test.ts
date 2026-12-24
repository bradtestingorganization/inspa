import { execFile, execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterAll, expect, it } from "vitest";
import { sampleEnv } from "./data-env.js";
import { viteRootEnv } from "./vite-root.js";

const top = realpathSync(mkdtempSync(path.join(tmpdir(), "inspa vite-root-")));
afterAll(() => rmSync(top, { recursive: true, force: true }));

it("a design's Vite may serve the packages of the project it was made from, and nothing else changes", () => {
  const app = path.join(top, "apps", "web");
  const worktree = path.join(app, ".inspa", "worktrees", "designs", "one");
  const design = path.join(worktree, "apps", "web");
  mkdirSync(path.join(top, ".git"), { recursive: true });
  mkdirSync(path.join(design, "node_modules"), { recursive: true });
  // A monorepo's own marker is in the worktree too, where the packages are not.
  writeFileSync(path.join(worktree, "pnpm-workspace.yaml"), "packages: []\n");
  writeFileSync(path.join(design, "package.json"), "{}");
  expect(viteRootEnv(app)).toEqual({});

  const vite = import.meta.resolve("vite");
  const script = `import fs, { existsSync } from "node:fs"; import { searchForWorkspaceRoot } from ${JSON.stringify(vite)};
    console.log(JSON.stringify([searchForWorkspaceRoot(process.cwd()), fs.existsSync("package.json"), existsSync(${JSON.stringify(path.join(top, "pnpm-workspace.yaml"))})]))`;
  const env = { ...process.env, ...viteRootEnv(design, {}) };
  const out = execFileSync(process.execPath, ["--input-type=module", "-e", script], { cwd: design, env, encoding: "utf8" });
  expect(JSON.parse(out)).toEqual([top, true, false]);
  expect(viteRootEnv(design, { NODE_OPTIONS: "--no-warnings" }).NODE_OPTIONS).toMatch(/^--no-warnings --require "/);
});

it("a design of a Next app gets one --require, which is all Next can hand on to its server", () => {
  const design = path.join(top, "site", ".inspa", "worktrees", "designs", "one");
  mkdirSync(path.join(design, "node_modules"), { recursive: true });
  writeFileSync(path.join(design, "package.json"), JSON.stringify({ dependencies: { next: "16.0.0" } }));
  const env = { ...viteRootEnv(design, {}), ...sampleEnv(design, viteRootEnv(design, {})) };
  expect(env.NODE_OPTIONS?.match(/--require/g)).toHaveLength(1);
});

it("a plugin's own server on a port the original app holds moves over, and a search for a free port still gets its answer", async () => {
  const design = path.join(top, "side", ".inspa", "worktrees", "designs", "one");
  mkdirSync(path.join(design, "node_modules"), { recursive: true });
  writeFileSync(path.join(design, "package.json"), "{}");
  const original = createServer().listen(0, "127.0.0.1");
  await new Promise((ready) => original.once("listening", ready));
  const { port } = original.address() as AddressInfo;
  const script = `import http from "node:http";
    const side = http.createServer().listen(${port}, "127.0.0.1", () => {
      const app = http.createServer().once("error", (e) => {
        console.log(JSON.stringify([side.address().port !== ${port}, e.code]));
        process.exit();
      }).listen(${port}, "127.0.0.1");
    });`;
  const run = (env: Record<string, string>) =>
    promisify(execFile)(process.execPath, ["--input-type=module", "-e", script], { cwd: design, env: { ...process.env, ...env } });
  try {
    await expect(run({})).rejects.toThrow("EADDRINUSE");
    expect(JSON.parse((await run(viteRootEnv(design, {}))).stdout)).toEqual([true, "EADDRINUSE"]);
  } finally {
    original.close();
  }
});

it("a design's pages get Vite's updates from the design, when the original app holds the port Vite sends them over", async () => {
  const design = path.join(top, "updates", ".inspa", "worktrees", "designs", "one");
  mkdirSync(path.join(design, "node_modules"), { recursive: true });
  writeFileSync(path.join(design, "package.json"), "{}");
  const original = createServer().listen(0);
  await new Promise((ready) => original.once("listening", ready));
  const { port } = original.address() as AddressInfo;
  const script = `import { createServer } from ${JSON.stringify(import.meta.resolve("vite"))};
    const vite = await createServer({ configFile: false, logLevel: "silent", appType: "custom", server: { middlewareMode: true, hmr: { port: ${port} } } });
    await new Promise((r) => setTimeout(r, 200));
    const { code } = await vite.transformRequest("/@vite/client");
    const client = Number(/hmrPort = (\\d+)/.exec(code)[1]);
    const socket = new WebSocket("ws://localhost:" + client + "/?token=" + vite.config.webSocketToken, "vite-hmr");
    const first = await new Promise((r) => { socket.onmessage = (e) => r(JSON.parse(e.data).type); socket.onerror = () => r("refused"); });
    console.log(JSON.stringify([client !== ${port}, first]));
    process.exit();`;
  const env = { ...process.env, ...viteRootEnv(design, {}) };
  try {
    const { stdout } = await promisify(execFile)(process.execPath, ["--input-type=module", "-e", script], { cwd: design, env });
    expect(JSON.parse(stdout)).toEqual([true, "connected"]);
  } finally {
    original.close();
  }
});

it("a config that names a package's files by their place finds the project's, and caches stay in the design", () => {
  const app = path.join(top, "paths", "web");
  const worktree = path.join(app, ".inspa", "worktrees", "designs", "one");
  const design = path.join(worktree, "web");
  mkdirSync(path.join(top, "paths", ".git"), { recursive: true });
  for (const dir of ["styles", ".cache"]) mkdirSync(path.join(app, "node_modules", dir), { recursive: true });
  mkdirSync(path.join(top, "paths", "node_modules", "fonts"), { recursive: true });
  mkdirSync(path.join(design, "node_modules"), { recursive: true });
  writeFileSync(path.join(design, "package.json"), "{}");
  const script = `import path, { join } from "node:path";
    console.log(JSON.stringify([path.resolve("node_modules/styles"), join(process.cwd(), "../node_modules/fonts"), path.resolve("node_modules/.cache"), path.resolve("node_modules/none"), path.resolve("src")]))`;
  const env = { ...process.env, ...viteRootEnv(design, {}) };
  const out = execFileSync(process.execPath, ["--input-type=module", "-e", script], { cwd: design, env, encoding: "utf8" });
  expect(JSON.parse(out)).toEqual([
    path.join(app, "node_modules", "styles"),
    path.join(top, "paths", "node_modules", "fonts"),
    path.join(design, "node_modules", ".cache"),
    path.join(design, "node_modules", "none"),
    path.join(design, "src"),
  ]);
});
