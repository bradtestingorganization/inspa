import { EventEmitter } from "node:events";
import type { ChildProcess } from "node:child_process";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { DetectedProject, DetectFs } from "../detect/index.js";
import { ConnectError, findServerStartedAbove, ownedProbe, planDevServer, type ConnectDeps } from "./connect.js";
import { DevServerStartError, type AttachedDevServer, type FindResult, type Probe, type ServerCheck, type StartedDevServer } from "./index.js";

const REPO = path.resolve("/work/repo");
const DIR = path.join(REPO, "apps", "shop");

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

const attached = (url: string): AttachedDevServer => ({
  kind: "attached",
  owned: false,
  url,
  host: "localhost",
  port: Number(new URL(url).port),
  pid: 41,
  verifiedBy: "cwd",
  reason: `${url} is served by process 41, which runs in ${DIR}`,
  stop: () => Promise.resolve(),
});

const nothing: FindResult = { server: null, reason: "no dev server is running: nothing answers on port 5173", checked: [] };

function started(url: string): StartedDevServer & { stops: number } {
  const server = {
    kind: "started" as const,
    owned: true as const,
    url,
    pid: 77,
    readyBy: "banner" as const,
    command: "pnpm run dev",
    child: new EventEmitter() as unknown as ChildProcess,
    output: () => "",
    stops: 0,
    stop: async () => {
      server.stops++;
    },
  };
  return server;
}

/** Deps that fail the test when something they should not reach is reached. */
function deps(over: ConnectDeps = {}): ConnectDeps {
  return {
    detect: () => project(),
    find: async () => {
      throw new Error("find must not be called");
    },
    start: async () => {
      throw new Error("start must not be called");
    },
    repo: () => null,
    starting: async () => [],
    ...over,
  };
}

function sink() {
  const lines: string[] = [];
  return { lines, out: (text: string) => void lines.push(text) };
}

