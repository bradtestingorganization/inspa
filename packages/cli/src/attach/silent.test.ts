/**
 * #1617: a dev server that holds the project's port but answers its first request slowly (`next dev`
 * compiling a page) is waited for, not taken for "nothing there" and joined by a second server.
 */
import http, { type RequestListener, type Server } from "node:http";
import type { AddressInfo, Socket } from "node:net";
import net from "node:net";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { DetectedProject, DetectFs } from "../detect/index.js";
import { planDevServer, type ConnectDeps } from "./connect.js";
import { findRunningDevServer, type FindOptions, type ServerCheck } from "./find.js";
import type { OwnerLookup, PortListener } from "./owner.js";
import { findSilentListeners, holdRequests } from "./silent.js";

const DIR = path.resolve("/work/shop");
const ELSEWHERE = path.resolve("/work/other-app");

function project(over: Partial<DetectedProject> = {}): DetectedProject {
  return {
    dir: DIR,
    framework: "next",
    reason: null,
    configFile: null,
    next: null,
    vite: null,
    reactMajor: 19,
    packageManager: "npm",
    packageManagerSource: "lockfile",
    devScript: { name: "dev", command: "next dev" },
    port: 3000,
    portSource: "default",
    ...over,
  } as DetectedProject;
}

const noFiles: DetectFs = { readFile: () => null, exists: () => false };
const NEXT_PAGE = `<!doctype html><html><head><script src="/_next/static/chunks/main.js"></script></head><body>shop</body></html>`;

// ---- real local servers, all closed after each test ----
const servers: (Server | net.Server)[] = [];
const sockets = new Set<Socket>();

