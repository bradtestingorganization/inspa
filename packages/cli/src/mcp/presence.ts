/**
 * Whether inspa's MCP server is running for a project (#314, C10 Settings › Connections).
 *
 * `inspa mcp` is a stdio process the coding agent starts, not part of the daemon, so each one leaves a small record
 * in `<project>/.inspa/mcp/<pid>.json` while it runs: `{ pid, startedAt, client? }`, the client name added once the
 * agent's `initialize` arrives. The record goes when the process ends. The daemon's `GET /api/mcp/status` reads the
 * records, keeps the ones whose process is still alive and drops the rest (a process killed with SIGKILL can't clean
 * up after itself).
 *
 * Nothing here is a source of truth for anything but this status line: a missing or unreadable record only means
 * "stopped".
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { SCRATCH_DIR } from "@inspa/core";

/** `.inspa/mcp/`: one record per running `inspa mcp`. */
export const MCP_PRESENCE_DIR = "mcp";

export interface McpPresence {
  pid: number;
  startedAt: string;
  client?: string;
}

export function mcpPresenceDir(root: string): string {
  return path.join(path.resolve(root), SCRATCH_DIR, MCP_PRESENCE_DIR);
}

function recordPath(root: string, pid: number): string {
  return path.join(mcpPresenceDir(root), `${pid}.json`);
}

/**
 * Write (or rewrite) this process's record. Never throws: a read-only project still serves MCP, it just shows as
 * stopped in Settings. `.inspa/` is created with a `.gitignore` of `*` by the daemon; when it doesn't exist yet the
 * record is skipped rather than creating an un-ignored folder.
 */
export function writeMcpPresence(root: string, rec: McpPresence): void {
  try {
    if (!existsSync(path.join(path.resolve(root), SCRATCH_DIR))) return;
    mkdirSync(mcpPresenceDir(root), { recursive: true });
    writeFileSync(recordPath(root, rec.pid), JSON.stringify(rec) + "\n", "utf8");
  } catch {
    // best effort (see above)
  }
}

/** Remove this process's record. Never throws. */
export function clearMcpPresence(root: string, pid: number): void {
  try {
    unlinkSync(recordPath(root, pid));
  } catch {
    // already gone
  }
}

/** True when a process with this pid exists (EPERM: it exists but belongs to someone else). */
export function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

function parseRecord(text: string): McpPresence | undefined {
  try {
    const o = JSON.parse(text) as Record<string, unknown>;
    if (!Number.isInteger(o.pid) || (o.pid as number) <= 0 || typeof o.startedAt !== "string") return undefined;
    const client = typeof o.client === "string" && o.client.trim() ? o.client.trim().slice(0, 100) : undefined;
    return { pid: o.pid as number, startedAt: o.startedAt, ...(client ? { client } : {}) };
  } catch {
    return undefined;
  }
}

/**
 * The live `inspa mcp` processes for this project, oldest first. Records of dead processes, and unreadable ones, are
 * deleted. `alive` is injectable for tests.
 */
export function readMcpPresence(root: string, alive: (pid: number) => boolean = pidAlive): McpPresence[] {
  const dir = mcpPresenceDir(root);
  let names: string[];
  try {
    names = readdirSync(dir).filter((n) => /^\d+\.json$/.test(n));
  } catch {
    return [];
  }
  const out: McpPresence[] = [];
  for (const name of names) {
    const file = path.join(dir, name);
    let rec: McpPresence | undefined;
    try {
      rec = parseRecord(readFileSync(file, "utf8"));
    } catch {
      continue; // gone between readdir and read
    }
    if (rec && `${rec.pid}.json` === name && alive(rec.pid)) out.push(rec);
    else {
      try {
        unlinkSync(file);
      } catch {
        // someone else cleaned it
      }
    }
  }
  return out.sort((a, b) => a.startedAt.localeCompare(b.startedAt) || a.pid - b.pid);
}

/** Which of the project's agent config files start `inspa mcp` (as `inspa init` writes them). */
export function mcpConfiguredIn(root: string): string[] {
  const out: string[] = [];
  for (const rel of [".mcp.json", path.join(".cursor", "mcp.json")]) {
    try {
      const doc = JSON.parse(readFileSync(path.join(path.resolve(root), rel), "utf8")) as { mcpServers?: Record<string, unknown> };
      const servers = doc?.mcpServers && typeof doc.mcpServers === "object" ? Object.values(doc.mcpServers) : [];
      const starts = servers.some((s) => {
        const o = s as { command?: unknown; args?: unknown };
        const words = [o?.command, ...(Array.isArray(o?.args) ? o.args : [])].filter((w): w is string => typeof w === "string");
        return words.some((w) => /(^|[/\\])inspa(\.js)?$/.test(w)) && words.includes("mcp");
      });
      if (starts) out.push(rel.split(path.sep).join("/"));
    } catch {
      // no file, or not JSON
    }
  }
  return out;
}