describe("planDevServer", () => {
  it("attaches to this project's running dev server, names its URL in one line, and never stops it", async () => {
    const { lines, out } = sink();
    const plan = planDevServer({ cwd: DIR, out, ...deps({ find: async () => ({ server: attached("http://localhost:5173"), reason: "", checked: [] }) }) });
    const dev = await plan.connect();
    expect(dev).toMatchObject({ how: "attached", url: "http://localhost:5173/" });
    expect(dev.started).toBeUndefined();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("Attaching to your dev server at http://localhost:5173/");
    expect(lines[0]).toContain("leaves it running");
    await dev.stop(); // nothing to stop: `start` (and so any process) was never reached
  });

  it("starts the dev server when none is running: prints the exact command first, and stop() stops it", async () => {
    const { lines, out } = sink();
    const server = started("http://localhost:5174");
    const seen: string[] = [];
    const plan = planDevServer({
      cwd: DIR,
      out,
      timeoutMs: 1234,
      ...deps({
        find: async () => nothing,
        start: async (p, o) => {
          seen.push(`${p.dir} ${o?.timeoutMs} after ${lines.length} line(s)`);
          return server;
        },
      }),
    });
    const dev = await plan.connect();
    expect(seen).toEqual([`${DIR} 1234 after 1 line(s)`]);
    expect(lines[0]).toBe("Starting your dev server (pnpm run dev)...\n");
    expect(lines[1]).toBe("Dev server running at http://localhost:5174/\n");
    expect(dev).toMatchObject({ how: "started", url: "http://localhost:5174/" });
    expect(dev.started).toBe(server);
    await dev.stop();
    expect(server.stops).toBe(1);
  });

  it("starts it again on the port it had: the proxy and the frames keep that address", async () => {
    const seen: unknown[] = [];
    const plan = planDevServer({
      cwd: DIR,
      out: sink().out,
      ...deps({
        find: async () => nothing,
        start: async (_p, o) => {
          seen.push({ env: o?.env, ports: o?.ports, args: o?.args });
          return started("http://localhost:5179");
        },
      }),
    });
    await plan.connect(5179);
    expect(seen).toEqual([{ env: { PORT: "5179" }, ports: [5179], args: ["--port", "5179"] }]);
  });

  it("uses the detected package manager and script name in the command it prints", async () => {
    const { lines, out } = sink();
    const plan = planDevServer({
      cwd: DIR,
      out,
      ...deps({
        detect: () => project({ packageManager: "yarn", devScript: { name: "start", command: "react-scripts start" }, framework: "cra", port: 3000 }),
        find: async () => nothing,
        start: async () => started("http://localhost:3000"),
      }),
    });
    await plan.connect();
    expect(lines[0]).toContain("(yarn run start)");
  });

  it("a project with no dev script is started the way its workspace says (an Nx target, at the root)", async () => {
    const { lines, out } = sink();
    const runs: unknown[] = [];
    const run = { command: "/repo/node_modules/.bin/nx", args: ["run", "shop:serve"], cwd: "/repo", label: "nx run shop:serve" };
    for (const framework of ["vite", "unknown"] as const) {
      const plan = planDevServer({
        cwd: DIR,
        out,
        ...deps({
          run,
          detect: () => project({ devScript: null, framework }),
          find: async () => nothing,
          start: async (_p, o) => {
            runs.push(o?.run);
            return started("http://localhost:4200");
          },
        }),
      });
      await plan.connect();
    }
    expect(runs).toEqual(Array(2).fill({ command: "/repo/node_modules/.bin/nx", args: ["run", "shop:serve"], cwd: "/repo" }));
    expect(lines[0]).toBe("Starting your dev server (nx run shop:serve, in /repo)...\n");
    // A project that has its own dev script keeps using it.
    const own = planDevServer({
      cwd: DIR,
      out,
      ...deps({ run, find: async () => nothing, start: async (_p, o) => (expect(o?.run).toBeUndefined(), started("http://localhost:5173")) }),
    });
    await own.connect();
  });

  it("a project that cannot be started says why in its own words, starts nothing, and still attaches to a running server", async () => {
    const cannotStart = "Nx is not installed in this workspace: ...";
    const noScript = () => project({ devScript: null });
    const plan = planDevServer({ cwd: DIR, out: () => undefined, ...deps({ cannotStart, detect: noScript, find: async () => nothing }) });
    await expect(plan.connect()).rejects.toThrow(cannotStart); // `start` throws "must not be called" if reached
    expect(() =>
      planDevServer({ cwd: DIR, out: () => undefined, ...deps({ cannotStart, detect: () => project({ devScript: null, framework: "unknown" }) }) }),
    ).toThrow(cannotStart);
    const running = planDevServer({
      cwd: DIR,
      out: () => undefined,
      ...deps({ cannotStart, detect: noScript, find: async () => ({ server: attached("http://localhost:5173"), reason: "", checked: [] }) }),
    });
    expect(await running.connect()).toMatchObject({ how: "attached" });
    const byUrl = planDevServer({ cwd: DIR, url: "http://localhost:9999", out: () => undefined, ...deps({ cannotStart, detect: noScript }) });
    expect(await byUrl.connect()).toMatchObject({ how: "url" });
  });

  it("says why a server on the expected port was not used before starting its own", async () => {
    const { lines, out } = sink();
    const other: ServerCheck = {
      url: "http://localhost:5173",
      host: "localhost",
      port: 5173,
      verdict: "other-project",
      reason: "http://localhost:5173 is served by process 9, which runs in /else, outside " + DIR,
      verifiedBy: "cwd",
      pid: 9,
      cwd: path.resolve("/else"),
    };
    const plan = planDevServer({
      cwd: DIR,
      out,
      ...deps({ find: async () => ({ server: null, reason: "", checked: [other] }), start: async () => started("http://localhost:5174") }),
    });
    expect((await plan.connect()).how).toBe("started");
    expect(lines[0]).toContain("Not using http://localhost:5173 is served by process 9");
    expect(lines[1]).toContain("Starting your dev server");
  });

  describe("a Create React App with no port of its own (#1690)", () => {
    const cra = (over: Partial<DetectedProject> = {}) =>
      project({
        framework: "cra",
        vite: null,
        packageManager: "npm",
        devScript: { name: "start", command: "react-scripts start" },
        port: 3000,
        portSource: "default",
        ...over,
      });
    const startWith = async (detected: DetectedProject, env: string | undefined = undefined) => {
      const seen: (Parameters<NonNullable<ConnectDeps["start"]>>[1] | undefined)[] = [];
      const saved = process.env.PORT;
      if (env === undefined) delete process.env.PORT;
      else process.env.PORT = env;
      try {
        const other: ServerCheck = {
          url: "http://localhost:3000",
          host: "localhost",
          port: 3000,
          verdict: "other-project",
          reason: "http://localhost:3000 is served by process 9, which runs in /else, outside " + DIR,
          verifiedBy: "cwd",
          pid: 9,
          cwd: path.resolve("/else"),
        };
        const plan = planDevServer({
          cwd: DIR,
          out: () => undefined,
          ...deps({
            detect: () => detected,
            find: async () => ({ server: null, reason: "", checked: [other] }),
            freePort: async () => 41234,
            start: async (_p, o) => {
              seen.push(o);
              return started("http://localhost:41234");
            },
          }),
        });
        expect((await plan.connect()).how).toBe("started");
      } finally {
        if (saved === undefined) delete process.env.PORT;
        else process.env.PORT = saved;
      }
      return seen[0];
    };

    it("starts on a free port in PORT and watches only that port, so another app on 3000 cannot make react-scripts quit", async () => {
      const o = await startWith(cra());
      expect(o?.env).toEqual({ PORT: "41234" });
      expect(o?.ports).toEqual([41234]);
    });

    it("keeps a port the project or the user sets: .env, the script, or PORT in the environment", async () => {
      expect((await startWith(cra({ port: 4000, portSource: "env" })))?.env).toBeUndefined();
      expect((await startWith(cra({ port: 4001, portSource: "script" })))?.env).toBeUndefined();
      expect((await startWith(cra(), "4002"))?.env).toBeUndefined();
    });

    it("leaves other frameworks on their usual port (Vite and Next move up by themselves)", async () => {
      const o = await startWith(project({ framework: "next", vite: null, port: 3000 }));
      expect(o?.env).toBeUndefined();
      expect(o?.ports).toBeUndefined();
    });
  });

  it("--url wins: nothing is searched or started, even for an unknown project", async () => {
    for (const detected of [project(), project({ framework: "unknown", reason: "no package.json in " + DIR, devScript: null, port: null })]) {
      const { lines, out } = sink();
      const plan = planDevServer({ cwd: DIR, url: "http://localhost:9000/app", out, ...deps({ detect: () => detected }) });
      const dev = await plan.connect();
      expect(dev).toMatchObject({ how: "url", url: "http://localhost:9000/app" });
      expect(dev.started).toBeUndefined();
      expect(lines).toEqual(["Attaching to dev server at http://localhost:9000/app\n"]);
      await dev.stop();
    }
  });

  it("refuses an unknown project with what was looked for and how to pass --url", () => {
    const { out } = sink();
    const unknown = project({ framework: "unknown", reason: `no package.json in ${DIR}`, devScript: null, port: null });
    let error: unknown;
    try {
      planDevServer({ cwd: DIR, out, ...deps({ detect: () => unknown }) });
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(ConnectError);
    const message = (error as Error).message;
    expect(message).toContain(`can't tell what kind of app is in ${DIR}`);
    expect(message).toContain(`no package.json in ${DIR}`);
    for (const looked of ["package.json", "Vite", "Next.js", "vite.config.*", "next.config.*"]) expect(message).toContain(looked);
    expect(message).toContain("inspa --url http://localhost:3000");
    expect(message).not.toMatch(/No vite\.config found/);
  });

  it("turns a failed start into a ConnectError, and points a project without a dev script at --url", async () => {
    const { out } = sink();
    const crash = planDevServer({
      cwd: DIR,
      out,
      ...deps({
        find: async () => nothing,
        start: async () => {
          throw new DevServerStartError("`pnpm run dev` exited (code 1) before its dev server was ready.\nboom", "exited", "pnpm run dev", "boom", 1);
        },
      }),
    });
    await expect(crash.connect()).rejects.toThrow(ConnectError);
    // The headline, then what / why / fix, then the output as evidence (#1447; more in ./failure.test.ts).
    await expect(crash.connect()).rejects.toThrow(
      /exited \(code 1\) before its dev server was ready\.\nWhat happened: [^\n]+\nWhy: [^\n]+\nFix: [^\n]+\n\n[^\n]+\n {2}boom$/,
    );

    const noScript = planDevServer({
      cwd: DIR,
      out,
      ...deps({
        detect: () => project({ devScript: null }),
        find: async () => nothing,
        start: async () => {
          throw new DevServerStartError(`No dev script to start in ${DIR}`, "no-script", null, "");
        },
      }),
    });
    await expect(noScript.connect()).rejects.toThrow(/No dev script to start[\s\S]*inspa --url http:\/\/localhost:5173/);
  });
});

describe("a server started from the repo root (findServerStartedAbove)", () => {
  const INDEX = '<!doctype html><script type="module" src="/src/main.tsx"></script>';
  const fs: DetectFs = {
    readFile: (p) => (p === path.join(DIR, "index.html") ? INDEX : p === path.join(DIR, "package.json") ? '{"name":"shop"}' : null),
    exists: () => false,
  };
  const check = (cwd: string, over: Partial<ServerCheck> = {}): ServerCheck => ({
    url: "http://localhost:5173",
    host: "localhost",
    port: 5173,
    verdict: "other-project",
    reason: `http://localhost:5173 is served by process 9, which runs in ${cwd}, outside ${DIR}`,
    verifiedBy: "cwd",
    pid: 9,
    cwd,
    ...over,
  });
  const found = (c: ServerCheck): FindResult => ({ server: null, reason: "", checked: [c] });
  const res = (body: string, contentType = "text/html", status = 200) => ({
    status,
    contentType,
    location: null,
    body,
    remoteAddress: "127.0.0.1",
    remoteFamily: 4 as const,
  });
  /** A Vite dev server whose root is a folder with the given package name. */
  const vite =
    (name: string | null): Probe =>
    async (url) => {
      const p = new URL(url).pathname;
      if (p === "/") return res(INDEX);
      if (p === "/@vite/client") return res("export {}", "text/javascript");
      if (p === "/package.json" && name) return res(JSON.stringify({ name }), "application/json");
      return res("not found", "text/plain", 404);
    };

  it("is accepted in a repo with one app, and its stop() does nothing", async () => {
    const server = await findServerStartedAbove(project(), found(check(REPO)), { repo: () => ({ root: REPO, apps: 1 }), probe: vite(null), fs });
    expect(server).toMatchObject({ kind: "attached", owned: false, url: "http://localhost:5173", pid: 9, verifiedBy: "fingerprint" });
    expect(server!.reason).toContain(REPO);
    await server!.stop();
  });

  it("with several apps, is accepted only when it serves this project's package.json", async () => {
    const repo = () => ({ root: REPO, apps: 3 });
    expect(await findServerStartedAbove(project(), found(check(REPO)), { repo, probe: vite("shop"), fs })).not.toBeNull();
    expect(await findServerStartedAbove(project(), found(check(REPO)), { repo, probe: vite("admin"), fs })).toBeNull();
    expect(await findServerStartedAbove(project(), found(check(REPO)), { repo, probe: vite(null), fs })).toBeNull();
  });

  it("is turned down when it is not this framework's server, runs outside the repo, or the repo is a single app", async () => {
    const one = () => ({ root: REPO, apps: 1 });
    const notVite: Probe = async (url) => (new URL(url).pathname === "/" ? res("<h1>api</h1>") : res("", "text/plain", 404));
    expect(await findServerStartedAbove(project(), found(check(REPO)), { repo: one, probe: notVite, fs })).toBeNull();
    // Above the project, but above the repo too (a server started in the home folder).
    expect(await findServerStartedAbove(project(), found(check(path.resolve("/work"))), { repo: one, probe: vite("shop"), fs })).toBeNull();
    // A sibling folder is not "above".
    expect(await findServerStartedAbove(project(), found(check(path.join(REPO, "apps", "admin"))), { repo: one, probe: vite("shop"), fs })).toBeNull();
    expect(await findServerStartedAbove(project(), found(check(REPO)), { repo: () => null, probe: vite("shop"), fs })).toBeNull();
  });

  it("planDevServer attaches to such a server instead of starting a second one", async () => {
    const { lines, out } = sink();
    const plan = planDevServer({
      cwd: DIR,
      out,
      ...deps({ find: async () => found(check(REPO)), repo: () => ({ root: REPO, apps: 1 }), probe: vite(null), fs }),
    });
    const dev = await plan.connect();
    expect(dev).toMatchObject({ how: "attached", url: "http://localhost:5173/" });
    expect(lines).toHaveLength(1);
  });
});

describe("ownedProbe: a port only answers for startDevServer when the server there is this project's", () => {
  const answer = { status: 200, contentType: "text/html", location: null, body: "", remoteAddress: "::1", remoteFamily: 6 as const };
  const up: Probe = async () => answer;

  it("passes this project's server through and hides a neighbour's", async () => {
    const asked: string[] = [];
    const find: NonNullable<ConnectDeps["find"]> = async (_p, o) => {
      asked.push(`${o?.hosts?.[0]}:${o?.ports?.[0]}`);
      return o?.ports?.[0] === 5173 ? { server: attached("http://localhost:5173"), reason: "", checked: [] } : nothing;
    };
    const probe = ownedProbe(project(), find, up);
    expect(await probe("http://localhost:5173/")).toBe(answer);
    expect(await probe("http://[::1]:5174/")).toBeNull();
    expect(asked).toEqual(["localhost:5173", "::1:5174"]);
    // The "no" is remembered: the neighbour is not looked up again on the next poll.
    expect(await probe("http://[::1]:5174/")).toBeNull();
    expect(asked).toHaveLength(2);
  });

  it("asks nobody when nothing answers, and asks again once a 'no' is forgotten", async () => {
    let calls = 0;
    const find: NonNullable<ConnectDeps["find"]> = async () => (calls++, nothing);
    expect(await ownedProbe(project(), find, async () => null)("http://localhost:5173/")).toBeNull();
    expect(calls).toBe(0);
    const probe = ownedProbe(project(), find, up, 0);
    await probe("http://localhost:5173/");
    await new Promise((r) => setTimeout(r, 5));
    await probe("http://localhost:5173/");
    expect(calls).toBe(2);
  });

  it("is what planDevServer hands to startDevServer", async () => {
    const { out } = sink();
    let given: Probe | undefined;
    const plan = planDevServer({
      cwd: DIR,
      out,
      ...deps({
        find: async () => nothing,
        probe: up,
        start: async (_p, o) => {
          given = o?.probe;
          return started("http://localhost:5173");
        },
      }),
    });
    await plan.connect();
    expect(await given!("http://localhost:5175/")).toBeNull();
  });
});

describe("planDevServer: a dev server of the project that is still starting (#1569)", () => {
  const young = { pid: 4321, ageS: 2, command: "node /work/repo/apps/shop/node_modules/.bin/vite" };

  it("waits for it and attaches to it, saying which process, instead of starting a second one", async () => {
    const { lines, out } = sink();
    let looks = 0;
    const plan = planDevServer({
      cwd: DIR,
      out,
      ...deps({
        find: async () => (++looks < 3 ? nothing : { server: attached("http://localhost:5199"), reason: "", checked: [] }),
        starting: async () => [young],
        alive: () => true,
        pollMs: 5,
        startingWaitMs: 5000,
      }),
    });
    const dev = await plan.connect();
    expect(dev).toMatchObject({ how: "attached", url: "http://localhost:5199/" });
    expect(lines.join("")).toContain("Waiting for the dev server that is starting in this folder (process 4321");
    expect(lines.at(-1)).toContain("Attaching to your dev server at http://localhost:5199/ (process 41,");
    expect(lines.join("")).not.toContain("Starting your dev server");
  });

  it("starts its own when the starting one exits, or does not answer in time", async () => {
    for (const [alive, says] of [
      [() => false, "It stopped before it answered"],
      [() => true, "did not answer within"],
    ] as const) {
      const { lines, out } = sink();
      const plan = planDevServer({
        cwd: DIR,
        out,
        ...deps({
          find: async () => nothing,
          starting: async () => [young],
          alive,
          pollMs: 5,
          startingWaitMs: 50,
          start: async () => started("http://localhost:5174"),
        }),
      });
      const dev = await plan.connect();
      expect(dev.how).toBe("started");
      const text = lines.join("");
      expect(text).toContain(says);
      expect(text.indexOf(says)).toBeLessThan(text.indexOf("Starting your dev server"));
    }
  });
});
