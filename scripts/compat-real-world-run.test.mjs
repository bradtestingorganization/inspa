// Unit tests of the real-world apps' run (#229, part 2): scripts/compat/lib/real-world-run.mjs.
// The "app" here is a small Node server written to a temporary folder; nothing reaches the network.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import {
  appEnv,
  devEnv,
  freePort,
  INSTALL_STAMP,
  installApp,
  installKey,
  probeRoutes,
  renderRealWorldReport,
  runCommand,
  startDev,
  stopDev,
  withPort,
} from "./compat/lib/real-world-run.mjs";

const tmp = mkdtempSync(join(tmpdir(), "compat-real-world-run-test-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
let n = 0;
const fresh = () => {
  const dir = join(tmp, `d${n++}`);
  mkdirSync(dir, { recursive: true });
  return dir;
};

const app = (over = {}) => ({
  name: "demo",
  repo: "https://github.com/example/demo",
  sha: "a".repeat(40),
  licence: "MIT",
  framework: "vite-react",
  packageManager: "npm",
  lockfile: "package-lock.json",
  install: ["npm", "ci"],
  dev: ["npm", "run", "dev"],
  routes: ["/"],
  verified: false,
  ...over,
});

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe("env and port", () => {
  it("fills {port} into the dev command and env, and sets PORT", () => {
    expect(withPort("--port={port}", 4000)).toBe("--port=4000");
    expect(devEnv(app({ env: { VITE_APP_PORT: "{port}", MOCKS: "true" } }), 4000)).toEqual({
      PORT: "4000",
      BROWSER: "none",
      VITE_APP_PORT: "4000",
      MOCKS: "true",
    });
  });

  it("drops a coding agent's markers and the harness's NODE_ENV, unless the app sets one", () => {
    const env = appEnv({ PATH: "/bin", CLAUDECODE: "1", CLAUDE_CODE_ENTRYPOINT: "cli", AI_AGENT: "x", CURSOR_AGENT: "1", NODE_ENV: "test" }, app());
    expect(env).toEqual({ PATH: "/bin", NEXT_TELEMETRY_DISABLED: "1", ASTRO_TELEMETRY_DISABLED: "1" });
    expect(appEnv({ NODE_ENV: "development" }, app({ env: { NODE_ENV: "development" } })).NODE_ENV).toBe("development");
  });

  it("finds a free port", async () => {
    const port = await freePort();
    expect(port).toBeGreaterThan(0);
    expect(port).toBeLessThan(65536);
  });
});

describe("installApp", () => {
  it("runs install then setup in the app's folder, once per install key", () => {
    const repoDir = fresh();
    const appDir = repoDir;
    writeFileSync(join(appDir, "package-lock.json"), "{}");
    const pinned = app({ setup: [["cp", ".env.example", ".env"]], env: { MOCKS: "true", VITE_APP_PORT: "{port}" } });
    const run = vi.fn((argv, { cwd, env }) => {
      expect(cwd).toBe(appDir);
      expect(env.MOCKS).toBe("true");
      expect(env.VITE_APP_PORT).toBeUndefined();
      if (argv[0] === "npm") mkdirSync(join(appDir, "node_modules"), { recursive: true });
      return { argv, code: 0, ms: 3, tail: "" };
    });
    const first = installApp(pinned, { repoDir, appDir, run, env: { PATH: process.env.PATH } });
    expect(first).toMatchObject({ ok: true, cached: false, error: null });
    expect(run.mock.calls.map((c) => c[0])).toEqual([
      ["npm", "ci"],
      ["cp", ".env.example", ".env"],
    ]);
    expect(JSON.parse(readFileSync(join(repoDir, INSTALL_STAMP), "utf8")).key).toBe(installKey(pinned, appDir));

    expect(installApp(pinned, { repoDir, appDir, run }).cached).toBe(true);
    expect(run).toHaveBeenCalledTimes(2);
    // A new lockfile or recipe installs again.
    writeFileSync(join(appDir, "package-lock.json"), '{"v":2}');
    expect(installApp(pinned, { repoDir, appDir, run }).cached).toBe(false);
    expect(installApp({ ...pinned, install: ["npm", "install"] }, { repoDir, appDir, run }).cached).toBe(false);
  });

  it("stops at the first failing step and keeps the end of its output", () => {
    const repoDir = fresh();
    const run = (argv) => ({ argv, code: argv[0] === "npx" ? 1 : 0, ms: 1, tail: argv[0] === "npx" ? "P1012 schema error" : "" });
    const r = installApp(app({ setup: [["npx", "prisma", "migrate", "deploy"], ["never"]] }), { repoDir, appDir: repoDir, run });
    expect(r).toMatchObject({ ok: false, error: "setup `npx prisma migrate deploy` exited 1" });
    expect(r.steps).toHaveLength(2);
    expect(r.steps[1].tail).toBe("P1012 schema error");
    expect(existsSync(join(repoDir, INSTALL_STAMP))).toBe(false);
  });

  it("runCommand reports a missing program instead of throwing", () => {
    const r = runCommand(["definitely-not-a-program-xyz"], { cwd: fresh(), env: process.env });
    expect(r.code).not.toBe(0);
    expect(r.tail).toMatch(/ENOENT/);
  });
});

/** An app whose dev command is a Node server: `/` is a page, `/data` is JSON, anything else 404. */
function serverApp({ listen = "process.env.PORT", print = "" } = {}) {
  const dir = fresh();
  writeFileSync(
    join(dir, "server.mjs"),
    `import { createServer } from "node:http";
const s = createServer((req, res) => {
  if (req.url === "/") { res.setHeader("content-type", "text/html"); res.end("<!doctype html><h1>hi</h1>"); }
  else if (req.url === "/old") { res.statusCode = 302; res.setHeader("location", "/"); res.end(); }
  else if (req.url === "/data") { res.setHeader("content-type", "application/json"); res.end("{}"); }
  else { res.statusCode = 404; res.end("nope"); }
});
s.listen(Number(${listen}), "127.0.0.1", () => console.log(${print ? `\`${print}\`.replace("PORT", s.address().port)` : '"ready"'}));
`,
  );
  return { dir, pinned: app({ dev: [process.execPath, "server.mjs"] }) };
}

describe("startDev, probeRoutes and stopDev", () => {
  it("starts the dev command on the given port, opens the routes, and stops its process group", async () => {
    const { dir, pinned } = serverApp();
    const port = await freePort();
    const spawned = [];
    const server = await startDev(pinned, dir, { port, timeoutMs: 20_000, pollMs: 100, onSpawn: (c) => spawned.push(c.pid) });
    try {
      expect(server.url).toBe(`http://localhost:${port}`);
      expect(spawned).toEqual([server.child.pid]);
      const routes = await probeRoutes(server.url, ["/", "/old", "/data", "/gone"]);
      expect(routes.map((r) => [r.route, r.status, r.ok])).toEqual([
        ["/", 200, true],
        ["/old", 200, true],
        ["/data", 200, false],
        ["/gone", 404, false],
      ]);
      expect(routes[2].error).toContain("not an HTML page");
      expect(routes[3].error).toBe("HTTP 404");
    } finally {
      await stopDev(server.child);
    }
    expect(alive(server.child.pid)).toBe(false);
  });

  it("follows the local URL a dev server prints when it ignores the port, colour codes and all", async () => {
    const { dir, pinned } = serverApp({ listen: "0", print: "  Local: http://localhost:\\u001b[1mPORT\\u001b[22m/" });
    const server = await startDev(pinned, dir, { port: await freePort(), timeoutMs: 20_000, pollMs: 100 });
    try {
      expect(server.url).toMatch(/^http:\/\/localhost:\d+$/);
      expect((await probeRoutes(server.url, ["/"]))[0].ok).toBe(true);
    } finally {
      await stopDev(server.child);
    }
  });

  it("fails when the dev command exits before its server answers", async () => {
    const dir = fresh();
    const pinned = app({ dev: [process.execPath, "-e", "console.error('missing .env'); process.exit(3)"] });
    const err = await startDev(pinned, dir, { port: await freePort(), timeoutMs: 20_000, pollMs: 100 }).catch((e) => e);
    expect(err.message).toMatch(/exited \(code 3\) before its server answered/);
    expect(err.message).toContain("missing .env");
    await stopDev(err.child);
  });

  it("fails when nothing answers in time", async () => {
    const dir = fresh();
    const pinned = app({ dev: [process.execPath, "-e", "setInterval(() => {}, 1000)"] });
    const err = await startDev(pinned, dir, { port: await freePort(), timeoutMs: 600, pollMs: 100 }).catch((e) => e);
    expect(err.message).toMatch(/did not answer on port \d+ within 1s/);
    await stopDev(err.child);
    expect(alive(err.child.pid)).toBe(false);
  });
});

describe("renderRealWorldReport", () => {
  it("has one row per app and says which frameworks have no app", () => {
    const text = renderRealWorldReport(
      [
        {
          name: "ok-app",
          framework: "astro-react",
          sha: "b".repeat(40),
          ok: true,
          install: { ok: true, cached: true },
          dev: { ok: true, readyMs: 2400 },
          routes: [{ route: "/", ok: true }],
        },
        {
          name: "bad-app",
          framework: "next-app",
          sha: "c".repeat(40),
          ok: false,
          error: "dev: a | b\nmore",
          install: { ok: true, cached: false, ms: 65_000 },
          dev: { ok: false },
          routes: [],
        },
      ],
      { missing: ["next-pages"] },
    );
    expect(text).toContain("Real-world apps: 1/2 passed");
    expect(text).toContain("| ok-app | astro-react | `bbbbbbbbbbbb` | cached | 2.4s | / ok | - | - | - | pass |");
    expect(text).toContain("| bad-app | next-app | `cccccccccccc` | 65s | failed | - | - | - | - | **fail** (infra, dev): dev: a \\| b |");
    expect(text).toContain("No app yet for: next-pages");
  });
});
