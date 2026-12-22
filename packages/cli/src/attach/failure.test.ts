/** A failed start, said plainly (#1447): the report, its text, and the listening-port lookup. */
import { spawn as nodeSpawn, type ChildProcess } from "node:child_process";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { DetectedProject } from "../detect/index.js";
import { memoryProjectFiles } from "../diagnose/index.js";
import { ConnectError, planDevServer } from "./connect.js";
import { explainStartFailure, formatStartFailure } from "./failure.js";
import type { FindResult } from "./find.js";
import { groupListeningPorts, parseGroupPids, parseLsofPorts, parseSsPorts } from "./listening.js";
import { DevServerStartError, startDevServer, type SpawnFn } from "./start.js";
import { fakeCredentialUrl } from "../../test-secrets.js";

const DIR = path.resolve("/work/shop");
const posix = process.platform !== "win32";

function project(over: Partial<DetectedProject> = {}): DetectedProject {
  return {
    dir: DIR,
    framework: "vite",
    reason: null,
    configFile: null,
    next: null,
    vite: { reactPlugin: "babel" },
    reactMajor: 19,
    packageManager: "pnpm",
    packageManagerSource: "lockfile",
    devScript: { name: "dev", command: "vite" },
    port: 5173,
    portSource: "default",
    ...over,
  };
}

const children: ChildProcess[] = [];
afterEach(() => {
  for (const child of children.splice(0)) {
    if (child.pid === undefined) continue;
    try {
      process.kill(posix ? -child.pid : child.pid, "SIGKILL");
    } catch {
      /* gone */
    }
  }
});

/** An injected spawn: runs `script` with node in place of the package manager. */
function fakeSpawn(script: string): SpawnFn {
  return (_command, _args, options) => {
    const child = nodeSpawn(process.execPath, ["-e", script], { ...options, cwd: process.cwd(), shell: false });
    children.push(child);
    return child;
  };
}

const nothing: FindResult = { server: null, reason: "no dev server is running", checked: [] };