async function listen(handler: RequestListener): Promise<number> {
  const server = http.createServer(handler);
  server.on("connection", (s) => {
    sockets.add(s);
    s.on("close", () => sockets.delete(s));
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  servers.push(server);
  return (server.address() as AddressInfo).port;
}

/** A port nothing listens on. */
async function closedPort(): Promise<number> {
  const server = http.createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

/**
 * A stand-in for `next dev` before its first page is built: the first request is answered only after
 * `firstMs` (the compile), and every request that arrives meanwhile waits for it too; later ones at once.
 */
function slowFirstAnswer(firstMs: number, html = NEXT_PAGE): RequestListener & { requests: () => number } {
  let compiled: Promise<void> | null = null;
  let requests = 0;
  const handler: RequestListener = (_req, res) => {
    requests++;
    compiled ??= new Promise((r) => setTimeout(r, firstMs));
    void compiled.then(() => res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(html));
  };
  return Object.assign(handler, { requests: () => requests });
}

afterEach(async () => {
  for (const s of sockets) s.destroy();
  sockets.clear();
  await Promise.all(servers.splice(0).map((s) => new Promise((resolve) => s.close(resolve))));
});

const noAnswer = (port: number, host = "127.0.0.1"): ServerCheck => ({
  url: `http://${host}:${port}`,
  host,
  port,
  verdict: "no-answer",
  reason: `nothing answers at http://${host}:${port}`,
  verifiedBy: null,
  pid: null,
  cwd: null,
});

/** An owner lookup over a fixed table: who listens on which port, and where each process runs. */
function owners(listeners: { port: number; pid: number }[], cwds: Record<number, string | null>, counts = { lookups: 0 }): OwnerLookup {
  const all: PortListener[] = listeners.map((l) => ({ ...l, address: "*", family: 4 }));
  return {
    listeners: async (port) => (counts.lookups++, all.filter((l) => l.port === port)),
    allListeners: async () => (counts.lookups++, all),
    cwdOf: async (pid) => cwds[pid] ?? null,
  };
}

describe("findSilentListeners: the usual ports worth waiting on (#1617)", () => {
  it("names the process of the project that listens on a usual port where no address answered", async () => {
    const found = { checked: [noAnswer(3000, "localhost"), noAnswer(3000), noAnswer(3001)] };
    const silent = await findSilentListeners(project(), found, { owners: owners([{ port: 3000, pid: 77 }], { 77: DIR }) });
    expect(silent).toEqual([
      { port: 3000, pid: 77, urls: ["http://localhost:3000", "http://127.0.0.1:3000"] },
      { port: 3001, pid: null, urls: ["http://127.0.0.1:3001"] },
    ]);
  });

  it("leaves out a port whose listening process runs outside the project: another app's server is not waited for", async () => {
    const found = { checked: [noAnswer(3000), noAnswer(3001)] };
    const silent = await findSilentListeners(project(), found, {
      owners: owners(
        [
          { port: 3000, pid: 5 },
          { port: 3001, pid: 77 },
        ],
        { 5: ELSEWHERE, 77: DIR },
      ),
    });
    expect(silent.map((s) => [s.port, s.pid])).toEqual([[3001, 77]]);
  });

  it("still asks a port when it cannot be told who listens there (Windows, another user's process, a lookup that fails)", async () => {
    const found = { checked: [noAnswer(3000)] };
    const broken: OwnerLookup = {
      listeners: async () => {
        throw new Error("lsof: not found");
      },
      cwdOf: async () => null,
    };
    for (const lookup of [null, broken, owners([], {}), owners([{ port: 3000, pid: 9 }], { 9: null })]) {
      expect(await findSilentListeners(project(), found, { owners: lookup }), String(lookup)).toEqual([
        { port: 3000, pid: null, urls: ["http://127.0.0.1:3000"] },
      ]);
    }
    expect(await findSilentListeners(project(), found, { platform: "win32" })).toHaveLength(1);
  });

  it("asks nothing, and looks nobody up, when every usual port answered or was not tried", async () => {
    const counts = { lookups: 0 };
    const lookup = owners([{ port: 3000, pid: 77 }], { 77: DIR }, counts);
    const answered: ServerCheck = { ...noAnswer(3000, "localhost"), verdict: "other-project" };
    expect(await findSilentListeners(project(), { checked: [] }, { owners: lookup })).toEqual([]);
    // One address of the port answered: the server there is not silent, whatever the other addresses did.
    expect(await findSilentListeners(project(), { checked: [answered, noAnswer(3000)] }, { owners: lookup })).toEqual([]);
    // A port that is not one of the framework's usual ones (#1569 finds those by their process) is never waited on.
    expect(await findSilentListeners(project(), { checked: [noAnswer(4000)] }, { owners: owners([{ port: 4000, pid: 77 }], { 77: DIR }, counts) })).toEqual([]);
    expect(counts.lookups).toBe(0);
  });
});

describe("holdRequests: one request held open at each address until the first answer (#1617)", () => {
  it("is answered by a server whose first answer takes longer than the search waits; a closed port beside it changes nothing", async () => {
    const slow = slowFirstAnswer(400);
    const port = await listen(slow);
    const urls = [`http://127.0.0.1:${await closedPort()}/`, `http://127.0.0.1:${port}/`];
    const started = Date.now();
    const held = holdRequests(urls, 5000);
    await new Promise((r) => setTimeout(r, 150));
    // The closed port has refused by now; the busy server still holds its request.
    expect(held.pending()).toEqual([urls[1]]);
    expect(await held.outcome).toBe("answered");
    expect(Date.now() - started).toBeGreaterThanOrEqual(350);
    expect(Date.now() - started).toBeLessThan(4000);
  });

  it("is 'closed' at once when nobody listens, and when the server breaks the connection (plain HTTP sent to an HTTPS port)", async () => {
    const breaks = net.createServer((socket) => socket.destroy());
    await new Promise<void>((resolve) => breaks.listen(0, "127.0.0.1", resolve));
    servers.push(breaks);
    const started = Date.now();
    const held = holdRequests([`http://127.0.0.1:${await closedPort()}/`, `http://127.0.0.1:${(breaks.address() as AddressInfo).port}/`], 5000);
    expect(await held.outcome).toBe("closed");
    expect(held.pending()).toEqual([]);
    expect(Date.now() - started).toBeLessThan(2000);
    expect(await holdRequests([], 5000).outcome).toBe("closed");
  });

  it("times out on a server that never answers, and drops the request it held", async () => {
    let closed = 0;
    const port = await listen((req) => void req.socket.on("close", () => closed++));
    const held = holdRequests([`http://127.0.0.1:${port}/`], 150);
    expect(await held.outcome).toBe("timeout");
    await new Promise((r) => setTimeout(r, 100));
    expect(closed).toBe(1);
  });

  it("never rejects: a request function that throws counts as a failed connection", async () => {
    const held = holdRequests(["http://127.0.0.1:1/"], 5000, () => {
      throw new Error("boom");
    });
    expect(await held.outcome).toBe("closed");
  });
});

describe("planDevServer: a dev server that has not answered its first request yet (#1617)", () => {
  function sink() {
    const lines: string[] = [];
    return { lines, out: (text: string) => void lines.push(text) };
  }

  /**
   * The real search and the real wait against a real local server; only the process table is given.
   * The search waits `searchMs` per address, as the real one waits 1.5 s.
   */
  function real(port: number, lookup: OwnerLookup | null, over: ConnectDeps = {}, searchMs = 100): ConnectDeps {
    const find: FindOptions = { ports: [port], hosts: ["127.0.0.1"], owners: lookup, fs: noFiles, timeoutMs: searchMs };
    return {
      detect: () => project({ port }),
      find: (p) => findRunningDevServer(p, find),
      silent: (p, found) => findSilentListeners(p, found, { owners: lookup }),
      starting: async () => [],
      repo: () => null,
      start: async () => {
        throw new Error("start must not be called: a second dev server of the same app");
      },
      silentGraceMs: 50,
      ...over,
    };
  }

  const startedAt = (url: string) => ({
    start: async () => ({
      kind: "started" as const,
      owned: true as const,
      url,
      pid: 77,
      readyBy: "banner" as const,
      command: "npm run dev",
      child: null as never,
      output: () => "",
      stop: async () => {},
    }),
  });

  it("waits for the first answer of the process that listens in the project folder and attaches to it: no second server", async () => {
    const slow = slowFirstAnswer(600);
    const port = await listen(slow);
    const { lines, out } = sink();
    const plan = planDevServer({ cwd: DIR, out, ...real(port, owners([{ port, pid: 4242 }], { 4242: DIR })) });
    const dev = await plan.connect();
    expect(dev).toMatchObject({ how: "attached", url: `http://127.0.0.1:${port}/` });
    expect(dev.started).toBeUndefined();
    const text = lines.join("");
    expect(text).toContain(
      `Waiting for the dev server in this folder to answer at http://127.0.0.1:${port}/ (process 4242 listens there and has not answered yet`,
    );
    expect(lines.at(-1)).toContain(`Attaching to your dev server at http://127.0.0.1:${port}/ (process 4242,`);
    expect(text).not.toContain("Starting your dev server");
  });

  it("does the same where nobody can say who listens (Windows): the answer, once it comes, is judged by what it serves", async () => {
    const port = await listen(slowFirstAnswer(600));
    const { lines, out } = sink();
    const dev = await planDevServer({ cwd: DIR, out, ...real(port, null) }).connect();
    expect(dev).toMatchObject({ how: "attached", url: `http://127.0.0.1:${port}/` });
    expect(lines.join("")).toContain(`Waiting for the server at http://127.0.0.1:${port}/ to answer (it took the request and has not answered yet`);
    expect(lines.join("")).not.toContain("Starting your dev server");
  });

  it("a slow server that turns out not to be this project's is still not attached to: Inspa says so and starts its own", async () => {
    // No process table, and the page is not a Next page: the fingerprint turns it down after the wait.
    const port = await listen(slowFirstAnswer(400, "<!doctype html><html><body>someone else's app</body></html>"));
    const { lines, out } = sink();
    const dev = await planDevServer({ cwd: DIR, out, ...real(port, null, startedAt("http://localhost:3001")) }).connect();
    expect(dev.how).toBe("started");
    const text = lines.join("");
    expect(text).toContain("Waiting for the server at");
    expect(text).toContain(`Not using http://127.0.0.1:${port}: it does not look like a next dev server.`);
    expect(text.indexOf("Not using")).toBeLessThan(text.indexOf("Starting your dev server (npm run dev)"));
  });

  it("a server known to run in another folder is not waited for at all", async () => {
    const slow = slowFirstAnswer(3000);
    const port = await listen(slow);
    const { lines, out } = sink();
    const started = Date.now();
    const dev = await planDevServer({
      cwd: DIR,
      out,
      ...real(port, owners([{ port, pid: 5 }], { 5: ELSEWHERE }), startedAt("http://localhost:3001")),
    }).connect();
    expect(dev.how).toBe("started");
    expect(Date.now() - started).toBeLessThan(2000);
    expect(lines.join("")).not.toContain("Waiting for");
    // Only the search asked it; no request was held open there.
    expect(slow.requests()).toBe(1);
  });

  it("says nothing and starts its own at once when the port is simply free", async () => {
    const port = await closedPort();
    const { lines, out } = sink();
    const dev = await planDevServer({ cwd: DIR, out, ...real(port, null, startedAt(`http://localhost:${port}`)) }).connect();
    expect(dev.how).toBe("started");
    expect(lines.join("")).not.toContain("Waiting for");
    expect(lines[0]).toBe("Starting your dev server (npm run dev)...\n");
  });

  it("gives up after the wait when the server never answers, says so, then starts its own", async () => {
    const port = await listen(() => {});
    const { lines, out } = sink();
    const dev = await planDevServer({
      cwd: DIR,
      out,
      ...real(port, owners([{ port, pid: 4242 }], { 4242: DIR }), { ...startedAt("http://localhost:3001"), startingWaitMs: 300 }),
    }).connect();
    expect(dev.how).toBe("started");
    const text = lines.join("");
    expect(text).toContain("Waiting for the dev server in this folder to answer");
    expect(text).toContain("It did not answer within");
    expect(text.indexOf("It did not answer")).toBeLessThan(text.indexOf("Starting your dev server"));
  });

  it("a dev server that is still starting keeps its own wait and message (#1569): the two never stack", async () => {
    const port = await listen(slowFirstAnswer(400));
    const { lines, out } = sink();
    const young = { pid: 4242, ageS: 3, command: "next-server (v15.5.29)" };
    const dev = await planDevServer({
      cwd: DIR,
      out,
      ...real(port, owners([{ port, pid: 4242 }], { 4242: DIR }), { starting: async () => [young], alive: () => true, pollMs: 20, startingWaitMs: 5000 }),
    }).connect();
    expect(dev.how).toBe("attached");
    expect(lines.join("")).toContain("Waiting for the dev server that is starting in this folder (process 4242");
    expect(lines.join("")).not.toContain("has not answered yet");
  });
});
