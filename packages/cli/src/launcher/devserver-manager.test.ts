import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { getFreePort } from "@inspa/core";
import {
  classifyCrash,
  createDevServerManager,
  devCommand,
  stripAnsi,
  type DevServerManager,
  type DevServerManagerOptions,
  type DevServerStatus,
} from "./devserver-manager.js";

// Tiny local "dev servers". Each prints `pid <n>` first, so the tests can check that nothing is left behind.
const FIXTURES: Record<string, string> = {
  // Listens on --port, with coloured output like a real dev server. GET /die makes it exit(7).
  "listen.cjs": `
    const http = require("node:http");
    const port = Number(process.argv[process.argv.indexOf("--port") + 1]);
    console.log("pid " + process.pid);
    http.createServer((req, res) => {
      res.end("ok " + process.pid);
      if (req.url === "/die") { console.error("fatal: asked to die"); setTimeout(() => process.exit(7), 20); }
    }).listen(port, () => {
      console.log("\\u001b[32m  ready\\u001b[39m in \\u001b[1m12 ms\\u001b[22m");
      process.stdout.write("  Local: http://localhost:" + port + "/\\r\\n");
      if (process.env.TAIL) process.stdout.write("no newline at the end");
    });`,
  // Takes its port from $PORT and listens only after SLOW_MS.
  "slow.cjs": `
    const http = require("node:http");
    console.log("pid " + process.pid);
    console.log("warming up");
    setTimeout(() => http.createServer((_q, r) => r.end("ok")).listen(Number(process.env.PORT)), Number(process.env.SLOW_MS));`,
  // Loses the port it was given and says where it is; its first page takes longer than a second, and only the first request counts.
  "elsewhere.cjs": `
    const http = require("node:http");
    console.log("pid " + process.pid);
    let asked = 0;
    const s = http.createServer((_q, r) => { if (++asked === 1) setTimeout(() => r.end("ok"), 1500); }).listen(0, () => console.log("  Local:   http://localhost:" + s.address().port + "/"));`,
  // Alive, but never listens.
  "never.cjs": `console.log("pid " + process.pid); setInterval(() => {}, 1000);`,
  // Prints a lot, then listens.
  "chatty.cjs": `
    console.log("pid " + process.pid);
    let out = "";
    for (let i = 1; i <= 2500; i++) out += "line " + i + "\\n";
    process.stdout.write(out, () => require("node:http").createServer((_q, r) => r.end("ok")).listen(Number(process.env.PORT)));`,
  // A parent that starts the real server as a child process, like \`npm run dev\` does, and ignores SIGTERM itself.
  "tree.cjs": `
    const { spawn } = require("node:child_process");
    console.log("pid " + process.pid);
    const kid = spawn(process.execPath, [require("node:path").join(__dirname, "listen.cjs"), "--port", process.env.PORT], { stdio: "inherit" });
    kid.on("exit", () => process.exit(0));`,
  "crash-plain.cjs": `console.log("pid " + process.pid); console.log("starting"); console.error("\\u001b[31mboom: the flux capacitor is empty\\u001b[39m"); process.exit(3);`,
  "crash-module.cjs": `console.log("pid " + process.pid); require("not-an-installed-package-1479");`,
  "crash-env.cjs": `console.log("pid " + process.pid); throw new Error("Missing environment variable: DATABASE_URL");`,
  "crash-port.cjs": `
    console.log("pid " + process.pid);
    const net = require("node:net");
    const a = net.createServer().listen(0, "127.0.0.1", () => net.createServer().listen(a.address().port, "127.0.0.1"));`,
  "crash-syntax.cjs": `console.log("pid " + process.pid); require("./broken.cjs");`,
  "broken.cjs": `const a = 1;\nconst b = 2;\nconst c = (;\n`,
  // For the package-manager test: \`npm run dev -- --port <p>\`.
  "package.json": JSON.stringify({ name: "fixture-app", private: true, scripts: { dev: "node listen.cjs" } }),
  // Says which wireframe kit it was given (#713), then serves like listen.cjs.
  "kit.cjs": `console.log("kit " + (process.env.INSPA_KIT_DIR ?? "")); require("./listen.cjs");`,
};

