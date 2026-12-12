#!/usr/bin/env node
// `npm run stop:servers` (#1672, BLD-WT): stop the servers this worktree started, and only those.
//
// Several engineer worktrees share one machine. `pkill -f inspa.js` kills every worktree's e2e servers and turns
// their runs red, so nobody needs it: this script finds this worktree's processes two ways and leaves the rest alone.
//   1. The tag: playwright.config.ts sets INSPA_WORKTREE=<this worktree's root> in its env, so its webServers, every
//      `inspa` a spec starts, their dev servers and browsers carry it (children inherit the env). Any process tagged
//      with this worktree is stopped, wherever its cwd is.
//   2. The cwd: a server started by hand (`cd examples/invoices && node ../../packages/cli/bin/inspa.js`, `npx vite`)
//      has no tag, so a process whose working directory is in this worktree and whose command line is a server's
//      (inspa.js, vite, next, playwright's browsers) is stopped too. Worktrees nest (the main checkout holds
//      .claude/worktrees/*), so a cwd belongs to the deepest worktree that contains it.
// Never stopped: this script, its parents (npm, the shell, the agent that ran it), and anything that matches neither.
//
//   npm run stop:servers               stop them (SIGTERM, then SIGKILL after 5 s)
//   npm run stop:servers -- --dry-run  list them only
//
// Linux reads /proc; macOS uses ps and lsof. Windows is not supported (it prints so and exits 0).
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, readlinkSync, realpathSync } from "node:fs";
import { dirname, sep } from "node:path";
import { fileURLToPath } from "node:url";

export const TAG = "INSPA_WORKTREE";
export const STOP_HINT = "Servers left over? `npm run stop:servers` stops this worktree's only (never pkill).";

/** Command lines that are servers (or a test run's browsers), for processes matched by cwd alone. */
export const SERVER_COMMAND = /\binspa\.js\b|\bvite(\.js)?\b|\bnext(-server)?\b|\bplaywright\b|chrom(e|ium)|headless_shell/i;

function real(path) {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

/** The root of the worktree that holds `dir` (git's top level), resolved through symlinks. */
export function worktreeRootOf(dir) {
  try {
    return real(execFileSync("git", ["rev-parse", "--show-toplevel"], { cwd: dir, encoding: "utf8" }).trim());
  } catch {
    return real(dirname(dirname(fileURLToPath(import.meta.url))));
  }
}

/** Every worktree root of this repository (the main checkout and its linked worktrees). */
export function worktreeRoots(dir) {
  try {
    const out = execFileSync("git", ["worktree", "list", "--porcelain"], { cwd: dir, encoding: "utf8" });
    return out
      .split("\n")
      .filter((l) => l.startsWith("worktree "))
      .map((l) => real(l.slice("worktree ".length)));
  } catch {
    return [];
  }
}

function isInside(path, root) {
  return path === root || path.startsWith(root.endsWith(sep) ? root : root + sep);
}

/** The deepest of `roots` that contains `path`, or undefined. */
export function ownerOf(path, roots) {
  let best;
  for (const r of roots) if (isInside(path, r) && (!best || r.length > best.length)) best = r;
  return best;
}

/** `pid` and every parent above it, from a process list. */
export function ancestorsOf(pid, procs) {
  const parent = new Map(procs.map((p) => [p.pid, p.ppid]));
  const out = new Set();
  for (let p = pid; p && !out.has(p); p = parent.get(p)) out.add(p);
  return out;
}

/**
 * The processes to stop, each with why: `tag` (INSPA_WORKTREE names `root`) or `cwd` (a server command running in
 * `root`). `roots` are all worktree roots (so a nested worktree's processes are not the outer one's); `protect` are
 * pids never touched (this script and its parents).
 */
export function selectServers(procs, { root, roots, protect }) {
  const all = roots.includes(root) ? roots : [...roots, root];
  const out = [];
  for (const p of procs) {
    if (protect.has(p.pid)) continue;
    if (p.tag && (p.tag === root || real(p.tag) === root)) out.push({ ...p, why: "tag" });
    else if (p.cwd && ownerOf(p.cwd, all) === root && SERVER_COMMAND.test(p.cmd)) out.push({ ...p, why: "cwd" });
  }
  return out;
}

function linuxProcesses() {
  const procs = [];
  for (const name of readdirSync("/proc")) {
    if (!/^\d+$/.test(name)) continue;
    const pid = Number(name);
    try {
      const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
      const ppid = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]);
      const cmd = readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0").filter(Boolean).join(" ");
      let cwd;
      let tag;
      try {
        cwd = readlinkSync(`/proc/${pid}/cwd`);
      } catch {
        // not readable: skip it
      }
      try {
        const env = readFileSync(`/proc/${pid}/environ`, "utf8").split("\0");
        const hit = env.find((e) => e.startsWith(`${TAG}=`));
        if (hit) tag = hit.slice(TAG.length + 1);
      } catch {
        // not readable: skip it
      }
      procs.push({ pid, ppid, cmd, cwd, tag });
    } catch {
      // gone, or not ours to read
    }
  }
  return procs;
}

