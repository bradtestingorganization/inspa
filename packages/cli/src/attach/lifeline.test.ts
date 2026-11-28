/**
 * #1568: a dev server `inspa` started does not outlive `inspa`, even when `inspa` is killed outright (SIGKILL, a
 * fatal error) and none of its exit hooks run. The group lifeline (../launcher/owned.ts, `watchGroup`) does that.
 * Real processes. SIGHUP, SIGINT and SIGTERM are covered in test/cli.integration.test.ts and ./cleanup.test.ts;
 * all of them with the real CLI in e2e/inspa-exit.spec.ts.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";
import type { DetectedProject } from "../detect/index.js";
import { GROUP_LIFELINE_SOURCE, type GroupLifeline } from "../launcher/owned.js";
import { startDevServer, type SpawnFn } from "./start.js";

const posix = process.platform !== "win32";
const strays: number[] = [];
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

afterEach(() => {
  for (const pid of strays.splice(0)) {
    for (const target of [-pid, pid]) {
      try {
        process.kill(target, "SIGKILL");
      } catch {
        /* gone, as it should be */
      }
    }
  }
});

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

async function until(check: () => boolean, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) return false;
    await sleep(25);
  }
  return true;
}

/**
 * A stand-in `inspa`: starts a dev-server group the way start.ts does (detached), whose server child ignores
 * SIGTERM, then the watcher the way `watchGroup` does (`node -e`, detached, a stdin pipe it holds). Prints the
 * pids. With `release`, it tells the watcher to stand down at once (as `stop()` does once the group is gone).
 */
function standIn(release = false): Promise<{ inspa: ChildProcess; leader: number; server: number; watcher: number }> {
  const stubborn = `process.on("SIGTERM", () => {}); setInterval(() => {}, 1000);`;
  const leader = `const { spawn } = require("node:child_process");
const s = spawn(process.execPath, ["-e", ${JSON.stringify(stubborn)}], { stdio: "ignore" });
console.log(s.pid); setInterval(() => {}, 1000);`;
  const inspa = `const { spawn } = require("node:child_process");
const g = spawn(process.execPath, ["-e", ${JSON.stringify(leader)}], { detached: true, stdio: ["ignore", "pipe", "ignore"] });
const w = spawn(process.execPath, ["-e", ${JSON.stringify(GROUP_LIFELINE_SOURCE)}, String(g.pid), "500"], { detached: true, stdio: ["pipe", "ignore", "ignore"] });
${release ? 'w.stdin.write("release\\n");' : ""}
g.stdout.once("data", (b) => console.log(JSON.stringify({ leader: g.pid, server: Number(String(b).trim()), watcher: w.pid })));
setInterval(() => {}, 1000);`;
  const child = spawn(process.execPath, ["-e", inspa], { stdio: ["ignore", "pipe", "inherit"] });
  strays.push(child.pid!);
  return new Promise((resolve) => {
    let out = "";
    child.stdout!.on("data", (b: Buffer) => {
      out += b.toString();
      const line = out.split("\n").find((l) => l.startsWith("{"));
      if (!line) return;
      const pids = JSON.parse(line) as { leader: number; server: number; watcher: number };
      strays.push(pids.leader, pids.server, pids.watcher);
      resolve({ inspa: child, ...pids });
    });
  });
}

describe.runIf(posix)("the group lifeline (#1568)", () => {
  it("stops the whole dev server group, SIGTERM then SIGKILL, when inspa is SIGKILLed", async () => {
    const { inspa, leader, server, watcher } = await standIn();
    await sleep(300);
    expect([leader, server, watcher].every(alive)).toBe(true);
    process.kill(inspa.pid!, "SIGKILL");
    // The server ignores SIGTERM: gone only once the grace (500 ms here) has passed and SIGKILL followed.
    expect(await until(() => !alive(leader) && !alive(server), 5000)).toBe(true);
    expect(await until(() => !alive(watcher), 2000)).toBe(true);
  });

  it("stands down without touching the group once released", async () => {
    const { inspa, leader, server, watcher } = await standIn(true);
    expect(await until(() => !alive(watcher), 3000)).toBe(true);
    process.kill(inspa.pid!, "SIGKILL");
    await sleep(1000);
    expect(alive(leader) && alive(server)).toBe(true);
  });
});

describe.runIf(posix)("startDevServer and its lifeline", () => {
  const project: DetectedProject = {
    dir: process.cwd(),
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
  };
  const banner = `console.log("  ➜  Local:   http://localhost:5173/"); setInterval(() => {}, 1000);`;
  const spawnNode: SpawnFn = (_c, _a, options) => {
    const child = spawn(process.execPath, ["-e", banner], { ...options, cwd: process.cwd(), shell: false });
    strays.push(child.pid!);
    return child;
  };

  it("watches the server's group from the spawn, and releases it once stop() has ended the group", async () => {
    const watched: number[] = [];
    let released = 0;
    const lifeline = (pgid: number): GroupLifeline => {
      watched.push(pgid);
      return { pid: undefined, release: () => void released++ };
    };
    const server = await startDevServer(project, { spawn: spawnNode, lifeline, ports: [], killGraceMs: 500 });
    expect(watched).toEqual([server.pid]);
    expect(released).toBe(0);
    await server.stop();
    expect(alive(server.pid!)).toBe(false);
    expect(released).toBe(1);
  });

  it("starts the real watcher by default, and it exits once the server is stopped", async () => {
    let real: GroupLifeline | undefined;
    const { watchGroup } = await import("../launcher/owned.js");
    const server = await startDevServer(project, {
      spawn: spawnNode,
      ports: [],
      lifeline: (pgid) => (real = watchGroup(pgid, { graceMs: 500 })),
    });
    expect(real?.pid).toBeGreaterThan(0);
    strays.push(real!.pid!);
    expect(alive(real!.pid!)).toBe(true);
    await server.stop();
    expect(await until(() => !alive(real!.pid!), 3000)).toBe(true);
  });
});