/** `inspa`'s own path (planDevServer), with the package manager replaced by a node script. */
async function connectError(
  script: string,
  files: Record<string, string>,
  opts: { timeoutMs?: number } = {},
): Promise<{ error: ConnectError; lines: string[] }> {
  const lines: string[] = [];
  const plan = planDevServer({
    cwd: DIR,
    out: (text) => void lines.push(text),
    detect: () => project(),
    find: async () => nothing,
    repo: () => null,
    files: memoryProjectFiles(files),
    start: (p, o) => startDevServer(p, { ...o, spawn: fakeSpawn(script), ports: [], ...opts }),
  });
  const error = await plan.connect().then(
    () => {
      throw new Error("the start should have failed");
    },
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(ConnectError);
  return { error: error as ConnectError, lines };
}

const INSTALLED = {
  "package.json": JSON.stringify({ name: "shop", dependencies: { vite: "^7" } }),
  "node_modules/vite/package.json": "{}",
  "package-lock.json": "{}",
};

describe("a dev server that does not start", () => {
  it("missing env file: what, why and the fix come first, the output lines after, and no more than those", async () => {
    const script = `
      console.log("> shop@1.0.0 dev");
      for (let i = 0; i < 40; i++) console.log("loading module " + i);
      console.error("Error: Missing required environment variable: DATABASE_URL");
      console.error("    at required (file:///work/shop/env.mjs:4:17)");
      process.exit(1);`;
    const { error, lines } = await connectError(script, { ...INSTALLED, ".env.example": "DATABASE_URL=\nSTRIPE_SECRET_KEY=\n" });
    expect(lines.join("")).toContain("Starting your dev server (pnpm run dev)...");
    const text = error.message.split("\n");
    expect(text[0]).toBe("`pnpm run dev` exited (code 1) before its dev server was ready.");
    expect(text[1]).toMatch(/^What happened: This project needs a `\.env` file/);
    expect(text[2]).toMatch(/^Why: .*DATABASE_URL/);
    expect(text[3]).toMatch(/^Fix: Copy `\.env\.example` to `\.env` \(`cp \.env\.example \.env`\)/);
    expect(text[4]).toBe("");
    expect(text[5]).toBe("From its output:");
    expect(text.slice(6)).toContain("  Error: Missing required environment variable: DATABASE_URL");
    // The raw output is evidence, not the message: the 40 lines of noise are not printed.
    expect(error.message).not.toContain("loading module");
    expect(error.failure).toMatchObject({ kind: "missing-env", fixCommand: "cp .env.example .env" });
  });

  it("an unknown failure: says it is not recognised, then the last lines it printed", async () => {
    const script = `
      for (let i = 0; i < 40; i++) console.log("step " + i);
      console.error("TypeError: theme.colors is not a function");
      process.exit(7);`;
    const { error } = await connectError(script, INSTALLED);
    const text = error.message.split("\n");
    expect(text[0]).toBe("`pnpm run dev` exited (code 7) before its dev server was ready.");
    expect(text[1]).toBe("What happened: The dev server stopped before it was ready, and Inspa does not recognise why.");
    expect(text[2]).toContain("Why: It exited with code 7");
    expect(text[3]).toMatch(/^Fix: /);
    expect(text[5]).toBe("The last lines it printed:");
    expect(text.at(-1)).toBe("  TypeError: theme.colors is not a function");
    expect(text.slice(6)).toHaveLength(20);
    expect(error.message).not.toContain("step 5\n");
    expect(error.failure?.kind).toBe("unknown");
  });

  // QA on #1447: a benign line that reads like a cause, then the real error.
  it("a warning that reads like a cause does not hide the error that ended the server", async () => {
    const script = `
      console.error("warn: environment variable SENTRY_DSN is not set, error reporting disabled");
      console.error("TypeError: Cannot read properties of undefined (reading 'map')");
      process.exit(1);`;
    const { error } = await connectError(script, INSTALLED);
    expect(error.failure?.kind).toBe("unknown");
    expect(error.message).not.toContain(".env");
    expect(error.message).toContain("  TypeError: Cannot read properties of undefined (reading 'map')");
  });

  it("a recognised cause still prints the last error under it", async () => {
    const script = `
      console.error("You are using Node.js 18.20.8. Vite requires Node.js version 20.19+ or 22.12+. Please upgrade your Node.js version.");
      console.error("error when starting dev server:");
      console.error("TypeError: crypto.hash is not a function");
      console.error("    at getHash (file:///work/shop/node_modules/vite/dist/node/chunks/config.js:2444:19)");
      process.exit(1);`;
    const { error } = await connectError(script, INSTALLED);
    expect(error.failure?.kind).toBe("wrong-node-version");
    const text = error.message.split("\n");
    const at = text.indexOf("The last error it printed:");
    expect(at).toBeGreaterThan(text.indexOf("From its output:"));
    expect(text.slice(at + 1)).toEqual(["  TypeError: crypto.hash is not a function"]);
  });

  it("does not repeat the last error when the evidence already shows it", async () => {
    const { error } = await connectError(`console.error("Error: listen EADDRINUSE: address already in use :::3987"); process.exit(1);`, INSTALLED);
    expect(error.failure?.kind).toBe("port-in-use");
    expect(error.message).not.toContain("The last error it printed:");
  });

  it("never prints an env value, even one the server printed itself", async () => {
    const secret = fakeCredentialUrl("postgres", "shop", "hunter2hunter2", "db.internal:5432/shop");
    const script = `console.error("TypeError: bad config " + ${JSON.stringify(secret)}); process.exit(1);`;
    const { error } = await connectError(script, { ...INSTALLED, ".env": `DATABASE_URL=${secret}\n` });
    expect(error.message).toContain("TypeError: bad config");
    expect(error.message).not.toContain("hunter2hunter2");
  });

  it.skipIf(!posix)("a timeout while the server listens on a port says so and suggests --url with that address", async () => {
    const probe = http.createServer();
    await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
    const port = (probe.address() as AddressInfo).port;
    await new Promise((resolve) => probe.close(resolve));
    // No banner Inspa knows, and not on a port it watches (`ports: []`).
    const script = `require("node:http").createServer((q, r) => r.end("ok")).listen(${port}, "127.0.0.1", () => console.log("api up")); setTimeout(() => process.exit(0), 30000);`;
    const { error } = await connectError(script, INSTALLED, { timeoutMs: 3000 });
    const text = error.message.split("\n");
    expect(text[0]).toBe("Timed out after 3s waiting for `pnpm run dev` to start its dev server.");
    expect(text[1]).toBe(`What happened: Your dev server started and is listening on port ${port}, but Inspa could not tell that it was ready.`);
    expect(text[2]).toContain('printed no "ready" line');
    expect(text[3]).toContain(`\`inspa --url http://localhost:${port}\``);
    expect(error.failure).toMatchObject({ kind: "listening-not-recognised", fixCommand: `inspa --url http://localhost:${port}` });
    // The server was stopped before the error was reported.
    const answers = await fetch(`http://127.0.0.1:${port}/`).then(
      () => true,
      () => false,
    );
    expect(answers).toBe(false);
  });

  it("a timeout with nothing listening says the server did not become ready, and still names --url", async () => {
    const { error } = await connectError(`console.log("waiting for the database..."); setTimeout(() => process.exit(0), 30000);`, INSTALLED, {
      timeoutMs: 2500,
    });
    expect(error.failure?.kind).toBe("timeout");
    expect(error.message).toContain("What happened: Your dev server did not become ready in time.");
    expect(error.message).toContain("inspa --url http://localhost:5173");
    expect(error.message).toContain("  waiting for the database...");
  });
});

describe("explainStartFailure", () => {
  const files = memoryProjectFiles(INSTALLED);

  it("a timeout uses the address the server printed for the listening port", () => {
    const error = new DevServerStartError(
      "Timed out after 60s waiting for `npm run dev` to start its dev server.",
      "timeout",
      "npm run dev",
      "Server at http://0.0.0.0:4000 (admin on http://localhost:4001)\n",
      null,
      [4000, 4001],
    );
    const report = explainStartFailure(error, project({ packageManager: "npm" }), files);
    expect(report.what).toContain("listening on port 4000 (and on 4001)");
    expect(report.fixCommand).toBe("inspa --url http://localhost:4000");
  });

  it("a timeout whose output names a cause keeps that cause", () => {
    const output = "Error: connect ECONNREFUSED 127.0.0.1:5432\n    at TCPConnectWrap.afterConnect [as oncomplete] (node:net:1637:16)\nretrying in 5s\n";
    const error = new DevServerStartError("Timed out after 60s waiting for `npm run dev` to start its dev server.", "timeout", "npm run dev", output);
    const report = explainStartFailure(error, project(), files);
    expect(report.kind).toBe("database-unreachable");
    expect(report.what).toBe("PostgreSQL is not running.");
  });

  it("a command that cannot be run names the tool that is missing", () => {
    const error = new DevServerStartError("Could not run `pnpm run dev`: spawn pnpm ENOENT", "spawn-failed", "pnpm run dev", "");
    const text = formatStartFailure(explainStartFailure(error, project(), files));
    expect(text).toContain("What happened: Inspa could not run `pnpm run dev`");
    expect(text).toContain("Why: `pnpm` is not installed on this computer");
    expect(text).toContain("Fix: Install pnpm");
    expect(text).not.toContain("From its output");
  });
});

describe("groupListeningPorts", () => {
  it("reads the group's pids from ps and their ports from lsof", async () => {
    const ps = "  100   100\n  101   100\n  200   200\n";
    const lsof = "p101\nf23\nn127.0.0.1:4000\nf24\nn[::1]:4001\np200\nf5\nn*:9999\n";
    expect(parseGroupPids(ps, 100)).toEqual([100, 101]);
    expect(parseLsofPorts(lsof, new Set([100, 101]))).toEqual([4000, 4001]);
    const exec = async (command: string) => (command === "ps" ? ps : command === "lsof" ? lsof : null);
    expect(await groupListeningPorts(100, "darwin", exec)).toEqual([4000, 4001]);
    expect(await groupListeningPorts(300, "darwin", exec)).toEqual([]);
    expect(await groupListeningPorts(100, "win32", exec)).toEqual([]);
  });

  it("falls back to ss on Linux, and answers an empty list when no tool can be run", async () => {
    const ss = 'LISTEN 0 511 127.0.0.1:4000 0.0.0.0:* users:(("node",pid=101,fd=23))\nLISTEN 0 128 *:22 *:* users:(("sshd",pid=1,fd=3))\n';
    expect(parseSsPorts(ss, new Set([101]))).toEqual([4000]);
    const exec = async (command: string) => (command === "ps" ? "101 100\n" : command === "ss" ? ss : null);
    expect(await groupListeningPorts(100, "linux", exec)).toEqual([4000]);
    expect(await groupListeningPorts(100, "linux", async () => null)).toEqual([]);
  });
});