function macProcesses() {
  // `ps -E` appends each process's environment (own processes only) after its command line.
  const out = execFileSync("ps", ["-axwwE", "-o", "pid=,ppid=,command="], { encoding: "utf8", maxBuffer: 64 << 20 });
  const procs = [];
  for (const line of out.split("\n")) {
    const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    if (!m) continue;
    const tagHit = new RegExp(`(?:^|\\s)${TAG}=(\\S+)`).exec(m[3]);
    procs.push({ pid: Number(m[1]), ppid: Number(m[2]), cmd: m[3], tag: tagHit?.[1] });
  }
  try {
    const lsof = execFileSync("lsof", ["-a", "-d", "cwd", "-Fpn"], { encoding: "utf8", maxBuffer: 64 << 20 });
    const cwd = new Map();
    let pid = 0;
    for (const l of lsof.split("\n")) {
      if (l.startsWith("p")) pid = Number(l.slice(1));
      else if (l.startsWith("n")) cwd.set(pid, l.slice(1));
    }
    for (const p of procs) p.cwd = cwd.get(p.pid);
  } catch {
    // not readable: skip it
  }
  return procs;
}

export function listProcesses() {
  if (process.platform === "linux") return linuxProcesses();
  if (process.platform === "darwin") return macProcesses();
  return null;
}

function alive(pid) {
  try {
    process.kill(pid, 0);
  } catch {
    return false;
  }
  // A process that exited but whose parent has not reaped it yet (a zombie) still answers signal 0.
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    return stat.slice(stat.lastIndexOf(")") + 2, stat.lastIndexOf(")") + 3) !== "Z";
  } catch {
    return process.platform !== "linux";
  }
}

async function main(argv) {
  const dryRun = argv.includes("--dry-run");
  const procs = listProcesses();
  if (!procs) {
    console.log(`stop:servers: ${process.platform} is not supported; stop this worktree's servers from their terminals.`);
    return 0;
  }
  const root = worktreeRootOf(process.cwd());
  const roots = worktreeRoots(process.cwd());
  const found = selectServers(procs, { root, roots, protect: ancestorsOf(process.pid, procs) });
  if (found.length === 0) {
    console.log(`stop:servers: nothing running from ${root}`);
    return 0;
  }
  console.log(`stop:servers: ${dryRun ? "would stop" : "stopping"} ${found.length} process(es) from ${root}`);
  for (const p of found) console.log(`  ${String(p.pid).padStart(7)}  [${p.why}]  ${p.cmd.replace(/\s+/g, " ").slice(0, 160)}`);
  if (dryRun) return 0;
  for (const p of found) {
    try {
      process.kill(p.pid, "SIGTERM");
    } catch {
      // not readable: skip it
    }
  }
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline && found.some((p) => alive(p.pid))) await new Promise((r) => setTimeout(r, 100));
  const left = found.filter((p) => alive(p.pid));
  for (const p of left) {
    try {
      process.kill(p.pid, "SIGKILL");
    } catch {
      // not readable: skip it
    }
  }
  console.log(`stop:servers: stopped ${found.length}${left.length ? ` (${left.length} needed SIGKILL)` : ""}`);
  return 0;
}

if (process.argv[1] && real(process.argv[1]) === real(fileURLToPath(import.meta.url))) {
  process.exitCode = await main(process.argv.slice(2));
}
