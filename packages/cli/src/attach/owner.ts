/**
 * Who listens on a TCP port, and where does that process run? (#1427)
 *
 * macOS and Linux only: `lsof` (macOS, and Linux when `ss` is missing), `ss` and `/proc` (Linux).
 * Every function answers `null` or an empty list when it cannot tell (tool missing, another user's
 * process, a container's port forward); the caller then falls back to a fingerprint. Nothing here
 * throws. Windows has no way to read another process's working directory without a native module,
 * so `platformOwnerLookup("win32")` is null.
 */
import { execFile } from "node:child_process";
import { readlink } from "node:fs/promises";

/** One listening socket. `address` is a numeric IP, or "*" for every address of the family. */
export interface Listener {
  pid: number;
  address: string;
  family: 4 | 6;
}

/** Runs a tool and gives its stdout, or null when it cannot be run. A non-zero exit still gives stdout. */
export type Exec = (command: string, args: readonly string[]) => Promise<string | null>;

/** A listening socket and its port, from a lookup over every port (#1569). */
export interface PortListener extends Listener {
  port: number;
}

export interface OwnerLookup {
  /** The sockets listening on `port`. Empty when none can be seen. */
  listeners(port: number): Promise<Listener[]>;
  /** The working directory of a process, or null. */
  cwdOf(pid: number): Promise<string | null>;
  /**
   * Every listening TCP socket this user can see, on any port (#1569). Optional: without it only the
   * candidate ports are looked at. Empty when none can be seen.
   */
  allListeners?(): Promise<PortListener[]>;
  /** The working directories of several processes in one go; a pid that cannot be read is left out. */
  cwdsOf?(pids: readonly number[]): Promise<Map<number, string>>;
}

export const defaultExec: Exec = (command, args) =>
  new Promise((resolve) => {
    try {
      execFile(command, [...args], { timeout: 4000, windowsHide: true, maxBuffer: 1 << 20 }, (err, stdout) => {
        // lsof exits 1 when it finds nothing; only a tool that could not start is "cannot tell".
        const missing = err !== null && typeof (err as NodeJS.ErrnoException).code === "string";
        resolve(missing ? null : String(stdout));
      });
    } catch {
      resolve(null);
    }
  });

/** "[::1]:5173" / "127.0.0.1:5173" / "*:5173" / "127.0.0.53%lo:53" -> address, family (null: unknown) and port (null: "*"). */
function parseEndpoint(text: string): { address: string; family: 4 | 6 | null; port: number | null } | null {
  const m = text.match(/^(.*):(\d+|\*)$/);
  if (!m) return null;
  const port = m[2] === "*" ? null : Number(m[2]);
  let address = (m[1] ?? "").replace(/%[^\]]*/, "");
  const bracketed = address.startsWith("[");
  if (bracketed) address = address.slice(1, -1);
  if (address === "0.0.0.0") return { address: "*", family: 4, port };
  if (address === "::") return { address: "*", family: 6, port };
  if (address === "*") return { address: "*", family: null, port };
  return { address, family: bracketed || address.includes(":") ? 6 : 4, port };
}

/** Parse `lsof -nP -iTCP:<port> -sTCP:LISTEN -Fpnt` (field output: p = pid, t = IPv4/IPv6, n = name). */
export function parseLsofListeners(output: string): Listener[] {
  return parseLsofPortListeners(output).map(({ pid, address, family }) => ({ pid, address, family }));
}

/** Parse `lsof -nP -iTCP -sTCP:LISTEN -Fpnt` over every port: each listener with its port. */
export function parseLsofPortListeners(output: string): PortListener[] {
  const out: PortListener[] = [];
  let pid: number | null = null;
  let type: 4 | 6 | null = null;
  for (const line of output.split(/\r?\n/)) {
    const value = line.slice(1);
    if (line.startsWith("p")) pid = /^\d+$/.test(value) ? Number(value) : null;
    else if (line.startsWith("f")) type = null;
    else if (line.startsWith("t")) type = value === "IPv4" ? 4 : value === "IPv6" ? 6 : null;
    else if (line.startsWith("n") && pid !== null) {
      const end = parseEndpoint(value.split("->")[0] ?? "");
      const family = end?.family ?? type;
      if (end && family && end.port !== null) out.push({ pid, address: end.address, family, port: end.port });
    }
  }
  return out;
}

/** Parse `ss -H -ltnp sport = :<port>`. A bare "*" is a dual-stack IPv6 socket. Rows without a pid are skipped. */
export function parseSsListeners(output: string): Listener[] {
  return parseSsPortListeners(output).map(({ pid, address, family }) => ({ pid, address, family }));
}

