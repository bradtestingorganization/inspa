// Parallel worktrees don't break each other (#1672, BLD-WT): `npm run stop:servers` stops only this worktree's
// processes, and no root script runs a shared turbo daemon.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { SERVER_COMMAND, TAG, ancestorsOf, listProcesses, ownerOf, selectServers } from "./stop-servers.mjs";

const repo = fileURLToPath(new URL("..", import.meta.url));
const script = join(repo, "scripts", "stop-servers.mjs");

describe("selectServers", () => {
  const main = "/home/u/inspa";
  const wt = "/home/u/inspa/.claude/worktrees/a";
  const other = "/home/u/inspa/.claude/worktrees/b";
  const roots = [main, wt, other];
  const procs = [
    { pid: 10, ppid: 1, cmd: "node /x/vite.js --port 1", cwd: "/tmp", tag: wt },
    { pid: 11, ppid: 1, cmd: "node /x/vite.js --port 2", cwd: "/tmp", tag: other },
    { pid: 12, ppid: 1, cmd: "node ../../packages/cli/bin/inspa.js --no-open", cwd: `${wt}/examples/invoices` },
    { pid: 13, ppid: 1, cmd: "node ../../packages/cli/bin/inspa.js --no-open", cwd: `${other}/examples/invoices` },
    { pid: 14, ppid: 1, cmd: "bash", cwd: wt },
    { pid: 15, ppid: 1, cmd: "node node_modules/vite/bin/vite.js", cwd: wt, tag: wt },
    { pid: 16, ppid: 1, cmd: "node /x/inspa.js", cwd: `${main}/examples` },
  ];

  it("takes this worktree's tagged processes and its servers by cwd, nothing of a sibling's", () => {
    const got = selectServers(procs, { root: wt, roots, protect: new Set([15]) });
    expect(got.map((p) => [p.pid, p.why])).toEqual([
      [10, "tag"],
      [12, "cwd"],
    ]);
  });

  it("from the main checkout, leaves the worktrees nested inside it alone", () => {
    const got = selectServers(procs, { root: main, roots, protect: new Set() });
    expect(got.map((p) => p.pid)).toEqual([16]);
  });

  it("finds the deepest worktree and a process's parents", () => {
    expect(ownerOf(`${wt}/x`, roots)).toBe(wt);
    expect(ownerOf("/home/u/inspa-other", roots)).toBeUndefined();
    const tree = [
      { pid: 1, ppid: 0, cmd: "init" },
      { pid: 5, ppid: 1, cmd: "npm" },
      { pid: 9, ppid: 5, cmd: "node stop-servers" },
    ];
    expect([...ancestorsOf(9, tree)].sort()).toEqual([1, 5, 9]);
    expect(SERVER_COMMAND.test("bash")).toBe(false);
    expect(SERVER_COMMAND.test("/opt/chrome-linux/headless_shell --remote-debugging-pipe")).toBe(true);
  });
});

describe.skipIf(process.platform !== "linux")("npm run stop:servers, for real", () => {
  const children = [];
  const dirs = [];
  afterEach(() => {
    for (const c of children.splice(0)) if (c.exitCode === null && c.signalCode === null) c.kill("SIGKILL");
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  function gitDir() {
    const d = realpathSync(mkdtempSync(join(tmpdir(), "stop-servers-")));
    dirs.push(d);
    execFileSync("git", ["init", "-q", d]);
    return d;
  }
  function idle(env, cwd) {
    const c = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
      cwd,
      env: { ...process.env, ...env },
      stdio: "ignore",
    });
    children.push(c);
    return c;
  }
  const exited = (c) => (c.exitCode !== null || c.signalCode !== null ? Promise.resolve() : new Promise((r) => c.once("exit", r)));

  it("stops the processes tagged with this worktree and leaves another worktree's running", async () => {
    const a = gitDir();
    const b = gitDir();
    const mine = idle({ [TAG]: a }, tmpdir());
    const theirs = idle({ [TAG]: b }, tmpdir());
    const untagged = idle({ [TAG]: "" }, a); // in the worktree, but not a server
    // A server started by hand in the worktree: no tag, matched by its cwd and command line.
    mkdirSync(join(a, "vite", "bin"), { recursive: true });
    const byHand = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)", "vite/bin/vite.js"], {
      cwd: a,
      env: { ...process.env, [TAG]: "" },
      stdio: "ignore",
    });
    children.push(byHand);
    await new Promise((r) => setTimeout(r, 200));

    const pids = (listProcesses() ?? []).map((p) => p.pid);
    expect(pids).toEqual(expect.arrayContaining([mine.pid, theirs.pid, byHand.pid]));

    const dry = spawnSync(process.execPath, [script, "--dry-run"], { cwd: a, encoding: "utf8" });
    expect(dry.stdout).toContain(`would stop 2 process(es) from ${a}`);

    const run = spawnSync(process.execPath, [script], { cwd: a, encoding: "utf8" });
    expect(run.status).toBe(0);
    expect(run.stdout).toContain(String(mine.pid));
    expect(run.stdout).toContain(String(byHand.pid));
    expect(run.stdout).not.toContain(String(theirs.pid));
    await Promise.all([exited(mine), exited(byHand)]);
    expect(theirs.exitCode).toBeNull();
    expect(untagged.exitCode).toBeNull();

    const again = spawnSync(process.execPath, [script], { cwd: a, encoding: "utf8" });
    expect(again.stdout).toContain(`nothing running from ${a}`);
  });
});

describe("no shared turbo daemon", () => {
  it("turbo run uses no daemon, and no root script asks for one", () => {
    // turbo 2.x dropped the daemon from `turbo run`; `--no-daemon` and `"daemon": false` are deprecated and only warn.
    // This pins it: a turbo that still runs one for `turbo run` fails here.
    const turbo = join(repo, "node_modules", "turbo", "bin", "turbo");
    const help = spawnSync(process.execPath, [turbo, "run", "--help"], { cwd: repo, encoding: "utf8" });
    expect(help.stdout).toMatch(/daemon is no longer used for `turbo run`/);
    const scripts = JSON.parse(readFileSync(join(repo, "package.json"), "utf8")).scripts;
    for (const cmd of Object.values(scripts)) expect(cmd).not.toMatch(/--daemon\b/);
    expect(readFileSync(join(repo, "turbo.json"), "utf8")).not.toMatch(/"daemon"\s*:\s*true/);
  });
});
