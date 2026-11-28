/**
 * Process ownership for the desktop app (#1466): the records the shell sweeps, and the session lifeline.
 * Real processes, no Tauri: the shell's sweep itself is tested in Rust (apps/desktop/src-tauri/src/procs.rs).
 */
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { processGroupRunning } from "@inspa/core";
import { LIFELINE_IMPORT, PROC_DIR_ENV, recordGroup, withoutLifeline, type GroupRecord } from "./owned.js";
import { createProjectSessions } from "./session.js";

const posix = process.platform !== "win32";
const tmp = realpathSync(mkdtempSync(path.join(tmpdir(), "inspa-owned-")));
process.on("exit", () => rmSync(tmp, { recursive: true, force: true }));
const strays: number[] = [];

afterEach(() => {
  for (const pid of strays.splice(0)) {
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        /* gone, as it should be */
      }
    }
  }
});

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
async function until(check: () => boolean, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) return false;
    await sleep(25);
  }
  return true;
}
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function spawnGroup(code: string): { child: ChildProcess; after: number } {
  const after = Date.now();
  const child = spawn(process.execPath, ["-e", code], { detached: true, stdio: "ignore" });
  strays.push(child.pid!);
  return { child, after };
}

describe.runIf(posix)("recordGroup", () => {
  it("writes {pid, after, before, what} into INSPA_PROC_DIR, with the leader's start inside the window", () => {
    const dir = path.join(tmp, "run-a");
    const { child, after } = spawnGroup("setInterval(()=>{},1000)");
    const file = recordGroup(child, after, "dev server", { [PROC_DIR_ENV]: dir });
    expect(file).toBe(path.join(dir, `${child.pid}.json`));
    const rec = JSON.parse(readFileSync(file!, "utf8")) as GroupRecord;
    expect(rec).toMatchObject({ pid: child.pid, after, what: "dev server" });
    expect(rec.before).toBeGreaterThanOrEqual(rec.after);
    // ps only gives whole seconds, so this is the coarse version of the shell's check.
    const lstart = spawnSync("ps", ["-o", "lstart=", "-p", String(child.pid)], { encoding: "utf8" }).stdout.trim();
    const started = Date.parse(lstart);
    expect(started).toBeGreaterThanOrEqual(Math.floor(rec.after / 1000) * 1000 - 1000);
    expect(started).toBeLessThanOrEqual(rec.before + 1000);
    expect(readdirSync(dir).filter((f) => f.endsWith(".tmp"))).toEqual([]);
  });

  it("removes the record once the child exits and its group is empty", async () => {
    const dir = path.join(tmp, "run-b");
    const { child, after } = spawnGroup("setTimeout(()=>{},100)");
    const file = recordGroup(child, after, "install", { [PROC_DIR_ENV]: dir })!;
    expect(existsSync(file)).toBe(true);
    expect(await until(() => !existsSync(file), 5000)).toBe(true);
  });

  it("keeps the record while the group outlives its leader, so the shell can sweep it", async () => {
    const dir = path.join(tmp, "run-c");
    // The leader starts a member in its own group and exits at once.
    const { child, after } = spawnGroup(
      `const c = require("node:child_process").spawn(process.execPath, ["-e", "setInterval(()=>{},1000)"], { stdio: "ignore" }); require("node:fs").writeFileSync(${JSON.stringify(path.join(tmp, "member.pid"))}, String(c.pid)); c.unref(); setTimeout(()=>process.exit(0), 50);`,
    );
    const file = recordGroup(child, after, "dev server", { [PROC_DIR_ENV]: dir })!;
    await new Promise((r) => child.once("exit", r));
    await sleep(300);
    const member = Number(readFileSync(path.join(tmp, "member.pid"), "utf8"));
    strays.push(member);
    expect(alive(member)).toBe(true);
    expect(existsSync(file)).toBe(true);
  });

  it("keeps the record while part of the group outlives npm, and removes it once that has gone (#1758)", async () => {
    const dir = path.join(tmp, "run-npm");
    const project = path.join(tmp, "slow-app");
    spawnSync("mkdir", ["-p", project]);
    writeFileSync(path.join(project, "package.json"), JSON.stringify({ name: "slow-app", private: true, scripts: { dev: "node server.cjs" } }));
    // The server starts a helper in its group that exits a second after the group's SIGTERM, and is ready once the
    // helper is. npm's own child (the server, or sh on Linux) exits at once, so npm exits before the helper.
    const ready = path.join(project, "ready");
    writeFileSync(
      path.join(project, "server.cjs"),
      [
        `const helper = require("node:child_process").spawn(process.execPath, ["-e", 'process.on("SIGTERM", () => setTimeout(() => process.exit(0), 1000)); console.log("ready"); setInterval(() => {}, 1000);'], { stdio: ["ignore", "pipe", "ignore"] });`,
        `helper.stdout.once("data", () => require("node:fs").writeFileSync(${JSON.stringify(ready)}, "1"));`,
        `process.on("SIGTERM", () => process.exit(0));`,
        `setInterval(() => {}, 1000);`,
        ``,
      ].join("\n"),
    );
    const after = Date.now();
    const child = spawn(process.platform === "win32" ? "npm.cmd" : "npm", ["run", "dev"], { cwd: project, detached: true, stdio: "ignore" });
    strays.push(child.pid!);
    const pgid = child.pid!;
    const file = recordGroup(child, after, "dev server", { [PROC_DIR_ENV]: dir })!;
    expect(await until(() => existsSync(ready), 20_000)).toBe(true);
    const exited = new Promise((r) => child.once("exit", r));
    process.kill(-pgid, "SIGTERM");
    await exited; // npm has gone; the helper has not
    let sawRunning = false;
    const end = Date.now() + 10_000;
    for (;;) {
      // In this order, a record found missing while the group still runs was removed too early.
      const recorded = existsSync(file);
      const running = processGroupRunning(pgid);
      if (running) {
        sawRunning = true;
        expect(recorded).toBe(true);
      }
      if (!recorded || Date.now() > end) break;
      await sleep(25);
    }
    expect(sawRunning).toBe(true);
    expect(existsSync(file)).toBe(false);
  }, 30_000);

  it("stops looking after the bound: a group that outlives it stays recorded, for the sweep", async () => {
    const dir = path.join(tmp, "run-bound");
    const memberFile = path.join(tmp, "bound-member.pid");
    // The leader exits at once; a member of its group lives 1.2 s, past a 300 ms bound.
    const { child, after } = spawnGroup(
      `const c = require("node:child_process").spawn(process.execPath, ["-e", "setTimeout(()=>{},1200)"], { stdio: "ignore" }); require("node:fs").writeFileSync(${JSON.stringify(memberFile)}, String(c.pid)); c.unref(); setTimeout(()=>process.exit(0), 50);`,
    );
    const file = recordGroup(child, after, "dev server", { [PROC_DIR_ENV]: dir }, { forgetWithinMs: 300 })!;
    await new Promise((r) => child.once("exit", r));
    const member = Number(readFileSync(memberFile, "utf8"));
    strays.push(member);
    expect(processGroupRunning(child.pid!)).toBe(true);
    expect(await until(() => !processGroupRunning(child.pid!), 10_000)).toBe(true); // the member has gone...
    await sleep(1500);
    expect(existsSync(file)).toBe(true); // ...but nobody looked any more
  }, 20_000);

  // A member whose main thread has exited (pthread_exit) while another thread runs: its /proc/<pid>/stat says Z. Node
  // cannot do this (its main thread exiting ends the process), so it needs a C compiler; Linux only (/proc).
  const cc = process.platform === "linux" && spawnSync("cc", ["--version"], { stdio: "ignore" }).status === 0;
  it.skipIf(!cc)("keeps the record while a member whose main thread has exited still runs another thread (Linux, needs cc)", async () => {
    const src = path.join(tmp, "leader-exit.c");
    const bin = path.join(tmp, "leader-exit");
    writeFileSync(
      src,
      "#include <pthread.h>\n#include <unistd.h>\nstatic void *spin(void *a) { (void)a; sleep(3); return 0; }\nint main(void) { pthread_t t; pthread_create(&t, 0, spin, 0); pthread_exit(0); }\n",
    );
    expect(spawnSync("cc", ["-pthread", "-o", bin, src], { stdio: "inherit" }).status).toBe(0);
    const dir = path.join(tmp, "run-threads");
    const memberFile = path.join(tmp, "thread-member.pid");
    // The leader starts the program in its own group and exits at once.
    const { child, after } = spawnGroup(
      `const c = require("node:child_process").spawn(${JSON.stringify(bin)}, [], { stdio: "ignore" }); require("node:fs").writeFileSync(${JSON.stringify(memberFile)}, String(c.pid)); c.unref(); setTimeout(()=>process.exit(0), 50);`,
    );
    const file = recordGroup(child, after, "dev server", { [PROC_DIR_ENV]: dir })!;
    await new Promise((r) => child.once("exit", r));
    const member = Number(readFileSync(memberFile, "utf8"));
    strays.push(member);
    const mainState = () => {
      try {
        return readFileSync(`/proc/${member}/stat`, "utf8").split(") ")[1]!.split(" ")[0];
      } catch {
        return "gone";
      }
    };
    expect(await until(() => mainState() === "Z", 1500)).toBe(true); // main thread exited, the other one sleeps
    await sleep(400); // several looks have happened
    expect(mainState()).toBe("Z");
    expect(existsSync(file)).toBe(true);
    expect(await until(() => !existsSync(file), 10_000)).toBe(true); // gone once its last thread has
  }, 20_000);

  it("does nothing outside the desktop app", () => {
    const { child, after } = spawnGroup("setTimeout(()=>{},50)");
    expect(recordGroup(child, after, "dev server", {})).toBeUndefined();
  });

  it("a project session started by the launcher is recorded", async () => {
    const dir = path.join(tmp, "run-d");
    const proj = path.join(tmp, "proj");
    rmSync(proj, { recursive: true, force: true });
    spawnSync("mkdir", ["-p", proj]);
    writeFileSync(path.join(proj, "vite.config.ts"), "export default {};\n");
    const fixture = path.join(tmp, "fake-session.mjs");
    writeFileSync(fixture, `process.stdout.write("Inspa is running at http://127.0.0.1:1/\\n"); setInterval(()=>{},1000);\n`);
    const before = process.env[PROC_DIR_ENV];
    process.env[PROC_DIR_ENV] = dir;
    try {
      const s = createProjectSessions({ command: () => ({ cmd: process.execPath, args: [fixture] }), killTimeoutMs: 2000 });
      const session = await s.open(proj);
      strays.push(session.pid);
      const rec = JSON.parse(readFileSync(path.join(dir, `${session.pid}.json`), "utf8")) as GroupRecord;
      expect(rec.what).toBe("project session");
      await s.closeAll();
      expect(await until(() => !existsSync(path.join(dir, `${session.pid}.json`)), 3000)).toBe(true);
    } finally {
      if (before === undefined) delete process.env[PROC_DIR_ENV];
      else process.env[PROC_DIR_ENV] = before;
    }
  });
});

