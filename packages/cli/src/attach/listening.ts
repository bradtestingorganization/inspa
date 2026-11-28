/**
 * Which TCP ports does a dev server we started listen on? (#1447)
 *
 * `startDevServer` asks this when its timeout passes: a server that listens, but printed no "ready"
 * line Inspa knows and did not answer where Inspa looked, is a different problem from one that
 * never got as far as opening a port, and the first has a one-line fix (`--url`).
 *
 * The server runs in its own process group (`detached` in ./start.ts), so the group id is the pid of
 * the command we spawned: `ps` names the group's processes, `lsof` (or `ss` on Linux) their listening
 * sockets. Never throws; an empty list means "none, or cannot tell" (Windows, tools missing).
 */
import { defaultExec, type Exec } from "./owner.js";

/** The pids in process group `pgid`, from `ps -A -o pid=,pgid=`. */
export function parseGroupPids(output: string, pgid: number): number[] {
  const out: number[] = [];
  for (const line of output.split(/\r?\n/)) {
    const m = /^\s*(\d+)\s+(\d+)\s*$/.exec(line);
    if (m && Number(m[2]) === pgid) out.push(Number(m[1]));
  }
  return out;
}

/** The ports in `lsof -nP -iTCP -sTCP:LISTEN -Fpn` output that one of `pids` listens on. */
export function parseLsofPorts(output: string, pids: ReadonlySet<number>): number[] {
  const out = new Set<number>();
  let ours = false;
  for (const line of output.split(/\r?\n/)) {
    if (line.startsWith("p")) ours = pids.has(Number(line.slice(1)));
    else if (ours && line.startsWith("n")) {
      const port = /:(\d+)$/.exec(line.split("->")[0] ?? "")?.[1];
      if (port) out.add(Number(port));
    }
  }
  return [...out];
}

/** The ports in `ss -H -ltnp` output that one of `pids` listens on. */
export function parseSsPorts(output: string, pids: ReadonlySet<number>): number[] {
  const out = new Set<number>();
  for (const line of output.split(/\r?\n/)) {
    const cols = line.trim().split(/\s+/);
    if (cols[0] !== "LISTEN") continue;
    const port = /:(\d+)$/.exec(cols[3] ?? "")?.[1];
    if (!port) continue;
    for (const m of line.matchAll(/\bpid=(\d+)/g)) if (pids.has(Number(m[1]))) out.add(Number(port));
  }
  return [...out];
}

/** The TCP ports the processes of group `pgid` listen on, lowest first. */
export async function groupListeningPorts(pgid: number, platform: NodeJS.Platform = process.platform, exec: Exec = defaultExec): Promise<number[]> {
  if (platform === "win32") return [];
  try {
    const pids = new Set(parseGroupPids((await exec("ps", ["-A", "-o", "pid=,pgid="])) ?? "", pgid));
    if (!pids.size) return [];
    let ports = parseLsofPorts((await exec("lsof", ["-nP", "-iTCP", "-sTCP:LISTEN", "-Fpn"])) ?? "", pids);
    if (!ports.length && platform === "linux") ports = parseSsPorts((await exec("ss", ["-H", "-ltnp"])) ?? "", pids);
    return ports.sort((a, b) => a - b);
  } catch {
    return [];
  }
}
