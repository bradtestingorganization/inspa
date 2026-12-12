// Types for scripts/stop-servers.mjs (#1672), so playwright.config.ts type-checks.
export interface Proc {
  pid: number;
  ppid: number;
  cmd: string;
  cwd?: string;
  tag?: string;
}
export const TAG: "INSPA_WORKTREE";
export const STOP_HINT: string;
export const SERVER_COMMAND: RegExp;
export function worktreeRootOf(dir: string): string;
export function worktreeRoots(dir: string): string[];
export function ownerOf(path: string, roots: string[]): string | undefined;
export function ancestorsOf(pid: number, procs: Proc[]): Set<number>;
export function selectServers(
  procs: Proc[],
  opts: { root: string; roots: string[]; protect: Set<number> },
): (Proc & { why: "tag" | "cwd" })[];
export function listProcesses(): Proc[] | null;