let dir: string;
const managers: DevServerManager[] = [];
const seenPids = new Set<number>();

beforeAll(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "inspa-devserver-manager-")));
  for (const [name, source] of Object.entries(FIXTURES)) writeFileSync(join(dir, name), source);
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function manager(fixture: string, extra: Partial<DevServerManagerOptions> = {}): DevServerManager {
  const m = createDevServerManager({
    dir,
    command: [process.execPath, join(dir, fixture), "--port", "{port}"],
    timeoutMs: 20_000,
    ...extra,
  });
  m.subscribe((line) => {
    const pid = line.match(/^pid (\d+)$/);
    if (pid) seenPids.add(Number(pid[1]));
  });
  managers.push(m);
  return m;
}

const isAlive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

async function waitFor(check: () => boolean, what: string, ms = 10_000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

const pidsOf = (m: DevServerManager) =>
  m
    .logs()
    .flatMap((l) => l.match(/^pid (\d+)$/)?.[1] ?? [])
    .map(Number);
const text = async (url: string) => (await fetch(url)).text();

function canListen(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const srv = createServer();
    srv.once("error", () => resolve(false));
    srv.listen(port, "127.0.0.1", () => srv.close(() => resolve(true)));
  });
}

// Every test must leave no process behind: stop what it started, then check each pid a fixture printed.
afterEach(async () => {
  await Promise.all(managers.splice(0).map((m) => m.stop()));
  await waitFor(() => [...seenPids].every((pid) => !isAlive(pid)), `fixture processes to exit: ${[...seenPids].filter(isAlive).join(", ")}`);
  seenPids.clear();
});

