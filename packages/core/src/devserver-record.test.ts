/**
 * Under the desktop app a dev server's process group is recorded in INSPA_PROC_DIR (#1466), so the app can stop it
 * even when the project session that started it is killed first. A tiny HTTP server stands in for Vite.
 * The record goes once the whole group is gone, not when `npm` exits: the server may take longer, and on Linux its
 * exited members may linger as zombies until PID 1 reaps them (#1696).
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { getFreePort, npmDevServer, processGroupRunning } from "./devserver.js";

const tmp = mkdtempSync(path.join(tmpdir(), "inspa-devserver-record-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe.runIf(process.platform !== "win32")("npmDevServer under the desktop app", () => {
  it("records its process group while it runs and forgets it once stopped", async () => {
    const project = path.join(tmp, "app");
    const dir = path.join(tmp, "run");
    writeFileSync(path.join(tmp, "package.json"), "{}");
    rmSync(project, { recursive: true, force: true });
    await import("node:fs").then((fs) => fs.mkdirSync(project, { recursive: true }));
    writeFileSync(path.join(project, "package.json"), JSON.stringify({ name: "app", private: true, scripts: { dev: "node server.cjs" } }));
    writeFileSync(
      path.join(project, "server.cjs"),
      `const port = Number(process.argv[process.argv.indexOf("--port") + 1]);\nrequire("node:http").createServer((q, s) => s.end("ok")).listen(port, "localhost");\n`,
    );
    const before = process.env.INSPA_PROC_DIR;
    process.env.INSPA_PROC_DIR = dir;
    try {
      const t = Date.now();
      const server = await npmDevServer({ timeoutMs: 20_000 })({ cwd: project, port: await getFreePort() });
      const files = readdirSync(dir).filter((f) => f.endsWith(".json"));
      expect(files).toHaveLength(1);
      const rec = JSON.parse(readFileSync(path.join(dir, files[0]!), "utf8")) as { pid: number; after: number; before: number; what: string };
      expect(rec.what).toBe("dev server");
      expect(rec.after).toBeGreaterThanOrEqual(t);
      expect(rec.before).toBeGreaterThanOrEqual(rec.after);
      expect(() => process.kill(-rec.pid, 0)).not.toThrow();
      await server.stop();
      const file = path.join(dir, files[0]!);
      const end = Date.now() + 5000;
      while (existsSync(file) && Date.now() < end) await new Promise((r) => setTimeout(r, 50));
      expect(existsSync(file)).toBe(false);
    } finally {
      if (before === undefined) delete process.env.INSPA_PROC_DIR;
      else process.env.INSPA_PROC_DIR = before;
    }
  }, 30_000);

  it("keeps the record while part of the group outlives npm, and forgets it once that has gone", async () => {
    const project = path.join(tmp, "slow");
    const dir = path.join(tmp, "run-slow");
    await import("node:fs").then((fs) => fs.mkdirSync(project, { recursive: true }));
    writeFileSync(path.join(project, "package.json"), JSON.stringify({ name: "slow", private: true, scripts: { dev: "node server.cjs" } }));
    // Like a dev server's helper that tidies up on SIGTERM: the server starts a child (same group) that exits a second
    // after the group's SIGTERM, and listens once the child is ready. npm waits only for its own child, the server
    // (macOS: sh execs it) or sh (Linux), and both of those exit at once, so npm exits before the helper.
    writeFileSync(
      path.join(project, "server.cjs"),
      [
        `const port = Number(process.argv[process.argv.indexOf("--port") + 1]);`,
        `const helper = require("node:child_process").spawn(process.execPath, ["-e", 'process.on("SIGTERM", () => setTimeout(() => process.exit(0), 1000)); console.log("ready"); setInterval(() => {}, 1000);'], { stdio: ["ignore", "pipe", "ignore"] });`,
        `helper.stdout.once("data", () => require("node:http").createServer((q, s) => s.end("ok")).listen(port, "localhost"));`,
        `process.on("SIGTERM", () => process.exit(0));`,
        ``,
      ].join("\n"),
    );
    const before = process.env.INSPA_PROC_DIR;
    process.env.INSPA_PROC_DIR = dir;
    try {
      const server = await npmDevServer({ timeoutMs: 20_000 })({ cwd: project, port: await getFreePort() });
      const [name] = readdirSync(dir).filter((f) => f.endsWith(".json"));
      const file = path.join(dir, name!);
      const pgid = Number(name!.replace(/\.json$/, ""));
      await server.stop(); // npm has exited; the helper has not
      let sawRunning = false;
      const end = Date.now() + 10_000;
      for (;;) {
        // Checked in this order, a record found missing while the group still runs was removed too early.
        const recorded = existsSync(file);
        const running = processGroupRunning(pgid);
        if (running) {
          sawRunning = true;
          expect(recorded).toBe(true);
        }
        if (!recorded || Date.now() > end) break;
        await new Promise((r) => setTimeout(r, 25));
      }
      expect(sawRunning).toBe(true);
      expect(existsSync(file)).toBe(false);
      expect(processGroupRunning(pgid)).toBe(false);
    } finally {
      if (before === undefined) delete process.env.INSPA_PROC_DIR;
      else process.env.INSPA_PROC_DIR = before;
    }
  }, 30_000);
});

describe.runIf(process.platform === "linux")("processGroupRunning on Linux", () => {
  it("counts a group whose only member is a zombie as gone, though kill(-pgid, 0) still finds it", async () => {
    // `sleep 1` gets a group of its own (setsid), then its parent becomes `sleep 5`, which never reaps it.
    const holder = spawn("sh", ["-c", "setsid sleep 1 & echo $!; exec sleep 5"], { detached: true, stdio: ["ignore", "pipe", "ignore"] });
    try {
      let out = "";
      holder.stdout!.on("data", (b: Buffer) => (out += b.toString()));
      const end = Date.now() + 5000;
      while (!out.includes("\n") && Date.now() < end) await new Promise((r) => setTimeout(r, 10));
      const pgid = Number(out.trim());
      expect(pgid).toBeGreaterThan(1);
      // setsid runs just after the fork, so the group may not exist yet when its pid is printed.
      while (!processGroupRunning(pgid) && Date.now() < end) await new Promise((r) => setTimeout(r, 5));
      expect(processGroupRunning(pgid)).toBe(true); // sleeping
      while (processGroupRunning(pgid) && Date.now() < end) await new Promise((r) => setTimeout(r, 25));
      expect(processGroupRunning(pgid)).toBe(false);
      const state = readFileSync(`/proc/${pgid}/stat`, "utf8").split(") ")[1]!.split(" ")[0];
      expect(state).toBe("Z");
      expect(() => process.kill(-pgid, 0)).not.toThrow();
    } finally {
      try {
        process.kill(-holder.pid!, "SIGKILL");
      } catch {
        /* gone */
      }
    }
  }, 15_000);
  // A C program whose main thread exits (pthread_exit) while a second thread runs: its /proc/<pid>/stat says Z, but
  // the process runs. Node cannot do this (its main thread exiting ends the process), so it needs a C compiler.
  const cc = process.platform === "linux" && spawnSync("cc", ["--version"], { stdio: "ignore" }).status === 0;
  it.skipIf(!cc)("counts a process whose main thread has exited but another thread runs as running (needs cc)", async () => {
    const src = path.join(tmp, "leader-exit.c");
    const bin = path.join(tmp, "leader-exit");
    writeFileSync(
      src,
      "#include <pthread.h>\n#include <unistd.h>\nstatic void *spin(void *a) { (void)a; sleep(3); return 0; }\nint main(void) { pthread_t t; pthread_create(&t, 0, spin, 0); pthread_exit(0); }\n",
    );
    expect(spawnSync("cc", ["-pthread", "-o", bin, src], { stdio: "inherit" }).status).toBe(0);
    const proc = spawn(bin, [], { detached: true, stdio: "ignore" }); // its own group: pgid = pid
    const pid = proc.pid!;
    const exitedP = new Promise((r) => proc.once("exit", r));
    try {
      const mainState = () => readFileSync(`/proc/${pid}/stat`, "utf8").split(") ")[1]!.split(" ")[0];
      const end = Date.now() + 2500;
      while (mainState() !== "Z" && Date.now() < end) await new Promise((r) => setTimeout(r, 10));
      expect(mainState()).toBe("Z"); // the main thread has exited...
      expect(processGroupRunning(pid)).toBe(true); // ...but its other thread runs
      await exitedP;
      expect(processGroupRunning(pid)).toBe(false);
    } finally {
      try {
        process.kill(-pid, "SIGKILL");
      } catch {
        /* gone */
      }
    }
  }, 15_000);
});