describe.runIf(posix)("the session lifeline", () => {
  /**
   * A stand-in launcher that starts a stand-in session the way session.ts does (`node --import <lifeline>`, its own
   * group, a stdin pipe it holds), prints the session's pid, then waits to be killed. The session runs its SIGTERM
   * handler (the real CLI stops its dev server there) and writes a marker.
   */
  function startLauncher(marker: string): ChildProcess {
    const session = `process.on("SIGTERM", () => { require("node:fs").writeFileSync(${JSON.stringify(marker)}, "stopped"); process.exit(0); }); setInterval(()=>{},1000);`;
    const launcher = `const { spawn } = require("node:child_process");
const s = spawn(process.execPath, ["--import", ${JSON.stringify(LIFELINE_IMPORT)}, "-e", ${JSON.stringify(session)}], { detached: true, stdio: ["pipe", "ignore", "inherit"] });
process.stdout.write(s.pid + "\\n");
setInterval(()=>{},1000);`;
    const l = spawn(process.execPath, ["-e", launcher], { stdio: ["ignore", "pipe", "inherit"] });
    strays.push(l.pid!);
    return l;
  }
  const sessionPid = (l: ChildProcess) =>
    new Promise<number>((ok) => {
      let out = "";
      l.stdout!.on("data", (b: Buffer) => {
        out += b.toString();
        if (out.includes("\n")) ok(Number(out.trim()));
      });
    });

  it("stops the session through its SIGTERM path within seconds when the launcher is SIGKILLed", async () => {
    const marker = path.join(tmp, "stopped-kill");
    const l = startLauncher(marker);
    const pid = await sessionPid(l);
    strays.push(pid);
    await sleep(300);
    expect(alive(pid)).toBe(true);
    const t = Date.now();
    process.kill(l.pid!, "SIGKILL");
    expect(await until(() => !alive(pid), 5000)).toBe(true);
    expect(Date.now() - t).toBeLessThan(3000);
    expect(readFileSync(marker, "utf8")).toBe("stopped");
  });

  it("does not keep an otherwise finished session alive", async () => {
    // The pipe stays open (the launcher is alive), yet the session exits when its own work is done.
    const c = spawn(process.execPath, ["--import", LIFELINE_IMPORT, "-e", "setTimeout(()=>{}, 50)"], { stdio: ["pipe", "ignore", "ignore"] });
    strays.push(c.pid!);
    const code = await new Promise<number | null>((ok) => c.once("exit", (n) => ok(n)));
    expect(code).toBe(0);
    c.stdin!.destroy();
  });

  it("forces the exit when the session ignores SIGTERM", async () => {
    // The 15 s fallback is too slow for a unit test; the source must at least carry it.
    const { LIFELINE_SOURCE } = await import("./owned.js");
    expect(LIFELINE_SOURCE).toContain("process.exit(1), 15000");
  });
});