describe("createDevServerManager", () => {
  it("starts on a port it picks, reports running with the url, and stops", async () => {
    const m = manager("listen.cjs");
    expect(m.status()).toEqual({ state: "stopped" });
    expect(m.port()).toBeUndefined();
    const seen: DevServerStatus[] = [];
    const off = m.onStatus((s) => seen.push(s));

    const started = m.start();
    expect(m.status()).toEqual({ state: "starting" });
    const status = await started;
    const port = m.port()!;
    expect(port).toBeGreaterThan(0);
    expect(status).toEqual({ state: "running", url: `http://localhost:${port}/` });
    expect(m.status()).toEqual(status);
    const [pid] = pidsOf(m);
    expect(await text(`http://localhost:${port}/`)).toBe(`ok ${pid}`);

    // A second start() while it runs starts nothing new.
    expect(await m.start()).toEqual(status);
    expect(pidsOf(m)).toEqual([pid]);

    await m.stop();
    expect(m.status()).toEqual({ state: "stopped" });
    expect(isAlive(pid)).toBe(false);
    expect(await canListen(port)).toBe(true);
    off();
    expect(seen.map((s) => s.state)).toEqual(["starting", "running", "stopped"]);
    await m.stop(); // safe to call twice
  });

  it("keeps the port across restarts and after a stop", async () => {
    const m = manager("listen.cjs");
    const first = await m.start();
    const port = m.port();
    const again = await m.restart();
    expect(again).toEqual(first);
    expect(m.port()).toBe(port);
    await m.stop();
    expect(await m.start()).toEqual(first);
    const pids = pidsOf(m);
    expect(new Set(pids).size).toBe(3);
    expect(pids.slice(0, 2).some(isAlive)).toBe(false);
    expect(await text(`http://localhost:${port}/`)).toBe(`ok ${pids[2]}`);
  });

  describe("the wireframe kit (#713)", () => {
    const saved = process.env.INSPA_KIT_DIR;
    afterEach(() => {
      if (saved === undefined) delete process.env.INSPA_KIT_DIR;
      else process.env.INSPA_KIT_DIR = saved;
    });
    const kitOf = (m: DevServerManager) =>
      m
        .logs()
        .find((l) => l.startsWith("kit "))
        ?.slice(4);

    it("gives the dev server INSPA_KIT_DIR, a folder with inspa's wireframe.js and wireframe.css", async () => {
      delete process.env.INSPA_KIT_DIR;
      const m = manager("kit.cjs");
      expect((await m.start()).state).toBe("running");
      const kit = kitOf(m);
      expect(kit).toBeTruthy();
      expect(existsSync(join(kit!, "wireframe.js"))).toBe(true);
      expect(existsSync(join(kit!, "wireframe.css"))).toBe(true);
    });

    it("keeps an INSPA_KIT_DIR the user set themselves", async () => {
      process.env.INSPA_KIT_DIR = join(dir, "my-kit");
      const m = manager("kit.cjs");
      expect((await m.start()).state).toBe("running");
      expect(kitOf(m)).toBe(join(dir, "my-kit"));
    });
  });

  it("uses the port it is given", async () => {
    const port = await getFreePort();
    const m = manager("listen.cjs", { port });
    expect(await m.start()).toEqual({ state: "running", url: `http://localhost:${port}/` });
  });

  it("runs the project's dev script with the package manager", async () => {
    const m = manager("listen.cjs", { command: undefined, pm: "npm" });
    const status = await m.start();
    expect(status).toEqual({ state: "running", url: `http://localhost:${m.port()}/` });
    const pid = pidsOf(m)[0];
    expect(await text(`http://localhost:${m.port()}/`)).toBe(`ok ${pid}`);
    await m.stop();
    // npm, the shell it starts and the server are all gone.
    expect(isAlive(pid)).toBe(false);
    expect(await canListen(m.port()!)).toBe(true);
  });

  it("stays in starting while the server is slow to listen", async () => {
    const m = manager("slow.cjs", { env: { SLOW_MS: "700" } });
    const started = m.start();
    await waitFor(() => m.logs().includes("warming up"), "the slow server's first output");
    expect(m.status()).toEqual({ state: "starting" });
    expect(await started).toEqual({ state: "running", url: `http://localhost:${m.port()}/` });
  });

  it("goes where the app says it runs, and waits for a slow first page without asking again", async () => {
    const m = manager("elsewhere.cjs");
    const status = await m.start();
    const said = m
      .logs()
      .find((l) => l.includes("Local:"))!
      .trim()
      .split(/\s+/)[1];
    expect(status).toEqual({ state: "running", url: said });
  });

  it("stop() while starting leaves it stopped, with no process", async () => {
    const m = manager("slow.cjs", { env: { SLOW_MS: "60000" } });
    const started = m.start();
    await waitFor(() => pidsOf(m).length === 1, "the slow server's pid");
    await m.stop();
    expect(await started).toEqual({ state: "stopped" });
    expect(m.status()).toEqual({ state: "stopped" });
    expect(isAlive(pidsOf(m)[0])).toBe(false);
  });

  it("a server that never answers is stopped and reported", async () => {
    const m = manager("never.cjs", { timeoutMs: 600 });
    const status = await m.start();
    expect(status).toEqual({
      state: "crashed",
      kind: "timeout",
      reason: "Your app started but showed no page within 1 seconds.",
    });
    expect(isAlive(pidsOf(m)[0])).toBe(false);
  });

  it("keeps output as lines without ANSI codes and streams new ones", async () => {
    const m = manager("listen.cjs", { env: { TAIL: "1" } });
    const streamed: string[] = [];
    const off = m.subscribe((line) => streamed.push(line));
    await m.start();
    await waitFor(() => m.logs().some((l) => l.includes("Local:")), "the ready banner");
    const port = m.port();
    expect(m.logs().slice(1, 3)).toEqual(["  ready in 12 ms", `  Local: http://localhost:${port}/`]);
    expect(streamed).toEqual(m.logs());
    off();
    await m.stop();
    // The unfinished last line is flushed when the stream ends; the unsubscribed listener did not get it.
    expect(m.logs().at(-1)).toBe("no newline at the end");
    expect(streamed).not.toContain("no newline at the end");
  });

  it("keeps only the last 2,000 lines", async () => {
    const m = manager("chatty.cjs");
    let count = 0;
    m.subscribe(() => count++);
    await m.start();
    await waitFor(() => m.logs().at(-1) === "line 2500", "all output");
    expect(m.logs()).toHaveLength(2000);
    expect(m.logs()[0]).toBe("line 501");
    expect(count).toBe(2501);
  });

  it("stop kills the whole process tree", async () => {
    const m = manager("tree.cjs");
    expect((await m.start()).state).toBe("running");
    await waitFor(() => pidsOf(m).length === 2, "the parent's and the child's pid");
    const [parent, child] = pidsOf(m);
    expect(isAlive(parent) && isAlive(child)).toBe(true);
    await m.stop();
    expect(isAlive(parent)).toBe(false);
    expect(isAlive(child)).toBe(false);
    expect(await canListen(m.port()!)).toBe(true);
  });

  describe("a crash", () => {
    it("anything else is 'The dev server stopped' with the last line", async () => {
      const m = manager("crash-plain.cjs");
      expect(await m.start()).toEqual({
        state: "crashed",
        kind: "stopped",
        reason: "The dev server stopped: boom: the flux capacitor is empty",
      });
    });

    it("while running is noticed", async () => {
      const m = manager("listen.cjs");
      await m.start();
      const pid = pidsOf(m)[0];
      await text(`http://localhost:${m.port()}/die`);
      await waitFor(() => m.status().state === "crashed", "the crash to be noticed");
      expect(m.status()).toEqual({ state: "crashed", kind: "stopped", reason: "The dev server stopped: fatal: asked to die" });
      expect(isAlive(pid)).toBe(false);
      // And it can be started again, on the same port.
      const port = m.port();
      expect(await m.start()).toEqual({ state: "running", url: `http://localhost:${port}/` });
    });

    it("missing module: install needed", async () => {
      const m = manager("crash-module.cjs", { pm: "pnpm" });
      expect(await m.start()).toEqual({
        state: "crashed",
        kind: "install-needed",
        reason: `The package "not-an-installed-package-1479" is missing, so the project's packages need to be installed (pnpm install).`,
      });
    });

    it("missing env key", async () => {
      const m = manager("crash-env.cjs");
      expect(await m.start()).toEqual({
        state: "crashed",
        kind: "missing-env",
        reason: "The setting DATABASE_URL is missing from the project's environment file (.env.local).",
      });
    });

    it("syntax error with file:line", async () => {
      const m = manager("crash-syntax.cjs");
      expect(await m.start()).toEqual({
        state: "crashed",
        kind: "syntax-error",
        reason: `There is a syntax error in ${join(dir, "broken.cjs")} on line 3.`,
      });
    });

    it("port in use, from the server's own error", async () => {
      const m = manager("crash-port.cjs");
      const status = await m.start();
      expect(status).toMatchObject({ state: "crashed", kind: "port-in-use" });
      expect((status as { reason: string }).reason).toMatch(/^Port \d+ is already in use by another program\.$/);
    });

    it("port in use, found before anything is started", async () => {
      const port = await getFreePort();
      const blocker: Server = createServer();
      await new Promise<void>((r) => blocker.listen(port, "127.0.0.1", r));
      try {
        const m = manager("listen.cjs", { port });
        expect(await m.start()).toEqual({
          state: "crashed",
          kind: "port-in-use",
          reason: `Port ${port} is already in use by another program.`,
        });
        expect(pidsOf(m)).toEqual([]);
      } finally {
        await new Promise((r) => blocker.close(r));
      }
    });

    it("a command that does not exist", async () => {
      const m = manager("listen.cjs", { command: ["inspa-no-such-binary-1479"] });
      expect(await m.start()).toEqual({
        state: "crashed",
        kind: "install-needed",
        reason: `"inspa-no-such-binary-1479" could not be started, so it needs to be installed first.`,
      });
    });
  });
});

