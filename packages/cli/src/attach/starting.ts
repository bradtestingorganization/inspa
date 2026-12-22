/**
 * Is this project's dev server still starting up? (#1569)
 *
 * Only a process whose working directory is exactly the app's root counts: a folder below it can be another
 * checkout (a nested git worktree) or another app, and waiting for that one would attach to the wrong code.
 *
 * `findRunningDevServer` only sees a server that already answers. One the developer started a moment
 * ago (`npm run dev` in another terminal, its `predev` still building, or Next still compiling) does
 * not answer yet, and starting a second one then puts two servers of one project in a race for one
 * port. So before `inspa` starts its own, it asks this: a process that runs in the project folder,
 * started less than `MAX_AGE_S` ago, and whose command is the project's dev script (`npm run dev`,
 * `pnpm dev`, `yarn dev`, `bun run dev`) or a dev server binary (`vite`, `next dev`, `astro dev`,
 * `react-scripts start`, `webpack serve`, `react-router dev`, `remix dev`). If there is one, `inspa`
 * waits for it (./connect.ts) instead of starting another.
 *
 * macOS and Linux only (`ps`, then the cwd lookup of ./owner.ts). Never throws; empty means "none, or
 * cannot tell".
 */
import type { DetectedProject } from "../detect/index.js";
import { isSameDir } from "./find.js";
import { defaultExec, platformOwnerLookup, type Exec, type OwnerLookup } from "./owner.js";

/** A process older than this is not "starting": it is something else that runs in the folder. */
export const MAX_AGE_S = 60;

export interface StartingProcess {
  pid: number;
  /** Seconds since it started. */
  ageS: number;
  command: string;
}

/** `ps` elapsed time ("[[dd-]hh:]mm:ss") in seconds; null when it cannot be read. */
export function parseElapsed(text: string): number | null {
  const m = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/.exec(text.trim());
  if (!m) return null;
  return Number(m[1] ?? 0) * 86400 + Number(m[2] ?? 0) * 3600 + Number(m[3]) * 60 + Number(m[4]);
}

/** Rows of `ps -A -o pid=,etime=,command=`. */
export function parsePsRows(output: string): StartingProcess[] {
  const out: StartingProcess[] = [];
  for (const line of output.split(/\r?\n/)) {
    const m = /^\s*(\d+)\s+(\S+)\s+(.+)$/.exec(line);
    const ageS = m ? parseElapsed(m[2]!) : null;
    if (m && ageS !== null) out.push({ pid: Number(m[1]), ageS, command: m[3]!.trim() });
  }
  return out;
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Does `command` run this project's dev script, or a dev server binary? */
export function looksLikeDevServer(command: string, project: Pick<DetectedProject, "devScript">): boolean {
  const script = project.devScript?.name;
  // The package manager running the script: "npm run dev", "pnpm dev", "pnpm run dev", "yarn dev", "bun run dev" (and their node shims).
  if (script && new RegExp(`(?:^|[\\s/])(?:npm|pnpm|yarn|bun)(?:-cli)?(?:\\.c?js)?\\s+(?:run\\s+)?${escape(script)}(?:\\s|$)`).test(command)) return true;
  // The dev server itself, through node_modules/.bin or its package's own bin file.
  // `vite`, `vite dev`, `vite ../app --port 4000`; not `vite build`, `vite preview`, `vite optimize`.
  if (/(?:^|[\s/])vite(?:\.js|\.mjs)?(?=\s|$)(?!\s+(?:build|preview|optimize)\b)/.test(command)) return true;
  if (/(?:^|[\s/])(?:next|astro|react-router|remix)(?:\.js|\.mjs)?\s+dev\b/.test(command)) return true;
  if (/next-server\b/.test(command)) return true;
  if (/(?:^|[\s/])react-scripts(?:\.js)?\s+start\b/.test(command)) return true;
  if (/(?:^|[\s/])(?:webpack(?:\.js)?\s+serve|webpack-dev-server)\b/.test(command)) return true;
  return false;
}

/**
 * The project's dev server processes that started less than `MAX_AGE_S` ago, youngest first. The
 * caller has already found no server of the project answering.
 */
export async function findStartingDevServer(
  project: Pick<DetectedProject, "dir" | "devScript">,
  opts: { platform?: NodeJS.Platform; exec?: Exec; owners?: OwnerLookup | null; maxAgeS?: number } = {},
): Promise<StartingProcess[]> {
  const platform = opts.platform ?? process.platform;
  if (platform === "win32") return [];
  const exec = opts.exec ?? defaultExec;
  const owners = opts.owners !== undefined ? opts.owners : platformOwnerLookup(platform, exec);
  if (!owners) return [];
  try {
    const maxAgeS = opts.maxAgeS ?? MAX_AGE_S;
    const rows = parsePsRows((await exec("ps", ["-A", "-o", "pid=,etime=,command="])) ?? "").filter(
      (r) => r.pid !== process.pid && r.ageS < maxAgeS && looksLikeDevServer(r.command, project),
    );
    if (!rows.length) return [];
    const pids = rows.map((r) => r.pid);
    const cwds = owners.cwdsOf
      ? await owners.cwdsOf(pids)
      : new Map(
          (await Promise.all(pids.map(async (pid) => [pid, await owners.cwdOf(pid)] as const))).filter((e): e is readonly [number, string] => e[1] !== null),
        );
    return rows
      .filter((r) => {
        const cwd = cwds.get(r.pid);
        return cwd !== undefined && isSameDir(cwd, project.dir);
      })
      .sort((a, b) => a.ageS - b.ageS);
  } catch {
    return [];
  }
}

/** Is `pid` still running? */
export function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** The command line of `pid` (`ps -o command= -p <pid>`), or null. Never throws. */
export async function commandOf(pid: number, exec: Exec = defaultExec, platform: NodeJS.Platform = process.platform): Promise<string | null> {
  if (platform === "win32") return null;
  try {
    const out = ((await exec("ps", ["-o", "command=", "-p", String(pid)])) ?? "").trim();
    return out || null;
  } catch {
    return null;
  }
}