describe("the session lifeline, on every platform", () => {
  /**
   * A stand-in session started as session.ts starts one (`node --import <lifeline>`, a stdin pipe this test holds):
   * its SIGTERM handler writes a marker. `worker` makes it start a worker thread, as the CLI's proxy does: `--import`
   * runs there too, and the lifeline used to stop the whole session from inside it about a second after it opened.
   */
  function startSession(marker: string, worker: boolean): ChildProcess {
    const code = `const { writeFileSync } = require("node:fs");
process.on("SIGTERM", () => { writeFileSync(${JSON.stringify(marker)}, "stopped"); process.exit(0); });
${worker ? `new (require("node:worker_threads").Worker)("setTimeout(() => {}, 300)", { eval: true });` : ""}
setInterval(() => {}, 1000);`;
    const c = spawn(process.execPath, ["--import", LIFELINE_IMPORT, "-e", code], { stdio: ["pipe", "ignore", "inherit"], windowsHide: true });
    strays.push(c.pid!);
    return c;
  }
  const exited = (c: ChildProcess) => c.exitCode !== null || c.signalCode !== null;

  for (const worker of [false, true]) {
    it(`stays up while the launcher does, then stops through its SIGTERM path when the launcher goes${worker ? " (with a worker thread)" : ""}`, async () => {
      const marker = path.join(tmp, `stopped-${worker ? "worker" : "plain"}`);
      const c = startSession(marker, worker);
      // Past two of the lifeline's 1 s parent checks, and the worker's start and exit.
      await sleep(2500);
      expect(exited(c)).toBe(false);
      expect(existsSync(marker)).toBe(false);
      const t = Date.now();
      c.stdin!.end(); // what the kernel does to the pipe when the launcher dies
      expect(await until(() => exited(c), 5000)).toBe(true);
      expect(Date.now() - t).toBeLessThan(3000);
      // Its own stop ran (on Windows too, where a self-SIGTERM would have ended it at once and left its dev server).
      expect(readFileSync(marker, "utf8")).toBe("stopped");
    }, 15_000);
  }
});

describe("withoutLifeline", () => {
  it("drops the lifeline from execArgv, in both spellings, and keeps everything else", () => {
    expect(withoutLifeline(["--import", LIFELINE_IMPORT, "--import", "tsx", "--enable-source-maps"])).toEqual(["--import", "tsx", "--enable-source-maps"]);
    expect(withoutLifeline([`--import=${LIFELINE_IMPORT}`, "--inspect"])).toEqual(["--inspect"]);
    expect(withoutLifeline([])).toEqual([]);
  });
});