describe("classifyCrash", () => {
  const reason = (output: string, ctx = {}) => classifyCrash(output.split("\n"), ctx);

  it("port in use", () => {
    expect(reason("Error: listen EADDRINUSE: address already in use :::5173")).toEqual({
      kind: "port-in-use",
      reason: "Port 5173 is already in use by another program.",
    });
    expect(reason("Error: Port 3000 is already in use").reason).toBe("Port 3000 is already in use by another program.");
    expect(reason("bind: address already in use", { port: 4000 }).reason).toBe("Port 4000 is already in use by another program.");
    expect(reason("bind: address already in use").reason).toBe("The port is already in use by another program.");
  });

  it("install needed", () => {
    expect(reason("Error [ERR_MODULE_NOT_FOUND]: Cannot find package 'vite' imported from /app/vite.config.ts", { pm: "yarn" })).toEqual({
      kind: "install-needed",
      reason: `The package "vite" is missing, so the project's packages need to be installed (yarn install).`,
    });
    expect(reason("> app@1.0.0 dev\n> vite\n\nsh: vite: command not found").reason).toBe(
      `The command "vite" is missing, so the project's packages need to be installed (npm install).`,
    );
    expect(reason("'next' is not recognized as an internal or external command,\noperable program or batch file.").kind).toBe("install-needed");
    // A missing file of the project itself is not an install problem.
    expect(reason("Error: Cannot find module './routes.js'\nRequire stack:").kind).toBe("stopped");
  });

  it("missing env key", () => {
    for (const line of [
      "Error: Missing required environment variable: STRIPE_SECRET_KEY",
      "Error: Environment variable STRIPE_SECRET_KEY is not set",
      "Error: STRIPE_SECRET_KEY is required",
    ]) {
      expect(reason(line), line).toEqual({
        kind: "missing-env",
        reason: "The setting STRIPE_SECRET_KEY is missing from the project's environment file (.env.local).",
      });
    }
  });

  it("syntax error with file:line", () => {
    expect(reason('✘ [ERROR] Unexpected "}"\n\n    src/App.tsx:14:2:\n      14 │   }\n')).toEqual({
      kind: "syntax-error",
      reason: "There is a syntax error in src/App.tsx on line 14.",
    });
    expect(reason("file:///app/server.mjs:8\nconst x = ;\n          ^\n\nSyntaxError: Unexpected token ';'").reason).toBe(
      "There is a syntax error in /app/server.mjs on line 8.",
    );
  });

  it("anything else", () => {
    expect(reason("one\ntwo\n\n")).toEqual({ kind: "stopped", reason: "The dev server stopped: two" });
    expect(classifyCrash([])).toEqual({ kind: "stopped", reason: "The dev server stopped." });
  });
});

describe("devCommand and stripAnsi", () => {
  it("builds the command per package manager", () => {
    expect(devCommand("npm", "dev", ["--port", "5173"])).toEqual(["npm", "run", "dev", "--", "--port", "5173"]);
    expect(devCommand("pnpm", "dev", ["--port", "5173"])).toEqual(["pnpm", "run", "dev", "--port", "5173"]);
    expect(devCommand("yarn", "start", [])).toEqual(["yarn", "run", "start"]);
    expect(devCommand("bun", "dev", ["--port", "1"])).toEqual(["bun", "run", "dev", "--port", "1"]);
  });

  it("removes colour, cursor and title sequences", () => {
    expect(stripAnsi("\u001b[2K\u001b[1G\u001b[32m➜\u001b[39m  \u001b]0;vite\u0007Local")).toBe("➜  Local");
  });
});