/** Parse `ss -H -ltnp` over every port: each listener with its port. */
export function parseSsPortListeners(output: string): PortListener[] {
  const out: PortListener[] = [];
  for (const line of output.split(/\r?\n/)) {
    const cols = line.trim().split(/\s+/);
    if (cols[0] !== "LISTEN") continue;
    const end = parseEndpoint(cols[3] ?? "");
    if (!end || end.port === null) continue;
    for (const m of line.matchAll(/\bpid=(\d+)/g)) out.push({ pid: Number(m[1]), address: end.address, family: end.family ?? 6, port: end.port });
  }
  return out;
}

/** Parse `lsof -a -p <pid> -d cwd -Fn`: the `n` line is the directory. */
export function parseLsofCwd(output: string): string | null {
  const line = output.split(/\r?\n/).find((l) => l.startsWith("n/"));
  return line ? line.slice(1) : null;
}

/** Parse `lsof -a -d cwd -p <pid,pid,...> -Fpn`: each process's directory. */
export function parseLsofCwds(output: string): Map<number, string> {
  const out = new Map<number, string>();
  let pid: number | null = null;
  for (const line of output.split(/\r?\n/)) {
    if (line.startsWith("p")) pid = /^\d+$/.test(line.slice(1)) ? Number(line.slice(1)) : null;
    else if (line.startsWith("n/") && pid !== null && !out.has(pid)) out.set(pid, line.slice(1));
  }
  return out;
}

/**
 * The listeners a connection to `remoteAddress` can have reached, most specific first: a socket bound
 * to that address, else one bound to every address of the family (for IPv4 also a dual-stack IPv6 one).
 */
export function listenersFor(all: readonly Listener[], remoteAddress: string, remoteFamily: 4 | 6): Listener[] {
  const address = remoteAddress.replace(/^::ffff:/i, "");
  const family = address.includes(":") ? 6 : address === remoteAddress ? remoteFamily : 4;
  const tiers = [
    all.filter((l) => l.address === address),
    all.filter((l) => l.address === "*" && l.family === family),
    family === 4 ? all.filter((l) => l.address === "*" && l.family === 6) : [],
  ];
  return tiers.find((t) => t.length > 0) ?? [];
}

/** The folder whose `node_modules` a Next server was started from, by its command line. */
export function parseNextHome(commandLine: string): string | null {
  return /([a-z]:[\\/][^"]*?)[\\/]node_modules[\\/](?:\.pnpm[\\/][^"]*?)?next[\\/]dist[\\/]/i.exec(commandLine)?.[1] ?? null;
}

/** {@link parseNextHome} for the Next server listening on `port`: Windows does not tell a process's working directory, but does tell its command line. */
export async function nextHomeOnWindows(port: number, exec: Exec = defaultExec): Promise<string | null> {
  const script = `Get-NetTCPConnection -State Listen -LocalPort ${Number(port)} | ForEach-Object { (Get-CimInstance Win32_Process -Filter "ProcessId=$($_.OwningProcess)").CommandLine }`;
  return parseNextHome((await exec("powershell", ["-NoProfile", "-NonInteractive", "-Command", script])) ?? "");
}

/** The lookup for a platform, or null where a process's working directory cannot be read (Windows). */
export function platformOwnerLookup(platform: NodeJS.Platform = process.platform, exec: Exec = defaultExec): OwnerLookup | null {
  if (platform === "win32") return null;
  const lsof = async (port: number) => parseLsofListeners((await exec("lsof", ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-Fpnt"])) ?? "");
  const lookup: OwnerLookup = {
    async allListeners() {
      if (platform === "linux") {
        const found = parseSsPortListeners((await exec("ss", ["-H", "-ltnp"])) ?? "");
        if (found.length) return found;
      }
      return parseLsofPortListeners((await exec("lsof", ["-nP", "-iTCP", "-sTCP:LISTEN", "-Fpnt"])) ?? "");
    },
    async cwdsOf(pids) {
      const out = new Map<number, string>();
      const rest: number[] = [];
      for (const pid of pids) {
        if (platform === "linux") {
          try {
            out.set(pid, await readlink(`/proc/${pid}/cwd`));
            continue;
          } catch {
            /* not ours, or gone: try lsof */
          }
        }
        rest.push(pid);
      }
      if (rest.length) {
        const found = parseLsofCwds((await exec("lsof", ["-a", "-d", "cwd", "-p", rest.join(","), "-Fpn"])) ?? "");
        for (const [pid, cwd] of found) out.set(pid, cwd);
      }
      return out;
    },
    async listeners(port) {
      if (platform === "linux") {
        const found = parseSsListeners((await exec("ss", ["-H", "-ltnp", `sport = :${port}`])) ?? "");
        if (found.length) return found;
      }
      return lsof(port);
    },
    async cwdOf(pid) {
      if (platform === "linux") {
        try {
          return await readlink(`/proc/${pid}/cwd`);
        } catch {
          /* not ours, or gone: try lsof */
        }
      }
      return parseLsofCwd((await exec("lsof", ["-a", "-p", String(pid), "-d", "cwd", "-Fn"])) ?? "");
    },
  };
  return lookup;
}
