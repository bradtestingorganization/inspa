// Playwright project `inspa-exit` (derived from this file, see e2e/projects.mjs). No browser: real `inspa` processes.
//
// E2E for #1568: however `inspa` ends, it leaves no dev server it started, and never stops one it attached to.
// - Started by `inspa`: closing the terminal (SIGHUP), Ctrl+C (SIGINT), `kill` (SIGTERM), a crash (an uncaught error
//   inside `inspa`) and `kill -9` (SIGKILL: no hook of `inspa` runs; the group lifeline in
//   packages/cli/src/launcher/owned.ts stops the server) each leave nothing answering at the dev server's address.
// - Attached to (the developer ran `npm run dev` first): each of those leaves it answering.
//
// Runs against a throwaway copy of examples/ledgerly (examples/.e2e-inspa-exit-<random>/, gitignored).
import { spawn, type ChildProcess } from "node:child_process";
import { expect, test } from "@playwright/test";
import { cliBin, isUp, isWindows, killTree, makeDemoCopy, removeDir } from "./helpers";

test.skip(isWindows, "POSIX signals");

let tmp = "";
const running: ChildProcess[] = [];

/** A crash on demand: SIGUSR2 makes `inspa` throw an uncaught error, in its own process only. */
const CRASH_ON_USR2 = `data:text/javascript,${encodeURIComponent(
  'process.on("SIGUSR2", () => setImmediate(() => { throw new Error("simulated crash (e2e)"); }));',
)}`;

/** Start `inspa` in the copy; resolve with the process, its output and the dev server's address once it runs. */
function startInspa(): Promise<{ child: ChildProcess; log: () => string; devUrl: string; how: "started" | "attached" }> {
  let log = "";
  const child = spawn(process.execPath, ["--import", CRASH_ON_USR2, cliBin, "canvas", "--no-open", "--port", "0"], {
    cwd: tmp,
    env: { ...process.env, INSPA_AGENT: "fake", NO_COLOR: "1", FORCE_COLOR: "0", INSPA_SKIP_BROWSER_CHECK: "1" },
    stdio: ["ignore", "pipe", "pipe"],
    // Like a terminal's job: its own group, so the signal reaches `inspa` only and not a server it started.
    detached: true,
  });
  running.push(child);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`inspa did not start in 90s:\n${log}`)), 90_000);
    const onData = (buf: Buffer) => {
      log += buf.toString();
      if (!/Inspa is running at/.test(log)) return;
      const started = /Dev server running at (http:\/\/\S+)/.exec(log);
      const attached = /Attaching to your dev server at (http:\/\/\S+)/.exec(log);
      const m = started ?? attached;
      if (!m) return;
      clearTimeout(timer);
      resolve({ child, log: () => log, devUrl: m[1]!, how: started ? "started" : "attached" });
    };
    child.stdout!.on("data", onData);
    child.stderr!.on("data", onData);
    child.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`inspa exited (code ${code}) before starting:\n${log}`));
    });
  });
}

/** Send `inspa` the way it ends and wait for it to be gone. */
async function end(child: ChildProcess, how: string): Promise<void> {
  const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
  process.kill(child.pid!, how === "crash" ? "SIGUSR2" : (how as NodeJS.Signals));
  await exited;
}

async function expectDown(url: string, message: string): Promise<void> {
  await expect.poll(() => isUp(url), { message, timeout: 20_000, intervals: [250, 500, 1000] }).toBe(false);
}

test.beforeAll(() => {
  tmp = makeDemoCopy(".e2e-inspa-exit-");
});

test.afterAll(async () => {
  for (const child of running) {
    await killTree(child);
    try {
      process.kill(-child.pid!, "SIGKILL"); // its group too: npm's vite
    } catch {
      /* gone */
    }
  }
  if (tmp) await removeDir(tmp);
});

test.describe.configure({ mode: "serial" });

for (const how of ["SIGHUP", "SIGINT", "SIGTERM", "crash", "SIGKILL"]) {
  test(`${how}: the dev server inspa started is stopped`, async () => {
    test.setTimeout(150_000);
    const inspa = await startInspa();
    expect(inspa.how, inspa.log()).toBe("started");
    expect(await isUp(inspa.devUrl)).toBe(true);
    await end(inspa.child, how);
    if (how === "crash") expect(inspa.log()).toContain("simulated crash (e2e)");
    await expectDown(inspa.devUrl, `the dev server at ${inspa.devUrl} outlived inspa (${how})`);
  });
}

test("a dev server inspa attached to outlives every way inspa ends", async () => {
  test.setTimeout(240_000);
  // The developer's own server, started before `inspa`.
  const dev = spawn("npm", ["run", "dev"], {
    cwd: tmp,
    stdio: ["ignore", "pipe", "pipe"],
    detached: true,
    env: { ...process.env, BROWSER: "none", NO_COLOR: "1", FORCE_COLOR: "0" },
  });
  running.push(dev);
  let out = "";
  dev.stdout!.on("data", (b: Buffer) => (out += b.toString()));
  dev.stderr!.on("data", (b: Buffer) => (out += b.toString()));
  // eslint-disable-next-line no-control-regex
  await expect.poll(() => /Local:\s+http/.test(out.replace(/\u001b\[[0-9;]*m/g, "")), { message: out, timeout: 60_000 }).toBe(true);
  for (const how of ["SIGHUP", "SIGINT", "SIGTERM", "crash", "SIGKILL"]) {
    const inspa = await startInspa();
    expect(inspa.how, inspa.log()).toBe("attached");
    await end(inspa.child, how);
    // Give a wrongly fired lifeline or exit hook the time it would take.
    await new Promise((r) => setTimeout(r, 2500));
    await expect.poll(() => isUp(inspa.devUrl), { message: `inspa (${how}) stopped the server it attached to`, timeout: 10_000 }).toBe(true);
  }
});
