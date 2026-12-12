/**
 * `inspa where` (ON-7b, #1671): how the inspa command is reached on this machine.
 *
 *  - `shim`: an `inspa` on PATH (the desktop app's "Install the inspa command" shim, a symlink or
 *    a `.cmd`, or a global npm install). Lines inspa prints can say `inspa …`.
 *  - `npx`: no `inspa` on PATH, but the project has one in `node_modules/.bin` (cwd or a parent),
 *    so npx reaches it there (and only there).
 *  - `none`: neither. This CLI still runs as `node <its own bin/inspa.js>`.
 *
 * The `command` it prints is the ON-7 helper's (`@inspa/protocol`'s `inspaCommand`, the same one
 * `.mcp.json` and Settings › Connections use): `inspa …` for a shim, else this Node with this CLI's
 * own bin, which works from any folder.
 *
 * The desktop app reads `inspa where --json`; doctor reports the same (`command` line).
 * `node_modules/.bin` folders on PATH are skipped: npm puts them there for its scripts only.
 */
import { realpathSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { inspaCommand, type InspaLauncher } from "@inspa/protocol";
import type { CliIO } from "./index.js";

export type InspaReach = { how: "shim"; path: string; target: string } | { how: "npx"; path: string; target: string } | { how: "none" };

export interface WhereDeps {
  env: Record<string, string | undefined>;
  platform: NodeJS.Platform | string;
  cwd: string;
  /** True when `file` is a file this user can run (Windows: any file). */
  isExecutable(file: string): boolean;
  /** The real path of `file` (symlinks resolved); the path itself when it can't be resolved. */
  realpath(file: string): string;
}

export function nodeWhereDeps(cwd: string, env: Record<string, string | undefined> = process.env): WhereDeps {
  return {
    env,
    platform: process.platform,
    cwd,
    isExecutable: (file) => {
      try {
        const st = statSync(file);
        return st.isFile() && (process.platform === "win32" || (st.mode & 0o111) !== 0);
      } catch {
        return false;
      }
    },
    realpath: (file) => {
      try {
        return realpathSync(file);
      } catch {
        return file;
      }
    },
  };
}

const isScriptBin = (dir: string) => /(^|[/\\])node_modules[/\\]\.bin[/\\]?$/.test(dir);

function pathApi(platform: string) {
  return platform === "win32" ? path.win32 : path.posix;
}

/** The names `inspa` answers to in a folder on this platform. */
function names(deps: WhereDeps): string[] {
  if (deps.platform !== "win32") return ["inspa"];
  const exts = (deps.env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean);
  return exts.map((e) => `inspa${e.toLowerCase()}`);
}

function findIn(dir: string, deps: WhereDeps): string | undefined {
  const p = pathApi(String(deps.platform));
  for (const name of names(deps)) {
    const file = p.join(dir, name);
    if (deps.isExecutable(file)) return file;
  }
  return undefined;
}

/** How inspa is reached from `deps.cwd`: a shim on PATH first, then the project's own npx bin. */
export function whereInspa(deps: WhereDeps): InspaReach {
  const p = pathApi(String(deps.platform));
  const sep = deps.platform === "win32" ? ";" : ":";
  const envPath = deps.env.PATH ?? deps.env.Path ?? "";
  for (const dir of envPath.split(sep)) {
    if (!dir || isScriptBin(dir)) continue;
    const hit = findIn(dir, deps);
    if (hit) return { how: "shim", path: hit, target: deps.realpath(hit) };
  }
  for (let dir = p.resolve(deps.cwd); ; dir = p.dirname(dir)) {
    const hit = findIn(p.join(dir, "node_modules", ".bin"), deps);
    if (hit) return { how: "npx", path: hit, target: deps.realpath(hit) };
    if (p.dirname(dir) === dir) return { how: "none" };
  }
}

/** This CLI's own `bin/inspa.js`, symlinks resolved (from `src/` in tests and `dist/` when built alike). */
export function ownBin(): string {
  const bin = fileURLToPath(new URL("../bin/inspa.js", import.meta.url));
  try {
    return realpathSync(bin);
  } catch {
    return bin;
  }
}

/** The ON-7 launcher for this reach: `inspa` on PATH for a shim, else `node <this CLI's bin>`. */
export function launcherFor(reach: InspaReach, bin: string = ownBin(), node: string = process.execPath): InspaLauncher {
  return reach.how === "shim" ? { kind: "path" } : { kind: "node", node, bin };
}

/** The command line that runs `inspa <sub>` given how it is reached (the ON-7 helper's format). */
export function commandFor(reach: InspaReach, sub = "", bin: string = ownBin(), node: string = process.execPath): string {
  return inspaCommand(sub || undefined, launcherFor(reach, bin, node));
}

/** Where the desktop app installs the shim, for the fix lines. */
export const INSTALL_HINT = "In the inspa desktop app, choose inspa › Install the inspa command (or Settings › General).";

export const WHERE_HELP = `Usage: inspa where [--json]

Prints how the inspa command is reached on this machine:
  shim   \`inspa\` is on PATH (the desktop app's shim, or a global install)
  npx    not on PATH; only this project's node_modules has it (npx reaches it here only)
  none   not on PATH at all

Either way it prints the line that runs it from any folder (\`node <path to bin/inspa.js>\`
until the command is installed).

--json prints { how, path, target, command }. Exits 1 when the answer is none.
`;

export function runWhere(argv: readonly string[], io: CliIO, cwd: string, deps: WhereDeps = nodeWhereDeps(cwd)): number {
  if (argv.includes("--help") || argv.includes("-h")) {
    io.out(WHERE_HELP);
    return 0;
  }
  const unknown = argv.find((a) => a !== "--json");
  if (unknown !== undefined) {
    io.err(`inspa where: unknown option ${unknown}\n\n${WHERE_HELP}`);
    return 1;
  }
  const reach = whereInspa(deps);
  const command = commandFor(reach);
  if (argv.includes("--json")) {
    io.out(`${JSON.stringify({ ...reach, command })}\n`);
  } else if (reach.how === "none") {
    io.out(`none\nThe inspa command isn't on PATH. Run it as: ${command}\n${INSTALL_HINT}\n`);
  } else {
    const via = reach.target !== reach.path ? ` -> ${reach.target}` : "";
    io.out(`${reach.how} ${reach.path}${via}\nRun it as: ${command}\n`);
  }
  return reach.how === "none" ? 1 : 0;
}
